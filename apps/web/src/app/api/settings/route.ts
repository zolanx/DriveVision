import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  getSettings,
  getSettingsView,
  saveSettings,
  settingsUpdateSchema
} from "@/lib/settings.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { rebuildAllStrmFiles } from "@/lib/strm.server";
import { clearStrmPlaybackCache } from "@/lib/strm-playback.server";

export async function GET() {
  await requireApiSession();
  try {
    return ok(await getSettingsView());
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  await requireApiSession();
  const logger = createLogger("settings");
  let sections: string[] = [];
  try {
    const input = await parseJson(request, (value) => settingsUpdateSchema.parse(value));
    sections = Object.keys(input);
    const previous = await getSettings();
    const saved = await saveSettings(input);
    clearStrmPlaybackCache();
    if (
      saved.strmEnabled &&
      (!previous.strmEnabled ||
        previous.strmRoot !== saved.strmRoot ||
        previous.appBaseUrl !== saved.appBaseUrl)
    ) {
      try {
        const summary = await rebuildAllStrmFiles(await getSettings(), { logger });
        await logger.info("STRM 文件已同步。", summary);
      } catch (error) {
        await logger.warning("STRM 文件同步失败，设置已保存。", {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    await logger.info("应用设置已更新。", { sections });
    return ok(saved);
  } catch (error) {
    await logFailure({
      scope: "settings",
      message: "应用设置更新失败。",
      error,
      details: sections.length > 0 ? { sections } : undefined
    });
    return fail(error);
  }
}
