import { z } from "zod";
import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { getPluginDataSnapshot } from "@/lib/plugin-data-views.server";
import {
  getPluginSettings,
  pluginSettingsSaveSchema,
  savePluginSettings
} from "@/lib/plugin-settings.server";
import {
  getPluginRuntimeStatus,
  setInstalledPluginEnabled,
  uninstallPlugin
} from "@/lib/plugin-runtime.server";

export async function GET(
  request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const section = new URL(request.url).searchParams.get("section");
    if (section === "data") {
      return ok(await getPluginDataSnapshot(pluginId));
    }
    if (section === "settings") {
      return ok(await getPluginSettings(pluginId));
    }
    const status = await getPluginRuntimeStatus(pluginId);
    if (!status) {
      throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
    }
    return ok(status);
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const input = await parseJson(request, (value) =>
      z.object({ enabled: z.boolean() }).strict().parse(value)
    );
    await setInstalledPluginEnabled(pluginId, input.enabled);
    return ok(await getPluginRuntimeStatus(pluginId));
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const raw = await request.clone().json().catch(() => null);
    const settings = pluginSettingsSaveSchema.safeParse(raw);
    if (!settings.success) {
      throw new AppError("VALIDATION_ERROR", "插件设置参数不合法。");
    }
    await savePluginSettings(pluginId, settings.data);
    return ok({ saved: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const retainData =
      new URL(request.url).searchParams.get("retainData") === "true";
    await uninstallPlugin(pluginId, { retainData });
    return ok(await getPluginRuntimeStatus(pluginId));
  } catch (error) {
    return fail(error);
  }
}
