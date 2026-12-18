export type MediaType = "movie" | "tv";

export interface MediaIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export type MediaIdentityParse =
  | { status: "none" }
  | { status: "valid"; identity: MediaIdentity }
  | { status: "invalid" };

function firstValue(params: URLSearchParams, keys: string[]) {
  for (const key of keys) {
    const value = params.get(key)?.trim();
    if (value) return value;
  }
  return "";
}

export function parseMediaIdentity(params: URLSearchParams): MediaIdentityParse {
  const metadataSource = firstValue(params, ["media_source", "metadataSource", "source"]);
  const mediaType = firstValue(params, ["media_type", "mediaType"]);
  const externalId = firstValue(params, ["media_id", "externalId"]);
  const anyPresent = Boolean(metadataSource || mediaType || externalId);
  if (!anyPresent) return { status: "none" };
  if (
    !metadataSource ||
    !externalId ||
    (mediaType !== "movie" && mediaType !== "tv")
  ) {
    return { status: "invalid" };
  }
  return {
    status: "valid",
    identity: { metadataSource, mediaType, externalId }
  };
}

export function mediaDetailHref(
  identity: MediaIdentity,
  options: { from?: string; q?: string } = {}
) {
  const params = new URLSearchParams({
    media_source: identity.metadataSource,
    media_type: identity.mediaType,
    media_id: identity.externalId
  });
  if (options.from) params.set("from", options.from);
  if (options.q) params.set("q", options.q);
  return `/media?${params}`;
}

export function subscriptionDetailHref(
  identity: MediaIdentity,
  options: { from?: string; month?: string } = {}
) {
  const params = new URLSearchParams({
    media_source: identity.metadataSource,
    media_type: identity.mediaType,
    media_id: identity.externalId
  });
  if (options.from) params.set("from", options.from);
  if (options.month) params.set("month", options.month);
  return `/subscription?${params}`;
}

export function libraryDetailHref(identity: MediaIdentity) {
  return `/library?${new URLSearchParams({
    media_source: identity.metadataSource,
    media_type: identity.mediaType,
    media_id: identity.externalId
  })}`;
}

export function mediaTypeLabel(
  mediaType: MediaType,
  genreIds?: readonly number[] | null
) {
  if (mediaType === "movie") return "电影";
  return genreIds?.includes(16) ? "动漫" : "电视剧";
}

export function stripSeasonQualifier(query: string) {
  return query
    .replace(/第\s*[0-9一二三四五六七八九十百]+\s*季/gi, " ")
    .replace(/\bseason\s*\d+\b/gi, " ")
    .replace(/\bS\d{1,2}\b/gi, " ")
    .replace(/全\s*\d*\s*季/gi, " ")
    .replace(/[（(]\s*(?:已完结|全集|全季)\s*[）)]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAiredDate(value: string | null | undefined, today = new Date()) {
  if (!value) return false;
  const date = today.toISOString().slice(0, 10);
  return value <= date;
}

export function subscriberLabel(
  source: string,
  name: string | null | undefined,
  fallback = "当前账号"
) {
  const displayName = name?.trim() ?? "";
  if (source === "douban-wish") {
    return displayName ? `豆瓣想看[${displayName}]` : "豆瓣想看";
  }
  return displayName || fallback;
}
