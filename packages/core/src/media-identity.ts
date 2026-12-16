import { AppError } from "./errors";
import {
  type MetadataAdapter,
  type MetadataCanonicalResolution,
  type MetadataEpisode,
  type MetadataMediaDetail,
  type MetadataMediaSummary,
  type MetadataSeason,
  type MetadataSubscriptionResolution,
  type MetadataSubscriptionSeason
} from "./metadata";
import { stripSeasonQualifier } from "./search-query";
import { TMDB_NOT_CONFIGURED } from "./tmdb";
import type { MediaType } from "./types";

export const CANONICAL_METADATA_SOURCE = "tmdb";

export interface MediaIdentityResolutionInput {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export interface MediaSubscriptionResolutionRequest
  extends MediaIdentityResolutionInput {
  seasonNumbers?: readonly number[];
}

export type MetadataAdapterResolver = (
  source: string
) =>
  | MetadataAdapter
  | null
  | undefined
  | Promise<MetadataAdapter | null | undefined>;

export interface MediaIdentityResolverOptions {
  loadCanonicalSeason?: (
    canonicalExternalId: string,
    seasonNumber: number
  ) => Promise<MetadataEpisode[]>;
}

export class MediaIdentityResolver {
  constructor(
    private readonly resolveAdapter: MetadataAdapterResolver,
    private readonly canonicalSource = CANONICAL_METADATA_SOURCE,
    private readonly options: MediaIdentityResolverOptions = {}
  ) {}

  async resolveCanonical(
    input: MediaIdentityResolutionInput
  ): Promise<MetadataCanonicalResolution> {
    if (input.metadataSource === this.canonicalSource) {
      return this.resolveCanonicalIdentity(input);
    }
    const sourceAdapter = await this.getAdapter(input.metadataSource);
    const detail = await this.getSourceDetail(
      sourceAdapter,
      input.mediaType,
      input.externalId
    );
    const target = await this.resolveTargetFromDetail(detail);
    let seasonMappings: MetadataCanonicalResolution["seasonMappings"] = [];
    if (detail.mediaType === "tv") {
      if (target.canonicalSeasonNumber === null) {
        throw new AppError("VALIDATION_ERROR", "无法解析 TMDB 剧集季号。");
      }
      seasonMappings = [
        {
          sourceSeasonNumber:
            detail.sourceSeasonNumber ?? target.canonicalSeasonNumber,
          canonicalSeasonNumbers: [target.canonicalSeasonNumber]
        }
      ];
    }
    return {
      mediaType: detail.mediaType,
      externalId: detail.externalId,
      canonicalSource: this.canonicalSource,
      canonicalExternalId: target.candidate.externalId,
      canonicalMediaType: detail.mediaType,
      title: detail.title,
      year: detail.year,
      seasonMappings,
      matchMethod: target.matchMethod
    };
  }

