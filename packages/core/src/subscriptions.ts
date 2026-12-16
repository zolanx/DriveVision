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
  return ["Ended", "Canceled", "Cancelled", "已完结", "已取消"].includes(
    metadataStatus
  );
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

export interface FullLibraryInput {
  mediaType: MediaType;
  metadataStatus: string;
  episodes: AiredEpisode[];
  coverage: CoverageEntry[];
  ignoredSeasonNumbers?: readonly number[];
  today?: Date;
}

export interface MediaLibrarySeasonProgress {
  totalEpisodes: number;
  coveredEpisodes: number;
  ignoredEpisodes: number;
}

export function summarizeMediaLibraryProgress(
  seasons: readonly MediaLibrarySeasonProgress[]
): { covered: number; total: number } {
  const covered = seasons.reduce(
    (sum, season) => sum + Math.max(0, season.coveredEpisodes),
    0
  );
  const visibleTotal = seasons.reduce(
    (sum, season) =>
      sum +
      Math.max(
        0,
        season.totalEpisodes - Math.max(0, season.ignoredEpisodes)
      ),
    0
  );
  return { covered, total: Math.max(visibleTotal, covered) };
}

export function isFullyIngested(input: FullLibraryInput): boolean {
  const coveredKeys = new Set(
    input.coverage
      .filter((entry) => entry.state === "ingested" || entry.state === "ahead")
      .map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
  );
  if (input.mediaType === "movie") {
    return coveredKeys.has("0:0");
  }
  if (!isSeriesFinished(input.metadataStatus)) {
    return false;
  }
  const ignoredSeasons = new Set(input.ignoredSeasonNumbers ?? []);
  const regularAired = input.episodes.filter((episode) => {
    if (episode.seasonNumber <= 0 || ignoredSeasons.has(episode.seasonNumber)) {
      return false;
    }
    return isAired(episode.airDate, input.today ?? new Date());
  });
  return (
    regularAired.length > 0 &&
    regularAired.every((episode) =>
      coveredKeys.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
    )
  );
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

export interface SeasonSubscriptionToggle {
  seasonNumber: number;
  subscribed: boolean;
}

export interface SubscriptionReconciliationPlan {
  create: number[];
  remove: number[];
  unchanged: number[];
}

export function assertValidSeasonToggles(
  toggles: readonly SeasonSubscriptionToggle[]
): void {
  if (toggles.length === 0) {
    throw new AppError("VALIDATION_ERROR", "至少需要提供一个订阅季开关。");
  }
  if (
    toggles.some(
      (toggle) =>
        !Number.isInteger(toggle.seasonNumber) ||
        toggle.seasonNumber < 1 ||
        toggle.seasonNumber > 100
    )
  ) {
    throw new AppError("VALIDATION_ERROR", "订阅季号不合法。");
  }
  if (
    new Set(toggles.map((toggle) => toggle.seasonNumber)).size !==
    toggles.length
  ) {
    throw new AppError("VALIDATION_ERROR", "订阅季号不能重复。");
  }
}

export function planSubscriptionReconciliation(input: {
  mediaType: MediaType;
  existingSeasons: readonly number[];
  desired: readonly SeasonSubscriptionToggle[];
}): SubscriptionReconciliationPlan {
  if (input.mediaType !== "tv") {
    throw new AppError("VALIDATION_ERROR", "电影订阅不支持按季对账。");
  }
  assertValidSeasonToggles(input.desired);
  const existing = new Set(
    input.existingSeasons.filter(
      (seasonNumber) => Number.isInteger(seasonNumber) && seasonNumber > 0
    )
  );
  const create: number[] = [];
  const remove: number[] = [];
  const unchanged: number[] = [];
  for (const toggle of input.desired) {
    const isSubscribed = existing.has(toggle.seasonNumber);
    if (toggle.subscribed && !isSubscribed) {
      create.push(toggle.seasonNumber);
    } else if (!toggle.subscribed && isSubscribed) {
      remove.push(toggle.seasonNumber);
    } else {
      unchanged.push(toggle.seasonNumber);
    }
  }
  const ascending = (left: number, right: number) => left - right;
  return {
    create: create.sort(ascending),
    remove: remove.sort(ascending),
    unchanged: unchanged.sort(ascending)
  };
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
