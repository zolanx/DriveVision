import { AppError } from "@drivevision/core";
import { fail, ok } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { logFailure } from "@/lib/logger.server";
import { deleteMediaOrganizationFile } from "@/lib/media-organize.server";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const cloudFileId = parseCloudFileId((await params).id);
    return ok(await deleteMediaOrganizationFile(cloudFileId));
  } catch (error) {
    await logFailure({
      scope: "organize",
      message: "删除媒体整理记录失败。",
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
