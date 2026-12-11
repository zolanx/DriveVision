import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { clearMetadataCache } from "@/lib/metadata-cache.server";

export async function DELETE() {
  await requireApiSession();
  const logger = createLogger("settings");
  try {
    const deleted = await clearMetadataCache();
    await logger.info("元数据缓存已清理。", { deleted });
    return ok({ deleted });
  } catch (error) {
    await logFailure({
      scope: "settings",
      message: "元数据缓存清理失败。",
      error
    });
    return fail(error);
  }
}
