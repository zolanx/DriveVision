import { AppError } from "./errors";
import { hasRestrictedCertification } from "./custom-directory";
import type {
  MetadataCertification,
  MetadataCreditPerson,
  MetadataDiscoverGroup,
  MetadataEpisode,
  MetadataEpisodeAir,
  MetadataMediaCredits,
  MetadataMediaDetail,
  MetadataMediaSummary
} from "./metadata";
import type { MediaType } from "./types";
import { stripSeasonQualifier } from "./search-query";

interface TmdbRawMedia {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids?: number[];
  genres?: Array<{ id: number; name: string }>;
  popularity?: number;
  vote_average?: number;
  vote_count?: number;
  status?: string;
  runtime?: number | null;
  number_of_seasons?: number;
  original_language?: string;
  production_countries?: Array<{ iso_3166_1?: string }>;
  origin_country?: string[];
  release_dates?: {
    results?: Array<{
      iso_3166_1?: string;
      release_dates?: Array<{
        certification?: string;
        iso_639_1?: string;
        release_date?: string;
        type?: number;
      }>;
    }>;
  };
  content_ratings?: {
    results?: Array<{
      iso_3166_1?: string;
      rating?: string;
      descriptors?: string[];
    }>;
  };
  credits?: {
    cast?: Array<{
      id?: number;
      name?: string;
      character?: string;
      profile_path?: string | null;
    }>;
    crew?: Array<{
      id?: number;
      name?: string;
      job?: string;
      department?: string;
      profile_path?: string | null;
    }>;
  };
  seasons?: Array<{
    season_number: number;
    name?: string;
    overview?: string;
    air_date?: string | null;
    episode_count?: number;
    poster_path?: string | null;
  }>;
  next_episode_to_air?: {
    season_number?: number;
    episode_number?: number;
    name?: string;
    air_date?: string | null;
  } | null;
  last_episode_to_air?: {
    season_number?: number;
    episode_number?: number;
    name?: string;
    air_date?: string | null;
  } | null;
}

interface TmdbSeasonDetail {
  episodes?: Array<{
    season_number: number;
    episode_number: number;
    name?: string;
    overview?: string;
    air_date?: string | null;
    runtime?: number | null;
    still_path?: string | null;
  }>;
}

export interface TmdbClientOptions {
  apiKey: string;
  language?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export const TMDB_API_SERVERS = [
  "https://api.themoviedb.org",
  "https://api.tmdb.org"
] as const;

export type TmdbApiServer = (typeof TMDB_API_SERVERS)[number];

export const DEFAULT_TMDB_API_SERVER: TmdbApiServer = TMDB_API_SERVERS[0];
export const DEFAULT_TMDB_IMAGE_BASE_URL = "https://image.tmdb.org";
export const TMDB_NOT_CONFIGURED = "TMDB_NOT_CONFIGURED";
const TMDB_ATTEMPT_TIMEOUT_MS = 4_000;
const TMDB_TOTAL_TIMEOUT_MS = 12_000;
const preferredApiBaseUrls = new Map<string, string>();

export class TmdbClient {
  private readonly apiKey: string;
  private readonly language: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: TmdbClientOptions) {
    if (!options.apiKey) {
      throw new AppError(TMDB_NOT_CONFIGURED, "未配置 TMDB API Key。");
    }
    this.apiKey = options.apiKey;
    this.language = options.language ?? "zh-CN";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? "https://api.themoviedb.org/3";
  }

  async discoverAll(): Promise<MetadataDiscoverGroup[]> {
    const [movies, tv, anime] = await Promise.all([
      this.discover("movie", { sort_by: "popularity.desc", include_adult: "false" }),
      this.discover("tv", {
        sort_by: "popularity.desc",
        without_genres: "16",
        "vote_count.gte": "20"
      }),
      this.discover("tv", {
        sort_by: "popularity.desc",
        with_genres: "16",
        "vote_count.gte": "10"
      })
    ]);
    return [
      { key: "movie", title: "热门电影", items: movies.slice(0, 10) },
      { key: "tv", title: "热门剧集", items: tv.slice(0, 10) },
      { key: "anime", title: "热门动漫", items: anime.slice(0, 10) }
    ];
  }

  async discover(
    mediaType: MediaType,
    params: Record<string, string> = {}
  ): Promise<MetadataMediaSummary[]> {
    const payload = await this.get<{ results?: TmdbRawMedia[] }>(
      `/discover/${mediaType}`,
      {
        language: this.language,
        page: "1",
        ...params
      }
    );
    return (payload.results ?? []).map((item) => this.normalize(item, mediaType));
  }

  async search(query: string, page = 1): Promise<MetadataMediaSummary[]> {
    const cleaned = stripSeasonQualifier(query);
    if (!cleaned) {
      return [];
    }
    const payload = await this.get<{ results?: TmdbRawMedia[] }>("/search/multi", {
      query: cleaned,
      include_adult: "false",
      language: this.language,
      page: String(page)
    });
    return (payload.results ?? [])
      .filter((item) => item.media_type === "movie" || item.media_type === "tv")
      .map((item) => this.normalize(item, item.media_type as MediaType));
  }