  async resolveSubscription(
    input: MediaSubscriptionResolutionRequest
  ): Promise<MetadataSubscriptionResolution> {
    if (input.metadataSource === this.canonicalSource) {
      return this.resolveCanonicalSubscription(input);
    }
    const sourceAdapter = await this.getAdapter(input.metadataSource);
    const detail = await this.getSourceDetail(
      sourceAdapter,
      input.mediaType,
      input.externalId
    );
    if (detail.mediaType === "movie") {
      validateMovieSeasons(input.seasonNumbers);
      return {
        mediaType: "movie",
        externalId: detail.externalId,
        title: detail.title,
        year: detail.year,
        seasons: []
      };
    }

    const target = await this.resolveTargetFromDetail(detail);
    const canonicalSeasonNumber = target.canonicalSeasonNumber;
    if (canonicalSeasonNumber === null) {
      throw new AppError("VALIDATION_ERROR", "无法解析 TMDB 剧集季号。");
    }
    const sourceSeasonNumber =
      detail.sourceSeasonNumber ?? canonicalSeasonNumber;
    validateSourceSeasons(input.seasonNumbers, sourceSeasonNumber, detail.title);
    const canonicalSeason = target.canonicalDetail.seasons.find(
      (season) => season.seasonNumber === canonicalSeasonNumber
    );
    if (!canonicalSeason || canonicalSeason.episodeCount <= 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        `TMDB 中没有《${detail.title}》第 ${canonicalSeasonNumber} 季的有效集数。`
      );
    }
    const episodes = await this.loadCanonicalSeason(
      target.candidate.externalId,
      canonicalSeasonNumber
    );
    if (!Array.isArray(episodes) || episodes.length === 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        `TMDB 没有返回《${detail.title}》第 ${canonicalSeasonNumber} 季的分集数据。`
      );
    }
    return {
      mediaType: "tv",
      externalId: detail.externalId,
      title: detail.title,
      year: detail.year,
      seasons: [
        {
          seasonNumber: sourceSeasonNumber,
          title: canonicalSeason.title || `第 ${canonicalSeasonNumber} 季`,
          episodeCount: episodes.length,
          airDate: canonicalSeason.airDate ?? detail.releaseDate,
          episodes: episodes.map((episode) => ({
            ...episode,
            seasonNumber: sourceSeasonNumber
          }))
        }
      ]
    };
  }

  private async resolveCanonicalIdentity(
    input: MediaIdentityResolutionInput
  ): Promise<MetadataCanonicalResolution> {
    const adapter = await this.getAdapter(input.metadataSource);
    const detail = await this.getSourceDetail(
      adapter,
      input.mediaType,
      input.externalId
    );
    return {
      mediaType: detail.mediaType,
      externalId: detail.externalId,
      canonicalSource: this.canonicalSource,
      canonicalExternalId: detail.externalId,
      canonicalMediaType: detail.mediaType,
      title: detail.title,
      year: detail.year,
      seasonMappings:
        detail.mediaType === "tv"
          ? canonicalSeasonMappings(detail)
          : []
    };
  }

  private async resolveCanonicalSubscription(
    input: MediaSubscriptionResolutionRequest
  ): Promise<MetadataSubscriptionResolution> {
    const adapter = await this.getAdapter(input.metadataSource);
    const detail = await this.getSourceDetail(
      adapter,
      input.mediaType,
      input.externalId
    );
    if (detail.mediaType === "movie") {
      validateMovieSeasons(input.seasonNumbers);
      return {
        mediaType: "movie",
        externalId: detail.externalId,
        title: detail.title,
        year: detail.year,
        seasons: []
      };
    }
    const available = detail.seasons
      .filter((season) => season.seasonNumber > 0 && season.episodeCount > 0)
      .sort((left, right) => left.seasonNumber - right.seasonNumber);
    const requested = input.seasonNumbers
      ? [...new Set(input.seasonNumbers)].sort((left, right) => left - right)
      : available.map((season) => season.seasonNumber);
    for (const seasonNumber of requested) {
      if (
        seasonNumber <= 0 ||
        !available.some((season) => season.seasonNumber === seasonNumber)
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          `第 ${seasonNumber} 季不存在或无法解析。`
        );
      }
    }
    if (!this.options.loadCanonicalSeason && !adapter.season) {
      throw new AppError("PROVIDER_NOT_SUPPORTED", "该元数据源暂不支持季集详情。");
    }
    const seasons = await Promise.all(
      requested.map(async (seasonNumber) => {
        const season = detail.seasons.find(
          (item) => item.seasonNumber === seasonNumber
        )!;
        const episodes = await this.loadCanonicalSeason(
          detail.externalId,
          seasonNumber
        );
        return {
          seasonNumber,
          title: season.title,
          episodeCount: episodes.length,
          airDate: season.airDate,
          episodes
        } satisfies MetadataSubscriptionSeason;
      })
    );
    return {
      mediaType: "tv",
      externalId: detail.externalId,
      title: detail.title,
      year: detail.year,
      seasons
    };
  }

  private async resolveTargetFromDetail(detail: MetadataMediaDetail) {
    const canonicalAdapter = await this.getCanonicalDetailAdapter();
    const parsedSeason =
      detail.mediaType === "tv" ? detail.sourceSeasonNumber ?? null : null;
    const tmdbId = detail.externalIds?.tmdb?.trim() || null;
    if (tmdbId) {
      const canonicalDetail = await canonicalAdapter.detail!(
        detail.mediaType,
        tmdbId
      );
      if (canonicalDetail.mediaType !== detail.mediaType) {
        throw new AppError(
          "VALIDATION_ERROR",
          `来源条目《${detail.title}》的 TMDB ID ${tmdbId} 媒体类型不一致。`
        );
      }
      const canonicalSeasonNumber =
        detail.mediaType === "tv"
          ? selectSeasonOrThrow({
              title: detail.title,
              year: detail.year,
              parsedSeason,
              tmdbSeasons: canonicalDetail.seasons
            })
          : null;
      return {
        candidate: summaryFromDetail(canonicalDetail),
        canonicalDetail,
        canonicalSeasonNumber,
        matchMethod: "tmdb_id" as const
      };
    }

    const query =
      stripSeasonQualifier(detail.title) ||
      stripSeasonQualifier(detail.originalTitle) ||
      detail.title.trim();
    const rawCandidates = await canonicalAdapter.search!(query, 1);
    const candidates = dedupeCandidates(
      rawCandidates.filter(
        (candidate) =>
          candidate.mediaType === detail.mediaType &&
          metadataTitleMatches(
            [detail.title, detail.originalTitle],
            [candidate.title, candidate.originalTitle]
          )
      )
    );
    if (candidates.length === 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        `未能在 TMDB 唯一匹配《${detail.title}》。`
      );
    }

    const firstSeasonLike =
      detail.mediaType === "movie" ||
      (parsedSeason !== null && parsedSeason <= 1);
    if (firstSeasonLike) {
      const yearCandidates = detail.year
        ? candidates.filter(
            (candidate) =>
              candidate.year === null ||
              Math.abs(candidate.year - detail.year!) <= 1
          )
        : candidates;
      if (yearCandidates.length !== 1) {
        throw ambiguousTmdbMatch(detail.title);
      }
      const candidate = yearCandidates[0]!;
      const canonicalDetail = await canonicalAdapter.detail!(
        detail.mediaType,
        candidate.externalId
      );
      const canonicalSeasonNumber =
        detail.mediaType === "tv"
          ? selectSeasonOrThrow({
              title: detail.title,
              year: detail.year,
              parsedSeason,
              tmdbSeasons: canonicalDetail.seasons
            })
          : null;
      return {
        candidate,
        canonicalDetail,
        canonicalSeasonNumber,
        matchMethod: "title_year" as const
      };
    }

    const matches: Array<{
      candidate: MetadataMediaSummary;
      canonicalDetail: MetadataMediaDetail;
      canonicalSeasonNumber: number;
    }> = [];
    for (const candidate of candidates.slice(0, 12)) {
      let canonicalDetail: MetadataMediaDetail;
      try {
        canonicalDetail = await canonicalAdapter.detail!(
          detail.mediaType,
          candidate.externalId
        );
      } catch {
        continue;
      }
      try {
        const seasonNumber = selectSeasonOrThrow({
          title: detail.title,
          year: detail.year,
          parsedSeason,
          tmdbSeasons: canonicalDetail.seasons
        });
        const season = canonicalDetail.seasons.find(
          (item) => item.seasonNumber === seasonNumber
        );
        if (!season || season.episodeCount <= 0) {
          continue;
        }
        matches.push({
          candidate,
          canonicalDetail,
          canonicalSeasonNumber: seasonNumber
        });
      } catch {
        continue;
      }
    }
    if (matches.length !== 1) {
      throw ambiguousTmdbMatch(detail.title);
    }
    return {
      ...matches[0]!,
      matchMethod: "title_year" as const
    };
  }

  private async getCanonicalDetailAdapter(): Promise<MetadataAdapter> {
    const adapter = await this.getAdapter(this.canonicalSource);
    if (!adapter.search || !adapter.detail) {
      throw new AppError(
        TMDB_NOT_CONFIGURED,
        "尚未配置 TMDB，无法解析作品的规范身份。"
      );
    }
    return adapter;
  }

  private async loadCanonicalSeason(
    canonicalExternalId: string,
    seasonNumber: number
  ): Promise<MetadataEpisode[]> {
    if (this.options.loadCanonicalSeason) {
      return this.options.loadCanonicalSeason(
        canonicalExternalId,
        seasonNumber
      );
    }
    const adapter = await this.getCanonicalDetailAdapter();
    if (!adapter.season) {
      throw new AppError(
        TMDB_NOT_CONFIGURED,
        "尚未配置 TMDB，无法解析剧集的季与分集。"
      );
    }
    return adapter.season(canonicalExternalId, seasonNumber);
  }

  private async getAdapter(source: string): Promise<MetadataAdapter> {
    const adapter = await this.resolveAdapter(source);
    if (!adapter) {
      if (source === this.canonicalSource) {
        throw new AppError(
          TMDB_NOT_CONFIGURED,
          "尚未配置 TMDB，无法解析作品的规范身份。"
        );
      }
      throw new AppError(
        "PROVIDER_NOT_SUPPORTED",
        `未找到元数据源：${source}。`
      );
    }
    return adapter;
  }

  private async getSourceDetail(
    adapter: MetadataAdapter,
    mediaType: MediaType,
    externalId: string
  ): Promise<MetadataMediaDetail> {
    if (!adapter.detail) {
      throw new AppError(
        "PROVIDER_NOT_SUPPORTED",
        `${adapter.source} 不支持作品详情。`
      );
    }
    return adapter.detail(mediaType, externalId);
  }
}

