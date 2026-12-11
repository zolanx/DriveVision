import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { deleteLibraryMedia } from "@/lib/library.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { resolveMetadataRequestIdentity } from "@/lib/metadata.server";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ mediaType: string; externalId: string }> }
) {
  await requireApiSession();
  const logger = createLogger("library");
  try {
    const { mediaType, externalId } = await params;
    if (mediaType !== "movie" && mediaType !== "tv") {
      throw new AppError("VALIDATION_ERROR", "媒体类型不合法。");
    }
    const identity = await resolveMetadataRequestIdentity({
      mediaType,
      externalId,
      metadataSource: new URL(request.url).searchParams.get("source") ?? undefined
    });
    const result = await deleteLibraryMedia({
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType
    });
    await logger.info(`已从媒体库删除《${result.title}》。`, {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType
    });
    return ok(result);
  } catch (error) {
    await logFailure({
      scope: "library",
      message: "删除媒体库作品失败。",
      error
    });
    return fail(error);
  }
}
