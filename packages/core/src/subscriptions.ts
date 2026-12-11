import { AppError } from "./errors";
import { isAired, isMovieReleased } from "./date";
import { DOUBAN_WISH_PLUGIN_ID } from "./douban-wish";
import type { AiredEpisode, CoverageEntry, MediaType, SubscriptionStatus } from "./types";

export const SYSTEM_SUBSCRIPTION_SOURCE = "system";

export function subscriptionSubscriberLabel(
  source: string,
  name: string | null | undefined,
  fallbackName = "当前账号"
): string {
  const displayName = name?.trim() ?? "";
  if (source === DOUBAN_WISH_PLUGIN_ID) {
    return displayName ? `豆瓣想看[${displayName}]` : "豆瓣想看";
  }
  return displayName || fallbackName;
}

export interface EpisodeCoverageInput {
  episodes: AiredEpisode[];
  coverage: CoverageEntry[];
  today?: Date;
}

export interface EpisodeCoverageResult {
  aired: AiredEpisode[];
  covered: AiredEpisode[];
  missing: AiredEpisode[];
}

export function computeEpisodeCoverage(input: EpisodeCoverageInput): EpisodeCoverageResult {
  const today = input.today ?? new Date();
  const aired = input.episodes.filter((episode) => isAired(episode.airDate, today));
  const coveredKeys = new Set(
    input.coverage
      .filter((entry) => entry.state === "ingested" || entry.state === "ahead")
      .map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
  );
  const covered = aired.filter((episode) =>
    coveredKeys.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
  );
  const missing = aired.filter(
    (episode) => !coveredKeys.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
  );
  return { aired, covered, missing };
}

export function isSeriesFinished(metadataStatus: string): boolean {
  return ["Ended", "Canceled", "Cancelled"].includes(metadataStatus);
}

export function subscriptionShouldComplete(input: {
  mediaType: MediaType;
  releaseDate: string | null;
  metadataStatus: string;
  episodes: AiredEpisode[];
  coverage: CoverageEntry[];
  seasonNumber: number;
  today?: Date;
}): boolean {
  const today = input.today ?? new Date();
  if (input.mediaType === "movie") {
    return (
      isMovieReleased(input.releaseDate, today) &&
      input.coverage.some(
        (entry) =>
          entry.seasonNumber === 0 &&
          entry.episodeNumber === 0 &&
          (entry.state === "ingested" || entry.state === "ahead")
      )
    );
  }
  if (!isSeriesFinished(input.metadataStatus)) {
    return false;
  }
  const seasonEpisodes = input.episodes.filter(
    (episode) => episode.seasonNumber === input.seasonNumber
  );
  const result = computeEpisodeCoverage({
    episodes: seasonEpisodes,
    coverage: input.coverage
  });
  return result.aired.length > 0 && result.missing.length === 0;
}

export function assertValidSeasonNumbers(mediaType: MediaType, seasonNumbers: number[]): void {
  if (mediaType === "movie") {
    if (seasonNumbers.length !== 1 || seasonNumbers[0] !== 0) {
      throw new AppError("VALIDATION_ERROR", "电影订阅必须使用 seasonNumbers: [0]。");
    }
    return;
  }
  if (
    seasonNumbers.length === 0 ||
    seasonNumbers.some(
      (seasonNumber) => !Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 100
    )
  ) {
    throw new AppError("VALIDATION_ERROR", "电视剧季号不合法。");
  }
  if (new Set(seasonNumbers).size !== seasonNumbers.length) {
    throw new AppError("VALIDATION_ERROR", "电视剧季号不能重复。");
  }
}

export function activeSubscriptionKey(input: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber: number;
}): string {
  return `${input.metadataSource}:${input.externalId}:${input.mediaType}:${input.seasonNumber}`;
}

export function canTransitionSubscription(
  current: SubscriptionStatus,
  next: SubscriptionStatus
): boolean {
  if (current === next) {
    return true;
  }
  if (current === "active" || current === "completed") {
    return next === "cancelled" || (current === "active" && next === "completed");
  }
  return false;
}

export function completionSummary(input: {
  totalEpisodes: number;
  airedEpisodes: number;
  coveredEpisodes: number;
  status: string;
}): string {
  if (input.status === "completed") {
    return "已完成";
  }
  return `${input.coveredEpisodes}/${input.airedEpisodes} 已入库 · 共 ${input.totalEpisodes} 集`;
}