export function selectCanonicalSeasonNumber(input: {
  title: string;
  year: number | null;
  parsedSeason: number | null;
  tmdbSeasons: readonly MetadataSeason[];
}): number {
  const seasons = input.tmdbSeasons.filter(
    (season) => season.seasonNumber > 0 && season.episodeCount > 0
  );
  if (input.parsedSeason !== null) {
    const season = seasons.find(
      (candidate) => candidate.seasonNumber === input.parsedSeason
    );
    if (!season) {
      throw new Error(`TMDB 中没有《${input.title}》第 ${input.parsedSeason} 季。`);
    }
    if (
      input.year &&
      season.airDate &&
      Number(season.airDate.slice(0, 4)) &&
      Math.abs(Number(season.airDate.slice(0, 4)) - input.year) > 1
    ) {
      throw new Error(
        `《${input.title}》与 TMDB 第 ${input.parsedSeason} 季首播年份不一致。`
      );
    }
    return input.parsedSeason;
  }

  const yearMatched = input.year
    ? seasons.filter(
        (season) =>
          season.airDate &&
          Number(season.airDate.slice(0, 4)) === input.year
      )
    : [];
  if (yearMatched.length === 1) {
    return yearMatched[0]!.seasonNumber;
  }
  if (seasons.length === 1) {
    return seasons[0]!.seasonNumber;
  }
  throw new Error(`无法从标题识别《${input.title}》的季号。`);
}

