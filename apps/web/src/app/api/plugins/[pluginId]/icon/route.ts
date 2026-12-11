import { isBuiltInPluginId } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail } from "@/lib/api.server";
import { readBuiltinPluginIcon } from "@/lib/plugin-builtin.server";
import { readInstalledPluginIcon } from "@/lib/plugin-packages.server";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const icon = isBuiltInPluginId(pluginId)
      ? await readBuiltinPluginIcon(pluginId)
      : await readInstalledPluginIcon(pluginId);
    return new Response(new Uint8Array(icon.body), {
      headers: {
        "content-type": icon.contentType,
        "cache-control": "private, max-age=60",
        "content-security-policy":
          "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        "x-content-type-options": "nosniff"
      }
    });
  } catch (error) {
    return fail(error);
  }
}
