import { AppError } from "@drivevision/core";
import { fail, ok } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { cancelTask } from "@/lib/inspection.server";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> }
) {
  await requireApiSession();
  try {
    const { kind: rawKind, id: rawId } = await params;
    if (
      rawKind !== "inspection" &&
      rawKind !== "organize" &&
      rawKind !== "reconcile" &&
      rawKind !== "scan" &&
      rawKind !== "cleanup" &&
      rawKind !== "dedupe" &&
      rawKind !== "rename" &&
      rawKind !== "work"
    ) {
      throw new AppError("VALIDATION_ERROR", "任务类型不合法。");
    }
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError("VALIDATION_ERROR", "任务 ID 不合法。");
    }
    return ok(await cancelTask(rawKind, id));
  } catch (error) {
    return fail(error);
  }
}