function canonicalSeasonMappings(
  detail: MetadataMediaDetail
): MetadataCanonicalResolution["seasonMappings"] {
  return detail.seasons
    .filter((season) => season.seasonNumber > 0 && season.episodeCount > 0)
    .sort((left, right) => left.seasonNumber - right.seasonNumber)
    .map((season) => ({
      sourceSeasonNumber: season.seasonNumber,
      canonicalSeasonNumbers: [season.seasonNumber]
    }));
}

function validateMovieSeasons(seasonNumbers?: readonly number[]): void {
  if (
    seasonNumbers &&
    (seasonNumbers.length !== 1 || seasonNumbers[0] !== 0)
  ) {
    throw new AppError("VALIDATION_ERROR", "电影订阅必须使用 season 0。");
  }
}

function validateSourceSeasons(
  seasonNumbers: readonly number[] | undefined,
  sourceSeasonNumber: number,
  title: string
): void {
  if (!seasonNumbers?.length) {
    return;
  }
  if (
    seasonNumbers.length !== 1 ||
    seasonNumbers[0] !== sourceSeasonNumber
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      `来源条目《${title}》对应第 ${sourceSeasonNumber} 季。`
    );
  }
}

function selectSeasonOrThrow(input: {
  title: string;
  year: number | null;
  parsedSeason: number | null;
  tmdbSeasons: readonly MetadataSeason[];
}): number {
  try {
    return selectCanonicalSeasonNumber(input);
  } catch (error) {
    throw new AppError(
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "无法解析剧集的季号。",
      { cause: error }
    );
  }
}

function ambiguousTmdbMatch(title: string): AppError {
  return new AppError(
    "VALIDATION_ERROR",
    `《${title}》在 TMDB 存在多个候选，无法自动关联。`
  );
}

function summaryFromDetail(detail: MetadataMediaDetail): MetadataMediaSummary {
  return {
    source: detail.source,
    mediaType: detail.mediaType,
    externalId: detail.externalId,
    title: detail.title,
    originalTitle: detail.originalTitle,
    year: detail.year,
    overview: detail.overview,
    posterPath: detail.posterPath,
    backdropPath: detail.backdropPath,
    genreIds: detail.genreIds,
    popularity: detail.popularity,
    voteAverage: detail.voteAverage
  };
}

function dedupeCandidates(
  candidates: readonly MetadataMediaSummary[]
): MetadataMediaSummary[] {
  const seen = new Set<string>();
  const result: MetadataMediaSummary[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.mediaType}:${candidate.externalId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

function metadataTitleMatches(
  sourceValues: readonly (string | null | undefined)[],
  candidateValues: readonly (string | null | undefined)[]
): boolean {
  const sourceNames = compactMetadataTitles(sourceValues);
  const candidateNames = compactMetadataTitles(candidateValues);
  if (sourceNames.size === 0 || candidateNames.size === 0) {
    return false;
  }
  for (const source of sourceNames) {
    if (candidateNames.has(source)) {
      return true;
    }
  }
  return false;
}

function compactMetadataTitles(
  values: readonly (string | null | undefined)[]
): Set<string> {
  const names = new Set<string>();
  for (const value of values) {
    if (!value?.trim()) {
      continue;
    }
    for (const variant of [stripSeasonQualifier(value), value]) {
      const compact = variant
        .normalize("NFKC")
        .toLocaleLowerCase()
        .replace(/[（(][^）)]*[）)]/g, " ")
        .replace(/[^\p{L}\p{N}]+/gu, "");
      if (compact) {
        names.add(compact);
      }
    }
  }
  return names;
}
