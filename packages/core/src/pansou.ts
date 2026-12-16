import { AppError } from "./errors";
import { hashValue, normalizeShareUrl } from "./crypto";
import {
  candidateMatchesSeason,
  candidateSeasonRank,
  candidateTitleMatches,
  sourcePreferenceMatches
} from "./files";
import { detectShareCloudClient } from "./cloud-clients";
import type { CloudClientId, NormalizedSearchCandidate } from "./types";

interface PanSouItem {
  url?: string;
  password?: string;
  note?: string;
  datetime?: string;
  source?: string;
  images?: string[];
}

interface PanSouResponse {
  code?: number;
  message?: string;
  data?: {
    total?: number;
    merged_by_type?: Record<string, PanSouItem[]>;
  };
}

export interface PanSouSearchOptions {
  refresh?: boolean;
  maxPolls?: number;
  pollDelayMs?: number;
  signal?: AbortSignal;
  cloudTypes?: CloudClientId[];
}

export interface PanSouHealth {
  status: string;
  plugins: string[];
  channels: string[];
}

const DEFAULT_POLL_DELAY_MS = 2_000;

export class PanSouClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollDelayMs: number;
  private readonly limiter = new AsyncSemaphore(2);

  constructor(options: { baseUrl: string; fetchImpl?: typeof fetch; pollDelayMs?: number }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pollDelayMs = options.pollDelayMs ?? DEFAULT_POLL_DELAY_MS;
  }

  async search(query: string, options: PanSouSearchOptions = {}): Promise<NormalizedSearchCandidate[]> {
    if (!query.trim()) {
      throw new AppError("VALIDATION_ERROR", "搜索词不能为空。");
    }
    if (options.cloudTypes?.length === 0) {
      return [];
    }
    options.signal?.throwIfAborted();
    const allowedCloudClients = options.cloudTypes
      ? new Set(options.cloudTypes)
      : null;
    return this.limiter.run(async () => {
      options.signal?.throwIfAborted();
      const maxPolls = Math.min(4, Math.max(1, options.maxPolls ?? 4));
      const delay = options.pollDelayMs ?? this.pollDelayMs;
      let previousFingerprint = "";
      let previousCount = 0;
      let latest: NormalizedSearchCandidate[] = [];

      for (let poll = 0; poll < maxPolls; poll += 1) {
        options.signal?.throwIfAborted();
        const items = await this.request(
          query,
          options.refresh === true && poll === 0,
          options.signal
        );
        options.signal?.throwIfAborted();
        latest = dedupeCandidates(items).filter(
          (candidate) =>
            allowedCloudClients === null ||
            allowedCloudClients.has(candidate.cloudClientId)
        );
        const fingerprint = latest.map(candidateKey).sort().join(",");
        if (poll > 0 && latest.length > 0 && fingerprint === previousFingerprint) {
          break;
        }
        previousFingerprint = fingerprint;
        previousCount = latest.length;
        if (poll < maxPolls - 1) {
          await sleep(delay, options.signal);
        }
      }

      if (latest.length === 0 && previousCount === 0) {
        return [];
      }
      return latest;
    }, options.signal);
  }

  async health(): Promise<PanSouHealth> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/health`, {
        signal: AbortSignal.timeout(8_000)
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        status?: string;
        plugins?: string[];
        channels?: string[];
      };
      return {
        status: payload.status ?? "ok",
        plugins: payload.plugins ?? [],
        channels: payload.channels ?? []
      };
    } catch (error) {
      throw new AppError("SEARCH_UPSTREAM_ERROR", "PanSou 健康检查失败。", { cause: error });
    }
  }

  private async request(
    query: string,
    refresh: boolean,
    signal?: AbortSignal
  ): Promise<NormalizedSearchCandidate[]> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/search`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          kw: query,
          res: "merged_by_type",
          src: "all",
          refresh
        }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
          : AbortSignal.timeout(20_000)
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new AppError("TASK_CANCELLED", "任务已停止。", { retryable: false, cause: error });
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new AppError("SEARCH_TIMEOUT", "PanSou 搜索超时。", { cause: error });
      }
      throw new AppError("SEARCH_UPSTREAM_ERROR", "无法连接 PanSou。", { cause: error });
    }
    if (!response.ok) {
      throw new AppError("SEARCH_UPSTREAM_ERROR", `PanSou 返回 HTTP ${response.status}。`, {
        details: { status: response.status }
      });
    }
    let payload: PanSouResponse;
    try {
      payload = (await response.json()) as PanSouResponse;
    } catch (error) {
      throw new AppError("SEARCH_INVALID_RESPONSE", "PanSou 返回结构无法解析。", { cause: error });
    }
    if (payload.code !== undefined && payload.code !== 0) {
      throw new AppError("SEARCH_UPSTREAM_ERROR", payload.message ?? "PanSou 搜索失败。");
    }
    const buckets = payload.data?.merged_by_type ?? {};
    return dedupeCandidates(
      Object.values(buckets).flatMap((items) => normalizePanSouItems(items))
    );
  }
}

