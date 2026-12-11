import { z } from "zod";
import { AppError, DEFAULT_JYING_BASE_URL } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { getJyingClient } from "@/lib/env.server";
import { getSettings } from "@/lib/settings.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const testSchema = z.object({
  apiKey: z
    .string()
    .max(2_000)
    .transform((value) => value.trim())
    .optional()
});

export async function POST(request: Request) {
  await requireApiSession();
  const logger = createLogger("search");
  try {
    const input = await parseJson(request, (value) => testSchema.parse(value));
    const apiKey = input.apiKey || (await getSettings()).jyingApiKey;
    if (!apiKey) {
      throw new AppError("VALIDATION_ERROR", "请填写聚影 API Key。");
    }
    const startedAt = Date.now();
    const result = await getJyingClient(apiKey).testConnection();
    const response = {
      baseUrl: DEFAULT_JYING_BASE_URL,
      latencyMs: Date.now() - startedAt,
      ...result
    };
    await logger.info("聚影连接测试成功。", response);
    return ok(response);
  } catch (error) {
    await logFailure({
      scope: "search",
      message: "聚影连接测试失败。",
      error
    });
    return fail(error);
  }
}
