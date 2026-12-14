import "server-only";
import { AppError, type MediaType } from "@drivevision/core";
import { resolveMetadataRequestIdentity } from "./metadata.server";

export interface MaintenanceRequestIdentity {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
}

export async function resolveMaintenanceRequestIdentity(
  request: Request,
  params: Promise<{ mediaType: string; externalId: string }>
): Promise<MaintenanceRequestIdentity> {
  const { mediaType, externalId } = await params;
  if (mediaType !== "movie" && mediaType !== "tv") {
    throw new AppError("VALIDATION_ERROR", "媒体类型不合法。");
  }
  const identity = await resolveMetadataRequestIdentity({
    mediaType,
    externalId,
    metadataSource:
      new URL(request.url).searchParams.get("source") ?? undefined
  });
  return {
    metadataSource: identity.source,
    externalId: identity.externalId,
    mediaType
  };
}
