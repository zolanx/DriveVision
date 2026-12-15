import "server-only";
import { AppError, type MediaType } from "@drivevision/core";
import { resolveSubscriptionMetadata } from "./subscription-resolution.server";
import { getCrossSourceStatus } from "./subscription-status.server";
import type { AppSettings } from "./settings.server";

export interface SubscriptionSeasonOption {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  airDate: string | null;
  subscribed: boolean;
}

export interface SubscriptionOptionsResult {
  title: string;
  year: number | null;
  posterUrl: string | null;
  seasons: SubscriptionSeasonOption[];
  warning: string | null;
  subscribed?: boolean;
}

export async function getSubscriptionOptions(
  settings: AppSettings,
  identity: {
    source: string;
    externalId: string;
    mediaType: MediaType;
  }
): Promise<SubscriptionOptionsResult> {
  const status = await getCrossSourceStatus(
    settings,
    {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: identity.mediaType
    },
    { lookup: true }
  );
  const subscribedSeasons = new Set(status.subscribedSeasons);
  const existingSeasons = [...subscribedSeasons].sort(
    (left, right) => left - right
  );

  if (identity.mediaType === "movie") {
    const resolved = await resolveSubscriptionMetadata(
      settings,
      identity,
      { includeEpisodes: false }
    );
    return {
      title: resolved.title,
      year: resolved.year,
      posterUrl: resolved.posterUrl,
      seasons: [],
      warning: null,
      subscribed: status.subscribed
    };
  }

  try {
    const resolved = await resolveSubscriptionMetadata(
      settings,
      identity,
      { includeEpisodes: false }
    );
    const resolvedSeasons = new Set(
      resolved.seasons.map((season) => season.seasonNumber)
    );
    const seasons = resolved.seasons.map((season) => ({
      seasonNumber: season.seasonNumber,
      title: season.title,
      episodeCount: season.episodeCount,
      airDate: season.airDate,
      subscribed: subscribedSeasons.has(season.seasonNumber)
    }));
    for (const seasonNumber of existingSeasons) {
      if (resolvedSeasons.has(seasonNumber)) {
        continue;
      }
      seasons.push({
        seasonNumber,
        title: `第 ${seasonNumber} 季`,
        episodeCount: 0,
        airDate: null,
        subscribed: true
      });
    }
    seasons.sort((left, right) => left.seasonNumber - right.seasonNumber);
    return {
      title: resolved.title,
      year: resolved.year,
      posterUrl: resolved.posterUrl,
      seasons,
      warning: null
    };
  } catch (error) {
    if (existingSeasons.length === 0) {
      throw error;
    }
    const sample = status.subscriptions[0];
    return {
      title: sample?.title ?? identity.externalId,
      year: sample?.year ?? null,
      posterUrl: null,
      seasons: existingSeasons
        .map((seasonNumber) => ({
          seasonNumber,
          title: `第 ${seasonNumber} 季`,
          episodeCount: 0,
          airDate: null,
          subscribed: true
        }))
        .sort((left, right) => left.seasonNumber - right.seasonNumber),
      warning:
        error instanceof AppError
          ? error.message
          : "季信息暂时无法解析，仅显示已订阅季。"
    };
  }
}
