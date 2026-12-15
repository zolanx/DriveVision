import type { MediaType } from "@drivevision/core";

export interface MediaRouteIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export type RouteSearchParamValue = string | string[] | undefined;

export interface MediaRouteSearchParams {
  media_source?: RouteSearchParamValue;
  media_type?: RouteSearchParamValue;
  media_id?: RouteSearchParamValue;
}

export type ParsedMediaRoute =
  | { status: "empty" }
  | { status: "invalid" }
  | { status: "valid"; identity: MediaRouteIdentity };

export function parseMediaIdentitySearch(
  search: MediaRouteSearchParams
): ParsedMediaRoute {
  const source = firstSearchValue(search.media_source)?.trim() ?? "";
  const mediaType = firstSearchValue(search.media_type)?.trim() ?? "";
  const externalId = firstSearchValue(search.media_id)?.trim() ?? "";
  if (!source && !mediaType && !externalId) {
    return { status: "empty" };
  }
  if (
    !source ||
    source.length > 64 ||
    !externalId ||
    externalId.length > 200 ||
    (mediaType !== "movie" && mediaType !== "tv")
  ) {
    return { status: "invalid" };
  }
  return {
    status: "valid",
    identity: {
      metadataSource: source,
      mediaType,
      externalId
    }
  };
}

export function firstSearchValue(
  value: RouteSearchParamValue
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function mediaDetailHref(
  identity: MediaRouteIdentity,
  extra?: Record<string, string | null | undefined>
): string {
  return mediaHref("/media", identity, extra);
}

export function subscriptionDetailHref(
  identity: MediaRouteIdentity,
  extra?: Record<string, string | null | undefined>
): string {
  return mediaHref("/subscription", identity, extra);
}

export function libraryDetailHref(
  identity: MediaRouteIdentity,
  extra?: Record<string, string | null | undefined>
): string {
  return mediaHref("/library", identity, extra);
}

function mediaHref(
  path: string,
  identity: MediaRouteIdentity,
  extra?: Record<string, string | null | undefined>
): string {
  const query = new URLSearchParams({
    media_source: identity.metadataSource,
    media_type: identity.mediaType,
    media_id: identity.externalId
  });
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value !== null && value !== undefined && value !== "") {
      query.set(key, value);
    }
  }
  return `${path}?${query.toString()}`;
}
