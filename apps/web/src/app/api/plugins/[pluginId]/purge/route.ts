import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { purgePluginData } from "@/lib/plugin-runtime.server";

export async function POST(
  _request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    await purgePluginData(pluginId);
    return ok({ purged: true });
  } catch (error) {
    return fail(error);
  }
}
