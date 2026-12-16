import "server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";
import { candidateTitleMatches, searchQuerySeasonWarning } from "@drivevision/core";
import {
  SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT,
  type SearchKeywordBudget
} from "./search-limits.server";

export interface AgentModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AgentCandidateView {
  id: number;
  title: string;
  sizeBytes: number | null;
  episodeRange: string | null;
}

export interface AgentTargetView {
  title: string;
  aliases: string[];
  mediaType: "movie" | "tv";
  seasonNumber: number;
  numberOfSeasons: number;
  missingEpisodes: number[];
}

export interface AgentTransferView {
  ok: boolean;
  message: string;
  obtained: number;
  remainingEpisodes: number[];
  stagedFiles: number;
  targetFiles: number;
}

export interface AgentHost {
  target: AgentTargetView;
  listCandidates: () => AgentCandidateView[];
  searchCandidates: (query: string) => Promise<AgentCandidateView[]>;
  transferCandidate: (candidateId: number) => Promise<AgentTransferView>;
  inspectLastTransfer: () => {
    stagedFiles: number;
    targetFiles: number;
    verified: boolean;
  } | null;
  coverageSatisfied: () => Promise<boolean>;
}

export type AgentOutcome = "covered" | "no_coverage" | "stopped" | "error";

export interface AgentRunResult {
  usedModel: boolean;
  outcome: AgentOutcome;
  message?: string;
  attemptedCandidateIds: number[];
}

export interface AgentStepSummary {
  stepNumber: number;
  text: string;
  finishReason: string;
  toolCalls: Array<{ toolName: string; input: unknown }>;
  toolResults: Array<{ toolName: string; output: unknown }>;
}

const MAX_STEPS = 12;