export function normalizePanSouItems(
  items: PanSouItem[],
  expectedCloudClientId?: CloudClientId
): NormalizedSearchCandidate[] {
  const normalized: NormalizedSearchCandidate[] = [];
  for (const item of items) {
    if (!item.url) {
      continue;
    }
    const cloudClientId = detectShareCloudClient(item.url);
    if (
      !cloudClientId ||
      (expectedCloudClientId && cloudClientId !== expectedCloudClientId)
    ) {
      continue;
    }
    let shareUrl: string;
    let urlPassword: string | null = null;
    try {
      const parsed = new URL(item.url);
      urlPassword =
        parsed.searchParams.get("pwd") ??
        parsed.searchParams.get("password");
      shareUrl = normalizeShareUrl(item.url);
    } catch {
      continue;
    }
    const title = (item.note ?? "").trim() || shareUrl;
    normalized.push({
      cloudClientId,
      shareUrl,
      shareUrlHash: hashValue(shareUrl),
      title,
      password: item.password?.trim() || urlPassword?.trim() || null,
      sizeBytes: parseSize(title),
      episodeRange: parseEpisodeRange(title),
      publishedAt: item.datetime ?? null,
      source: item.source ?? null,
      raw: item
    });
  }
  return normalized;
}

export function dedupeCandidates(candidates: NormalizedSearchCandidate[]): NormalizedSearchCandidate[] {
  const seen = new Set<string>();
  const result: NormalizedSearchCandidate[] = [];
  for (const candidate of candidates) {
    const key = candidateKey(candidate);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

export function candidateKey(
  candidate: Pick<NormalizedSearchCandidate, "cloudClientId" | "shareUrlHash">
): string {
  return `${candidate.cloudClientId}:${candidate.shareUrlHash}`;
}

export function selectCandidatePool(input: {
  candidates: NormalizedSearchCandidate[];
  titles: string[];
  deadHashes?: Iterable<string>;
  sourcePreferences?: string[];
  limit?: number;
  seasonNumber?: number;
}): NormalizedSearchCandidate[] {
  const dead = new Set(input.deadHashes ?? []);
  const sourcePreferences = (input.sourcePreferences ?? []).filter((value) => value.trim());
  const seasonNumber = input.seasonNumber ?? 0;
  const candidates = dedupeCandidates(input.candidates).filter(
    (candidate) =>
      !dead.has(candidate.shareUrlHash) &&
      !dead.has(candidateKey(candidate)) &&
      candidateTitleMatches(candidate.title, input.titles) &&
      candidateMatchesSeason(candidate, seasonNumber)
  );
  const preferred =
    sourcePreferences.length > 0
      ? candidates.filter((candidate) =>
          sourcePreferenceMatches(candidate.title, sourcePreferences)
        )
      : [];
  const pool = preferred.length > 0 ? preferred : candidates;
  return [...pool]
    .sort(
      (left, right) =>
        scoreCandidate(right, seasonNumber) -
        scoreCandidate(left, seasonNumber)
    )
    .slice(0, input.limit ?? 12);
}

export function scoreCandidate(
  candidate: NormalizedSearchCandidate,
  seasonNumber = 0
): number {
  let score = 0;
  score += candidate.episodeRange ? 1 : 2;
  if (/全\s*\d+\s*集|合集|季全|Complete/i.test(candidate.title)) {
    score += 3;
  }
  if (candidate.sizeBytes) {
    score += 1;
  }
  score += candidateSeasonRank(candidate, seasonNumber);
  return score;
}

export function parseEpisodeRange(text: string): string | null {
  const crossSeason = text.match(
    /S(\d{1,2})\s*E(\d{1,4})\s*(?:-|~|～|—|–|至|到)\s*S(\d{1,2})\s*E(\d{1,4})/i
  );
  if (crossSeason?.[1] && crossSeason[2] && crossSeason[3] && crossSeason[4]) {
    const startSeason = Number(crossSeason[1]);
    const startEpisode = Number(crossSeason[2]);
    const endSeason = Number(crossSeason[3]);
    const endEpisode = Number(crossSeason[4]);
    if (startSeason === endSeason) {
      return `S${startSeason}E${startEpisode}-${endEpisode}`;
    }
    return `S${startSeason}E${startEpisode}-S${endSeason}E${endEpisode}`;
  }
  const seasonRange = text.match(
    /S(\d{1,2})\s*E(\d{1,4})\s*(?:-|~|～|—|–|至|到)\s*E?(\d{1,4})/i
  );
  if (seasonRange?.[1] && seasonRange[2] && seasonRange[3]) {
    return `S${Number(seasonRange[1])}E${Number(seasonRange[2])}-${Number(
      seasonRange[3]
    )}`;
  }
  const seasonEpisode = text.match(/S(\d{1,2})\s*E(\d{1,4})/i);
  if (seasonEpisode) {
    return `S${Number(seasonEpisode[1])}E${Number(seasonEpisode[2])}`;
  }
  const range = text.match(/(?:E|EP|第)\s*(\d{1,3})\s*(?:-|~|至)\s*(?:E|EP|第)?\s*(\d{1,3})\s*集?/i);
  if (range) {
    return `${Number(range[1])}-${Number(range[2])}`;
  }
  const episode = text.match(/(?:E|EP)\s*(\d{1,3})|第\s*(\d{1,3})\s*集/i);
  if (episode) {
    const value = episode[1] ?? episode[2];
    return value ? String(Number(value)) : null;
  }
  const seasonPack = text.match(/(?:全|共)\s*(\d{1,3})\s*集/i);
  if (seasonPack) {
    return `1-${Number(seasonPack[1])}`;
  }
  return null;
}

export function parseSize(text: string): number | null {
  const match = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB|GiB|MB|MiB)/i);
  if (!match) {
    return null;
  }
  const amount = Number(match[1]);
  const unit = match[2]?.toUpperCase();
  if (!Number.isFinite(amount) || !unit) {
    return null;
  }
  const multipliers: Record<string, number> = {
    TB: 1024 ** 4,
    GB: 1024 ** 3,
    GIB: 1024 ** 3,
    MB: 1024 ** 2,
    MIB: 1024 ** 2
  };
  return Math.round(amount * (multipliers[unit] ?? 0));
}

class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (reason?: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.max) {
      await new Promise<void>((resolve, reject) => {
        const waiter = { resolve, reject, signal, onAbort: undefined as (() => void) | undefined };
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          reject(signal?.reason);
        };
        signal?.addEventListener("abort", waiter.onAbort, { once: true });
        this.waiters.push(waiter);
        if (signal?.aborted) {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          signal.removeEventListener("abort", waiter.onAbort);
          reject(signal.reason);
        }
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) {
        if (next.signal && next.onAbort) {
          next.signal.removeEventListener("abort", next.onAbort);
        }
        next.resolve();
      }
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
