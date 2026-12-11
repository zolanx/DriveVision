import { AppError } from "@drivevision/core";
import { fail, ok } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { reorganizeMediaFile } from "@/lib/inspection.server";
import { logFailure } from "@/lib/logger.server";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const cloudFileId = parseCloudFileId((await params).id);
    return ok(await reorganizeMediaFile(cloudFileId));
  } catch (error) {
    await logFailure({
      scope: "organize",
      message: "重新整理单个文件失败。",
      error
    });
    return fail(error);
  }
}

function parseCloudFileId(value: string): number {
  const cloudFileId = Number(value);
  if (!Number.isInteger(cloudFileId) || cloudFileId <= 0) {
    throw new AppError("VALIDATION_ERROR", "媒体文件编号不合法。");
  }
  return cloudFileId;
}
