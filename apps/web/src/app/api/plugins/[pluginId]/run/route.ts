import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { runPluginTask } from "@/lib/plugin-tasks.server";

const runSchema = z
  .object({
    capabilityId: z.string().trim().min(1).max(128).optional(),
    scheduleId: z.string().trim().min(1).max(128).optional()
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
      runSchema.parse(value ?? {})
    );
    return ok(
      await runPluginTask({
        pluginId,
        capabilityId: input.capabilityId,
        scheduleId: input.scheduleId,
        trigger: "manual"
      })
    );
  } catch (error) {
    return fail(error);
  }
}
