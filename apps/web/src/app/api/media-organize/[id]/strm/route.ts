import { AppError } from "@drivevision/core";
import { fail, ok } from "@/lib/api.server";
import { requireApiSession } from "@/lib/auth.server";
import { logFailure } from "@/lib/logger.server";
import { regenerateMediaFileStrm } from "@/lib/media-organize.server";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const cloudFileId = parseCloudFileId((await params).id);
    return ok(await regenerateMediaFileStrm(cloudFileId));
  } catch (error) {
    await logFailure({
      scope: "strm",
      message: "重新生成单个文件的 STRM 失败。",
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
