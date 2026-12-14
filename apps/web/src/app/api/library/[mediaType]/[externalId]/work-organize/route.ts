import { z } from "zod";
import { AppError } from "@drivevision/core";
import { fail, ok, parseJson } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { logFailure } from "@/lib/logger.server";
import { runWorkOrganize } from "@/lib/media-maintenance.server";
import { resolveMaintenanceRequestIdentity } from "@/lib/media-maintenance-request.server";

const workOrganizeSchema = z.object({
  steps: z
    .array(z.enum(["scan", "cleanup", "dedupe", "rename"]))
    .min(1, "请至少选择一个整理步骤。")
    .max(4)
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ mediaType: string; externalId: string }> }
) {
  await requireApiSession();
  try {
    const identity = await resolveMaintenanceRequestIdentity(request, params);
    const payload = await parseJson(request, (value) =>
      workOrganizeSchema.parse(value)
    );
    return ok(await runWorkOrganize(identity, payload.steps));
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "VALIDATION_ERROR" || error.code === "MEDIA_NOT_FOUND")
    ) {
      await logFailure({
        scope: "work",
        message: "作品整理请求失败。",
        error
      });
    }
    return fail(error);
  }
}