  async detail(
    mediaType: MediaType,
    tmdbId: number
  ): Promise<MetadataMediaDetail> {
    const payload = await this.get<TmdbRawMedia>(`/${mediaType}/${tmdbId}`, {
      language: this.language,
      append_to_response:
        mediaType === "movie"
          ? "release_dates,credits"
          : "content_ratings,credits"
    });
    const summary = this.normalize(payload, mediaType);
    const countries =
      mediaType === "movie"
        ? uniqueCountryCodes(
            (payload.production_countries ?? []).map((country) => country.iso_3166_1)
          )
        : uniqueCountryCodes(payload.origin_country ?? []);
    const certifications = normalizeCertifications(payload, mediaType);
    return {
      ...summary,
      genres: payload.genres ?? [],
      status: payload.status ?? "",
      releaseDate:
        mediaType === "movie" ? payload.release_date ?? null : payload.first_air_date ?? null,
      runtime: payload.runtime ?? null,
      numberOfSeasons: payload.number_of_seasons ?? payload.seasons?.length ?? 0,
      seasons: (payload.seasons ?? [])
        .filter((season) => season.season_number > 0)
        .map((season) => ({
          seasonNumber: season.season_number,
          title: season.name ?? `第 ${season.season_number} 季`,
          overview: season.overview ?? "",
          airDate: season.air_date ?? null,
          episodeCount: season.episode_count ?? 0,
          posterPath: season.poster_path ?? null
        })),
      originalLanguage: payload.original_language?.trim().toLowerCase() || null,
      countries,
      certifications,
      restricted: hasRestrictedCertification(certifications),
      nextEpisodeToAir: normalizeEpisodeAir(payload.next_episode_to_air),
      lastEpisodeToAir: normalizeEpisodeAir(payload.last_episode_to_air),
      ratingCount: payload.vote_count ?? 0,
      credits: normalizeCredits(payload.credits)
    };
  }

  async season(tmdbId: number, seasonNumber: number): Promise<MetadataEpisode[]> {
    const payload = await this.get<TmdbSeasonDetail>(`/tv/${tmdbId}/season/${seasonNumber}`, {
      language: this.language
    });
    return (payload.episodes ?? []).map((episode) => ({
      seasonNumber: episode.season_number,
      episodeNumber: episode.episode_number,
      title: episode.name ?? `第 ${episode.episode_number} 集`,
      overview: episode.overview ?? "",
      airDate: episode.air_date ?? null,
      runtime: episode.runtime ?? null,
      stillPath: episode.still_path ?? null
    }));
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const useBearer = this.apiKey.startsWith("eyJ");
    const deadline = Date.now() + TMDB_TOTAL_TIMEOUT_MS;
    const { configured, urls: baseUrls } = this.requestBaseUrls();
    let lastError: unknown;
    let timedOut = false;

    for (const [index, baseUrl] of baseUrls.entries()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        timedOut = true;
        break;
      }
      const url = new URL(`${baseUrl}${path}`);
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
      if (!useBearer) {
        url.searchParams.set("api_key", this.apiKey);
      }
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          headers: {
            accept: "application/json",
            ...(useBearer ? { authorization: `Bearer ${this.apiKey}` } : {})
          },
          signal: AbortSignal.timeout(
            Math.min(
              index === 0 ? TMDB_ATTEMPT_TIMEOUT_MS : remaining,
              remaining
            )
          ),
          next: { revalidate: 900 }
        } as RequestInit);
      } catch (error) {
        lastError = error;
        timedOut = isTimeoutError(error);
        continue;
      }
      if (!response.ok) {
        throw new AppError("TMDB_UPSTREAM_ERROR", `TMDB 返回 HTTP ${response.status}。`, {
          details: { status: response.status }
        });
      }
      if (configured && index > 0) {
        preferredApiBaseUrls.set(configured, baseUrl);
      }
      try {
        return (await response.json()) as T;
      } catch (error) {
        throw new AppError("TMDB_UPSTREAM_ERROR", "TMDB 返回结构无法解析。", {
          cause: error
        });
      }
    }

    if (timedOut) {
      throw new AppError("TMDB_TIMEOUT", "TMDB 请求超时，请稍后重试。", {
        cause: lastError
      });
    }
    throw new AppError("TMDB_UPSTREAM_ERROR", "无法连接 TMDB。", { cause: lastError });
  }

  private requestBaseUrls(): { configured: string | null; urls: string[] } {
    const baseUrl = this.baseUrl.replace(/\/+$/, "");
    const configured = TMDB_API_SERVERS.find(
      (server) => baseUrl === server || baseUrl.startsWith(`${server}/`)
    );
    if (!configured) {
      return { configured: null, urls: [baseUrl] };
    }
    const suffix = baseUrl.slice(configured.length);
    const urls = [
      `${configured}${suffix}`,
      ...TMDB_API_SERVERS.filter((server) => server !== configured).map(
        (server) => `${server}${suffix}`
      )
    ];
    const preferred = preferredApiBaseUrls.get(configured);
    if (preferred && urls.includes(preferred)) {
      return {
        configured,
        urls: [preferred, ...urls.filter((url) => url !== preferred)]
      };
    }
    return { configured, urls };
  }

  private normalize(
    item: TmdbRawMedia,
    mediaType: MediaType
  ): MetadataMediaSummary {
    const date = mediaType === "movie" ? item.release_date : item.first_air_date;
    return {
      source: "tmdb",
      externalId: String(item.id),
      mediaType,
      title: (mediaType === "movie" ? item.title : item.name) ?? "未命名",
      originalTitle:
        (mediaType === "movie" ? item.original_title : item.original_name) ??
        item.title ??
        item.name ??
        "未命名",
      year: date ? Number(date.slice(0, 4)) || null : null,
      overview: item.overview ?? "",
      posterPath: item.poster_path ?? null,
      backdropPath: item.backdrop_path ?? null,
      genreIds: item.genre_ids ?? item.genres?.map((genre) => genre.id) ?? [],
      popularity: item.popularity ?? 0,
      voteAverage: item.vote_average ?? 0
    };
  }
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return true;
  }
  const cause = error.cause;
  return (
    cause instanceof Error &&
    (cause.name === "TimeoutError" ||
      cause.name === "AbortError" ||
      /timeout/i.test(cause.message))
  );
}