export async function runAgentCandidateLoop(
  host: AgentHost,
  config: AgentModelConfig,
  searchBudget: SearchKeywordBudget,
  signal?: AbortSignal,
  onStepFinish?: (step: AgentStepSummary) => Promise<void> | void
): Promise<AgentRunResult> {
  signal?.throwIfAborted();
  const registry = new Map<number, AgentCandidateView>(
    host.listCandidates().map((candidate) => [candidate.id, candidate])
  );
  const attempted = new Set<number>();
  const searchedKeywords = new Set<string>();
  let transferCount = 0;
  let transferInProgress = false;
  let outcome: AgentOutcome | null = null;

  function summaries(candidates: AgentCandidateView[]) {
    return candidates.map((candidate) => ({
      id: candidate.id,
      title: candidate.title,
      sizeBytes: candidate.sizeBytes,
      episodeRange: candidate.episodeRange
    }));
  }

  const tools = {
    listCandidates: tool({
      description: "列出本次巡检任务已搜索到的候选资源。",
      inputSchema: z.object({}),
      execute: async () => ({
        candidates: summaries([...registry.values()]),
        missingEpisodes: host.target.missingEpisodes
      })
    }),
    searchCandidates: tool({
      description:
        `补充搜索当前已启用的资源源，最多 ${SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT} 个不同关键词。裸剧名已预搜索；多季剧的目标季号也已进入预搜索。优先使用别名；单季剧禁止加季号；多季剧不要重复目标季号，只在只缺 3 集以内时用“第N集”或“第N季 第M集”精确搜索。不要同时拼接多个季号，不要加画质、年份、全集、番剧等词。`,
      inputSchema: z.object({
        query: z.string().min(1).max(120)
      }),
      execute: async ({ query }) => {
        signal?.throwIfAborted();
        if (!candidateTitleMatches(query, host.target.aliases)) {
          return { error: "搜索词必须包含目标片名或别名。" };
        }
        const seasonWarning = searchQuerySeasonWarning({
          query,
          mediaType: host.target.mediaType,
          numberOfSeasons: host.target.numberOfSeasons
        });
        if (seasonWarning) {
          return { error: seasonWarning };
        }
        const normalizedQuery = query.trim().replace(/\s+/g, " ").toLowerCase();
        if (searchedKeywords.has(normalizedQuery)) {
          return { error: "该关键词已补搜过，请直接使用已有候选。" };
        }
        if (searchBudget.remaining <= 0) {
          return {
            error: `补搜关键词数量已用完（最多 ${SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT} 个），请基于已有候选收尾。`
          };
        }
        searchedKeywords.add(normalizedQuery);
        searchBudget.remaining -= 1;
        try {
          const found = await host.searchCandidates(query);
          for (const candidate of found) {
            registry.set(candidate.id, candidate);
          }
          return {
            found: found.length,
            candidates: summaries(found),
            remainingSearches: searchBudget.remaining
          };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : "搜索失败，请使用已有候选。"
          };
        }
      }
    }),
    inspectCandidate: tool({
      description: "查看一个已发现候选的标题、大小和集数范围，不返回分享链接。",
      inputSchema: z.object({
        candidateId: z.number().int().positive()
      }),
      execute: async ({ candidateId }) => {
        const candidate = registry.get(candidateId);
        return candidate
          ? summaries([candidate])[0]
          : { error: "候选不存在或不属于本次任务。" };
      }
    }),
    transferCandidate: tool({
      description:
        "转存一个候选到临时目录，移动目标集到正式目录并验证入库；统一改名在最后执行，失败不影响入库。只能使用注册表中的候选 ID。",
      inputSchema: z.object({
        candidateId: z.number().int().positive()
      }),
      execute: async ({ candidateId }) => {
        signal?.throwIfAborted();
        if (!registry.has(candidateId)) {
          return { error: "候选不存在或不属于本次任务。" };
        }
        if (attempted.has(candidateId)) {
          return { error: "该候选已尝试过，请选择其他候选。" };
        }
        if (transferInProgress) {
          return { error: "已有转存正在进行，请等待结果。" };
        }
        if (await host.coverageSatisfied()) {
          return { error: "覆盖已满足，请调用 markObtained。" };
        }
        transferInProgress = true;
        attempted.add(candidateId);
        try {
          const result = await host.transferCandidate(candidateId);
          transferCount += 1;
          return {
            ok: result.ok,
            message: result.message,
            obtained: result.obtained,
            remainingEpisodes: result.remainingEpisodes,
            stagedFiles: result.stagedFiles,
            targetFiles: result.targetFiles
          };
        } finally {
          transferInProgress = false;
        }
      }
    }),
    inspectStaging: tool({
      description: "返回最近一次转存后 staging 的真实文件数量和验证状态。",
      inputSchema: z.object({}),
      execute: async () => {
        const last = host.inspectLastTransfer();
        return last
          ? {
              stagedFiles: last.stagedFiles,
              verified: last.verified,
              note: "文件数量来自转存后实际列盘。"
            }
          : { error: "还没有执行过转存。" };
      }
    }),
    inspectTargetDir: tool({
      description: "返回最近一次转存后正式目录的真实文件数量和验证状态。",
      inputSchema: z.object({}),
      execute: async () => {
        const last = host.inspectLastTransfer();
        return last
          ? {
              targetFiles: last.targetFiles,
              verified: last.verified,
              note: "文件数量来自移动后再次列盘。"
            }
          : { error: "还没有执行过转存。" };
      }
    }),
    markObtained: tool({
      description: "在覆盖查询确认全部已播缺集都已入库后，标记本次任务完成。",
      inputSchema: z.object({
        summary: z.string().max(500)
      }),
      execute: async ({ summary }) => {
        signal?.throwIfAborted();
        if (!(await host.coverageSatisfied())) {
          return { error: "覆盖尚未满足，不能标记完成。" };
        }
        outcome = "covered";
        return { ok: true, summary };
      }
    }),
    reportNoCoverage: tool({
      description:
        "在真实搜索和候选处理完成后仍无法补齐时，报告无可用覆盖。必须先有搜索或转存记录。",
      inputSchema: z.object({
        reason: z.string().min(1).max(500)
      }),
      execute: async ({ reason }) => {
        signal?.throwIfAborted();
        if (searchedKeywords.size <= 0 && transferCount <= 0) {
          return { error: "尚未真实搜索或转存，不能报告无覆盖。" };
        }
        if (await host.coverageSatisfied()) {
          return { error: "覆盖已满足，请调用 markObtained。" };
        }
        outcome = "no_coverage";
        return { ok: true, reason };
      }
    })
  };

  const provider = createOpenAICompatible({
    name: "DriveVision",
    baseURL: config.baseUrl,
    apiKey: config.apiKey || undefined
  });
  const missingText =
    host.target.missingEpisodes.length > 0
      ? host.target.missingEpisodes.join(", ")
      : "电影本身";

  try {
    const result = await generateText({
      model: provider(config.model),
      system:
        "你是 DriveVision 的受控入库代理。原始分享 URL、网盘 Cookie 和文件系统凭据对你不可见。你只能转存候选注册表中的候选 ID，不得编造 ID。转存前确认候选标题匹配目标片名。一次只转存一个候选，不要重复尝试同一候选。完成时调用 markObtained；确实无法覆盖时调用 reportNoCoverage。不要输出密钥、链接或完整文件清单。",
      prompt: [
        `目标：${host.target.title}`,
        `别名：${host.target.aliases.join("、") || "无"}`,
        `类型：${host.target.mediaType === "movie" ? "电影" : `第 ${host.target.seasonNumber} 季`}`,
        `总季数：${host.target.mediaType === "movie" ? "电影" : host.target.numberOfSeasons || "未知"}`,
        `待补：${missingText}`,
        `补搜关键词数量上限：${SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT} 个，由后端固定。`,
        "流程：先 listCandidates 查看候选；必要时 searchCandidates 补搜；选择最可能匹配的候选调用 transferCandidate；每次转存后可调用 inspectStaging / inspectTargetDir；覆盖满足后调用 markObtained。",
        "搜索纪律：裸剧名已经预搜索过，多季剧的目标季号也已进入预搜索；先看 listCandidates。补搜优先用别名；单季剧禁止加季号；多季剧不要重复目标季号；只缺 3 集以内才按集数精确搜索。不要同时拼接多个季号；不要加画质、年份、全集、番剧、动画、电视剧等词。",
        "候选标题必须包含目标片名或别名。优先完整季包，其次单集；不要只看大小。"
      ].join("\n"),
      tools,
      stopWhen: stepCountIs(MAX_STEPS),
      maxOutputTokens: 900,
      temperature: 0.1,
      abortSignal: signal,
      onStepFinish: async (step) => {
        await onStepFinish?.({
          stepNumber: step.stepNumber,
          text: step.text.slice(0, 500),
          finishReason: step.finishReason,
          toolCalls: step.toolCalls.map((call) => ({
            toolName: call.toolName,
            input: call.input
          })),
          toolResults: step.toolResults.map((result) => ({
            toolName: result.toolName,
            output: result.output
          }))
        });
      }
    });
    signal?.throwIfAborted();
    if (outcome) {
      return { usedModel: true, outcome, attemptedCandidateIds: [...attempted] };
    }
    return {
      usedModel: true,
      outcome: "stopped",
      message: result.text.slice(0, 500),
      attemptedCandidateIds: [...attempted]
    };
  } catch (error) {
    return {
      usedModel: true,
      outcome: "error",
      message: error instanceof Error ? error.message : "模型工具循环失败。",
      attemptedCandidateIds: [...attempted]
    };
  }
}
