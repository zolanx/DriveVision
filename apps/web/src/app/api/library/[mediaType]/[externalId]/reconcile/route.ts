import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { reconcileLibraryMedia } from "@/lib/inspection.server";
import { AppError } from "@drivevision/core";
import { logFailure } from "@/lib/logger.server";
import { resolveMetadataRequestIdentity } from "@/lib/metadata.server";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ mediaType: string; externalId: string }> }
) {
  await requireApiSession();
  try {
    const { mediaType: rawMediaType, externalId } = await params;
    if (rawMediaType !== "movie" && rawMediaType !== "tv") {
      throw new AppError("VALIDATION_ERROR", "媒体类型不合法。");
    }
    const identity = await resolveMetadataRequestIdentity({
      mediaType: rawMediaType,
      externalId,
      metadataSource: new URL(request.url).searchParams.get("source") ?? undefined
    });
    return ok(
      await reconcileLibraryMedia({
        metadataSource: identity.source,
        externalId: identity.externalId,
        mediaType: rawMediaType
      })
    );
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "VALIDATION_ERROR" || error.code === "MEDIA_NOT_FOUND")
    ) {
      await logFailure({
        scope: "library",
        message: "重新核对媒体库请求失败。",
        error
      });
    }
    return fail(error);
  }
}
