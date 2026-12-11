import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { executePluginDataAction } from "@/lib/plugin-data-actions.server";

const actionSchema = z
  .object({
    actionId: z.string().trim().min(1).max(128),
    params: z.unknown().optional()
  })
  .strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ pluginId: string }> }
) {
  await requireApiSession();
  try {
    const { pluginId } = await context.params;
    const input = await parseJson(request, (value) =>
      actionSchema.parse(value)
    );
    const result = await executePluginDataAction({
      pluginId,
      actionId: input.actionId,
      params: input.params
    });
    return ok({ actionId: input.actionId, result });
  } catch (error) {
    return fail(error);
  }
}
