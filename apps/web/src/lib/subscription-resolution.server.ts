import "server-only";
import {
  AppError,
  assertValidSeasonNumbers,
  type MediaType,
  type MetadataEpisode
} from "@drivevision/core";
import {
  getCachedMetadataDetail,
  getCachedMetadataSeason
} from "./metadata-cache.server";
import {
  createMetadataRuntime,
  resolveMetadataIdentity
} from "./metadata.server";
import type { AppSettings } from "./settings.server";

export interface SubscriptionResolutionIdentity {
  source: string;
  externalId: string;
  mediaType: MediaType;
}

export interface ResolvedSubscriptionSeason {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  airDate: string | null;
  episodes: MetadataEpisode[];
}

export interface ResolvedSubscriptionMetadata {
  source: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  seasons: ResolvedSubscriptionSeason[];
}

export async function resolveSubscriptionMetadata(
  settings: AppSettings,
  input: SubscriptionResolutionIdentity,
  options: {
    seasonNumbers?: readonly number[];
    includeEpisodes?: boolean;
  } = {}
): Promise<ResolvedSubscriptionMetadata> {
  const identity = resolveMetadataIdentity(settings, {
    mediaType: input.mediaType,
    metadataSource: input.source,
    externalId: input.externalId
  });
  const runtime = createMetadataRuntime(settings, identity.source);
  const detail = (
    await getCachedMetadataDetail(
      settings,
      identity.mediaType,
      identity.externalId,
      { source: identity.source }
    )
  ).data;
  if (detail.mediaType !== identity.mediaType) {
    throw new AppError("VALIDATION_ERROR", "作品类型与元数据不一致。");
  }
  const posterUrl =
    runtime.client.imageUrl?.(detail.posterPath, "small") ?? null;
  const requestedSeasons = options.seasonNumbers
    ? [...new Set(options.seasonNumbers)]
    : undefined;

  if (identity.mediaType === "movie") {
    if (requestedSeasons) {
      assertValidSeasonNumbers("movie", requestedSeasons);
    }
    return {
      source: identity.source,
      externalId: identity.externalId,
      mediaType: "movie",
      title: detail.title,
      year: detail.year,
      posterUrl,
      seasons: []
    };
  }

  if (
    !runtime.client.resolveSubscription &&
    !runtime.manifest.capabilities.season
  ) {
    throw new AppError(
      "PROVIDER_NOT_SUPPORTED",
      `${runtime.manifest.name}暂不支持订阅季解析。`
    );
  }
  if (requestedSeasons) {
    assertValidSeasonNumbers("tv", [...requestedSeasons]);
  }

  let seasons: ResolvedSubscriptionSeason[];
  if (runtime.client.resolveSubscription) {
    const resolved = await runtime.client.resolveSubscription({
      mediaType: "tv",
      externalId: identity.externalId
    });
    seasons = resolved.seasons
      .filter(
        (season) =>
          season.seasonNumber > 0 && season.episodeCount > 0
      )
      .map((season) => ({
        seasonNumber: season.seasonNumber,
        title: season.title,
        episodeCount: season.episodeCount,
        airDate: season.airDate,
        episodes:
          options.includeEpisodes === false ? [] : season.episodes
      }));
  } else {
    const availableSeasons = detail.seasons
      .filter(
        (season) =>
          season.seasonNumber > 0 && season.episodeCount > 0
      )
      .sort((left, right) => left.seasonNumber - right.seasonNumber);
    if (requestedSeasons) {
      for (const seasonNumber of requestedSeasons) {
        if (
          !availableSeasons.some(
            (season) => season.seasonNumber === seasonNumber
          )
        ) {
          throw new AppError(
            "VALIDATION_ERROR",
            `第 ${seasonNumber} 季不存在。`
          );
        }
      }
    }
    const selectedSeasons = requestedSeasons
      ? availableSeasons.filter((season) =>
          requestedSeasons.includes(season.seasonNumber)
        )
      : availableSeasons;
    seasons = await Promise.all(
      selectedSeasons.map(async (season) => ({
        seasonNumber: season.seasonNumber,
        title: season.title,
        episodeCount: season.episodeCount,
        airDate: season.airDate,
        episodes:
          options.includeEpisodes === false
            ? []
            : (
                await getCachedMetadataSeason(
                  settings,
                  identity.externalId,
                  season.seasonNumber,
                  { source: identity.source }
                )
              ).data
      }))
    );
  }

  seasons.sort((left, right) => left.seasonNumber - right.seasonNumber);
  if (requestedSeasons) {
    for (const seasonNumber of requestedSeasons) {
      if (
        !seasons.some((season) => season.seasonNumber === seasonNumber)
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          `第 ${seasonNumber} 季不存在或无法解析。`
        );
      }
    }
    const requestedSet = new Set(requestedSeasons);
    seasons = seasons.filter((season) =>
      requestedSet.has(season.seasonNumber)
    );
  }

  return {
    source: identity.source,
    externalId: identity.externalId,
    mediaType: "tv",
    title: detail.title,
    year: detail.year,
    posterUrl,
    seasons
  };
}