function normalizeEpisodeAir(
  episode:
    | {
        season_number?: number;
        episode_number?: number;
        name?: string;
        air_date?: string | null;
      }
    | null
    | undefined
): MetadataEpisodeAir | null {
  if (
    !episode ||
    !Number.isInteger(episode.season_number) ||
    !Number.isInteger(episode.episode_number)
  ) {
    return null;
  }
  return {
    seasonNumber: episode.season_number as number,
    episodeNumber: episode.episode_number as number,
    title: episode.name?.trim() || `第 ${episode.episode_number} 集`,
    airDate: episode.air_date ?? null
  };
}

function uniqueCountryCodes(values: Array<string | undefined>): string[] {
  return [
    ...new Set(
      values
        .map((value) => value?.trim().toUpperCase())
        .filter((value): value is string => Boolean(value))
    )
  ];
}

function normalizeCertifications(
  payload: TmdbRawMedia,
  mediaType: MediaType
): MetadataCertification[] {
  if (mediaType === "movie") {
    return (payload.release_dates?.results ?? []).flatMap((country) => {
      const countryCode = country.iso_3166_1?.trim().toUpperCase();
      if (!countryCode) {
        return [];
      }
      return (country.release_dates ?? []).flatMap((release) => {
        const rating = release.certification?.trim();
        if (!rating) {
          return [];
        }
        return [
          {
            country: countryCode,
            rating,
            language: release.iso_639_1?.trim().toLowerCase() || null,
            releaseType: release.type ?? null,
            source: "movie_release" as const
          }
        ];
      });
    });
  }
  return (payload.content_ratings?.results ?? []).flatMap((rating) => {
    const countryCode = rating.iso_3166_1?.trim().toUpperCase();
    const value = rating.rating?.trim();
    if (!countryCode || !value) {
      return [];
    }
    return [
      {
        country: countryCode,
        rating: value,
        language: null,
        releaseType: null,
        source: "tv_content_rating" as const
      }
    ];
  });
}

function normalizeCredits(
  credits: TmdbRawMedia["credits"]
): MetadataMediaCredits {
  const cast = uniquePeople(
    (credits?.cast ?? []).slice(0, 12).map((person) => ({
      id: person.id ? String(person.id) : null,
      name: person.name?.trim() ?? "",
      role: person.character?.trim() || null,
      avatarPath: person.profile_path ?? null
    }))
  );
  const directors = uniquePeople(
    (credits?.crew ?? [])
      .filter((person) => person.job === "Director")
      .map((person) => ({
        id: person.id ? String(person.id) : null,
        name: person.name?.trim() ?? "",
        role: "导演",
        avatarPath: person.profile_path ?? null
      }))
  );
  const writers = uniquePeople(
    (credits?.crew ?? [])
      .filter((person) =>
        ["Writer", "Screenplay", "Story"].includes(person.job ?? "")
      )
      .map((person) => ({
        id: person.id ? String(person.id) : null,
        name: person.name?.trim() ?? "",
        role: "编剧",
        avatarPath: person.profile_path ?? null
      }))
  );
  return { directors, writers, cast };
}

function uniquePeople(
  people: MetadataCreditPerson[]
): MetadataCreditPerson[] {
  const seen = new Set<string>();
  return people.filter((person) => {
    if (!person.name) {
      return false;
    }
    const key = person.id ?? person.name;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function tmdbImageUrl(
  path: string | null,
  size: "w342" | "w500" | "w780" | "original" = "w500",
  imageBaseUrl = DEFAULT_TMDB_IMAGE_BASE_URL
): string | null {
  if (!path) {
    return null;
  }
  const normalizedBaseUrl = imageBaseUrl.trim().replace(/\/+$/, "") || DEFAULT_TMDB_IMAGE_BASE_URL;
  return `${normalizedBaseUrl}/t/p/${size}${path}`;
}
