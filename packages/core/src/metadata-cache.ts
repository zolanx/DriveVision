import type { MediaType } from "./types";

const NEXT_EPISODE_REFRESH_DELAY_MS = 12 * 60 * 60 * 1_000;
const STALE_RETRY_MS = 60 * 60 * 1_000;

export interface MetadataDetailExpiryInput {
  mediaType: MediaType;
  fetchedAt: Date;
  ttlHours: number;
  nextEpisodeAirDate: string | null;
}

export function computeMetadataDetailExpiresAt(
  input: MetadataDetailExpiryInput
): Date {
  const ttlExpiry = input.fetchedAt.getTime() + input.ttlHours * 60 * 60 * 1_000;
  if (input.mediaType !== "tv" || !input.nextEpisodeAirDate) {
    return new Date(ttlExpiry);
  }
  const airDate = Date.parse(
    input.nextEpisodeAirDate.includes("T")
      ? input.nextEpisodeAirDate
      : `${input.nextEpisodeAirDate}T00:00:00Z`
  );
  if (!Number.isFinite(airDate)) {
    return new Date(ttlExpiry);
  }
  const refreshAt =
    airDate + NEXT_EPISODE_REFRESH_DELAY_MS > input.fetchedAt.getTime()
      ? airDate + NEXT_EPISODE_REFRESH_DELAY_MS
      : input.fetchedAt.getTime() + STALE_RETRY_MS;
  return new Date(Math.min(ttlExpiry, refreshAt));
}
