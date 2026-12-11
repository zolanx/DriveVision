import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { rebuildAllStrmFiles } from "@/lib/strm.server";
import { clearStrmPlaybackCache } from "@/lib/strm-playback.server";

export async function POST() {
  await requireApiSession();
  const logger = createLogger("strm");
  try {
    const settings = await getSettings();
    if (!settings.strmEnabled) {
      throw new AppError("VALIDATION_ERROR", "请先启用 STRM。");
    }
    clearStrmPlaybackCache();
    const summary = await rebuildAllStrmFiles(settings, { logger });
    await logger.info("STRM 文件已重新生成。", summary);
    return ok(summary);
  } catch (error) {
    await logFailure({
      scope: "strm",
      message: "STRM 文件重新生成失败。",
      error
    });
    return fail(error);
  }
}
