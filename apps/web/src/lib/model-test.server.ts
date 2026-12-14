import "server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";
import { AppError } from "@drivevision/core";

const MODEL_TEST_TIMEOUT_MS = 90_000;

export interface ModelConnectionTarget {
  baseUrl: string;
  modelId: string;
  apiKey: string;
}

export interface ModelConnectionTestResult {
  latencyMs: number;
  response: string;
}

export async function testModelConnection(
  config: ModelConnectionTarget
): Promise<ModelConnectionTestResult> {
  const provider = createOpenAICompatible({
    name: "DriveVision",
    baseURL: config.baseUrl,
    apiKey: config.apiKey || undefined
  });
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    MODEL_TEST_TIMEOUT_MS
  );
  const startedAt = Date.now();

  try {
    const result = await generateText({
      model: provider(config.modelId),
      prompt: "测试连接。请只回复 OK。",
      maxOutputTokens: 8,
      temperature: 0,
      abortSignal: controller.signal
    });
    return {
      latencyMs: Date.now() - startedAt,
      response: result.text.trim().slice(0, 80)
    };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new AppError(
        "MODEL_CONNECTION_TIMEOUT",
        `模型连接超时（${MODEL_TEST_TIMEOUT_MS / 1_000} 秒）。免费模型首次响应可能较慢，可重试或切换到更快的免费模型。`,
        { cause: error, retryable: true }
      );
    }
    const detail =
      error instanceof Error
        ? error.message.replace(/\s+/g, " ").trim().slice(0, 300)
        : "";
    throw new AppError(
      "MODEL_CONNECTION_FAILED",
      detail
        ? `模型连接失败：${detail}`
        : "模型连接失败，请检查 Base URL、Model ID 和 API Key。",
      { cause: error, retryable: true }
    );
  } finally {
    clearTimeout(timeout);
  }
}
