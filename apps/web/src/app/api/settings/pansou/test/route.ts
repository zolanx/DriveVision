import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { getPanSouClient } from "@/lib/env.server";
import { panSouBaseUrlSchema } from "@/lib/settings.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const testSchema = z.object({
  baseUrl: panSouBaseUrlSchema
});

export async function POST(request: Request) {
  await requireApiSession();
  const logger = createLogger("search");
  try {
    const { baseUrl } = await parseJson(request, (value) => testSchema.parse(value));
    const startedAt = Date.now();
    const health = await getPanSouClient(baseUrl).health();
    const result = {
      baseUrl,
      latencyMs: Date.now() - startedAt,
      health
    };
    await logger.info("盘搜健康检查成功。", result);
    return ok(result);
  } catch (error) {
    await logFailure({
      scope: "search",
      message: "盘搜健康检查失败。",
      error
    });
    return fail(error);
  }
}
