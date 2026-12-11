import { isBuiltInPluginId } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail } from "@/lib/api.server";
import { readBuiltinPluginReadme } from "@/lib/plugin-builtin.server";
import { readInstalledPluginReadme } from "@/lib/plugin-packages.server";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const readme = isBuiltInPluginId(pluginId)
      ? await readBuiltinPluginReadme(pluginId)
      : await readInstalledPluginReadme(pluginId);
    return new Response(readme.content, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(readme.fileName)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }
    });
  } catch (error) {
    return fail(error);
  }
}
