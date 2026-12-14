import { AppError } from "@drivevision/core";
import { fail, ok } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { logFailure } from "@/lib/logger.server";
import { runMediaStep } from "@/lib/media-maintenance.server";
import { resolveMaintenanceRequestIdentity } from "@/lib/media-maintenance-request.server";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ mediaType: string; externalId: string }> }
) {
  await requireApiSession();
  try {
    const identity = await resolveMaintenanceRequestIdentity(request, params);
    return ok(await runMediaStep(identity, "cleanup"));
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "VALIDATION_ERROR" || error.code === "MEDIA_NOT_FOUND")
    ) {
      await logFailure({
        scope: "cleanup",
        message: "媒体清理请求失败。",
        error
      });
    }
    return fail(error);
  }
}
