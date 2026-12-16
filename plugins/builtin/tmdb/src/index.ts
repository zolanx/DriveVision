import {
  PluginSdkError,
  createWorkerServer,
  type JsonRpcRequest,
  type MetadataMediaType,
  type MetadataProviderCapability,
  type WorkerContext
} from "@drivevision/plugin-sdk";

const API_SERVERS = [
  "https://api.themoviedb.org",
  "https://api.tmdb.org"
] as const;
type TmdbApiServer = (typeof API_SERVERS)[number];
const DEFAULT_API_SERVER: TmdbApiServer = API_SERVERS[0];
const DEFAULT_IMAGE_BASE_URL = "https://image.tmdb.org";
const DEFAULT_LANGUAGE = "zh-CN";
const ATTEMPT_TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 12_000;

interface TmdbRuntimeConfig {
  apiServer: string;
  imageBaseUrl: string;
  language: string;
  cacheTtlHours: number;
}

interface WorkerConfigInput {
  apiServer?: unknown;
  imageBaseUrl?: unknown;
  language?: unknown;
  cacheTtlHours?: unknown;
}

const preferredApiBaseUrls = new Map<string, string>();
let runtimeConfig: TmdbRuntimeConfig = {
  apiServer: DEFAULT_API_SERVER,
  imageBaseUrl: DEFAULT_IMAGE_BASE_URL,
  language: DEFAULT_LANGUAGE,
  cacheTtlHours: 24
};
let apiKeyCache: string | null | undefined;

function resetConfig(value: unknown): void {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as WorkerConfigInput)
      : {};
  const apiServer: TmdbApiServer =
    typeof input.apiServer === "string" &&
    API_SERVERS.some((server) => server === input.apiServer)
      ? (input.apiServer as TmdbApiServer)
      : DEFAULT_API_SERVER;
  const imageBaseUrl =
    typeof input.imageBaseUrl === "string" && input.imageBaseUrl.trim()
      ? input.imageBaseUrl.trim().replace(/\/+$/, "")
      : DEFAULT_IMAGE_BASE_URL;
  const language =
    typeof input.language === "string" && input.language.trim()
      ? input.language.trim()
      : DEFAULT_LANGUAGE;
  const cacheTtlHours =
    typeof input.cacheTtlHours === "number" &&
    Number.isInteger(input.cacheTtlHours) &&
    input.cacheTtlHours >= 0 &&
    input.cacheTtlHours <= 168
      ? input.cacheTtlHours
      : 24;
  runtimeConfig = {
    apiServer,
    imageBaseUrl,
    language,
    cacheTtlHours
  };
  apiKeyCache = undefined;
  preferredApiBaseUrls.clear();
}

function capability(): MetadataProviderCapability {
  return {
    id: "tmdb",
    type: "metadata-provider",
    label: "TMDB",
    description: "The Movie Database 元数据源。",
    capabilities: {
      discover: true,
      discoverAll: true,
      search: true,
      detail: true,
      season: true,
      healthCheck: true
    },
    imageUrlTemplate: `${runtimeConfig.imageBaseUrl}/t/p/{size}{path}`,
    cacheTtlHours: runtimeConfig.cacheTtlHours
  };
}

async function getApiKey(context: WorkerContext): Promise<string> {
  if (apiKeyCache !== undefined) {
    if (!apiKeyCache) {
      throw tmdbError(
        "TMDB_NOT_CONFIGURED",
        "尚未配置 TMDB API Key，请在插件设置中填写。"
      );
    }
    return apiKeyCache;
  }
  const result = await context.host.call("secrets.get", { key: "apiKey" });
  const value =
    result &&
    typeof result === "object" &&
    "value" in result &&
    typeof result.value === "string"
      ? result.value.trim()
      : "";
  apiKeyCache = value || null;
  if (!apiKeyCache) {
    throw tmdbError(
      "TMDB_NOT_CONFIGURED",
      "尚未配置 TMDB API Key，请在插件设置中填写。"
    );
  }
  return apiKeyCache;
}

async function discoverAll(context: WorkerContext) {
  const [movies, tv, anime] = await Promise.all([
    discoverMedia(context, "movie", {
      sort_by: "popularity.desc",
      include_adult: "false"
    }),
    discoverMedia(context, "tv", {
      sort_by: "popularity.desc",
      without_genres: "16",
      "vote_count.gte": "20"
    }),
    discoverMedia(context, "tv", {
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

async function discoverMedia(
  context: WorkerContext,
  mediaType: MetadataMediaType,
  params: Record<string, string> = {}
) {
  const payload = await requestJson<{ results?: TmdbRawMedia[] }>(
    context,
    `/discover/${mediaType}`,
    {
      language: runtimeConfig.language,
      page: "1",
      ...params
    }
  );
  return (payload.results ?? []).map((item) =>
    normalizeMedia(item, mediaType)
  );
}

async function searchMedia(
  context: WorkerContext,
  query: string,
  page = 1
) {
  const cleaned = stripSeasonQualifier(query);
  if (!cleaned) {
    return [];
  }
  const payload = await requestJson<{ results?: TmdbRawMedia[] }>(
    context,
    "/search/multi",
    {
      query: cleaned,
      include_adult: "false",
      language: runtimeConfig.language,
      page: String(page)
    }
  );
  return (payload.results ?? [])
    .filter(
      (
        item
      ): item is TmdbRawMedia & { media_type: MetadataMediaType } =>
        item.media_type === "movie" || item.media_type === "tv"
    )
    .map((item) => normalizeMedia(item, item.media_type));
}

async function detailMedia(
  context: WorkerContext,
  mediaType: MetadataMediaType,
  externalId: string
) {
  const tmdbId = parseExternalId(externalId);
  const payload = await requestJson<TmdbRawMedia>(
    context,
    `/${mediaType}/${tmdbId}`,
    {
      language: runtimeConfig.language,
      append_to_response:
        mediaType === "movie"
          ? "release_dates,credits"
          : "content_ratings,credits"
    }
  );
  const summary = normalizeMedia(payload, mediaType);
  const countries =
    mediaType === "movie"
      ? uniqueCountryCodes(
          (payload.production_countries ?? []).map(
            (country) => country.iso_3166_1
          )
        )
      : uniqueCountryCodes(payload.origin_country ?? []);
  const certifications = normalizeCertifications(payload, mediaType);
  return {
    ...summary,
    genres: payload.genres ?? [],
    status: payload.status ?? "",
    releaseDate:
      mediaType === "movie"
        ? payload.release_date ?? null
        : payload.first_air_date ?? null,
    runtime: payload.runtime ?? null,
    numberOfSeasons:
      payload.number_of_seasons ?? payload.seasons?.length ?? 0,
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
    originalLanguage:
      payload.original_language?.trim().toLowerCase() || null,
    countries,
    certifications,
    restricted: hasRestrictedCertification(certifications),
    nextEpisodeToAir: normalizeEpisodeAir(payload.next_episode_to_air),
    lastEpisodeToAir: normalizeEpisodeAir(payload.last_episode_to_air),
    ratingCount: payload.vote_count ?? 0,
    credits: normalizeCredits(payload.credits)
  };
}

async function seasonEpisodes(
  context: WorkerContext,
  externalId: string,
  seasonNumber: number
) {
  const tmdbId = parseExternalId(externalId);
  const payload = await requestJson<TmdbSeasonDetail>(
    context,
    `/tv/${tmdbId}/season/${seasonNumber}`,
    { language: runtimeConfig.language }
  );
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

async function healthCheck(context: WorkerContext): Promise<null> {
  await requestJson(context, "/configuration");
  return null;
}

async function requestJson<T>(
  context: WorkerContext,
  path: string,
  params: Record<string, string> = {}
): Promise<T> {
  const apiKey = await getApiKey(context);
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const { configured, urls } = requestBaseUrls();
  let lastError: unknown;
  let timedOut = false;

  for (const [index, baseUrl] of urls.entries()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      timedOut = true;
      break;
    }
    const url = new URL(`${baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    url.searchParams.set("api_key", apiKey);
    const timeoutMs = Math.max(
      1_000,
      Math.min(index === 0 ? ATTEMPT_TIMEOUT_MS : remaining, remaining)
    );
    let response: { status: number; body: string };
    try {
      response = await context.host.call("http.request", {
        url: url.toString(),
        headers: {
          accept: "application/json"
        },
        timeoutMs,
        maxBytes: 5 * 1024 * 1024
      });
    } catch (error) {
      lastError = error;
      if (hostErrorCode(error) === "PLUGIN_UNAUTHORIZED") {
        throw error;
      }
      timedOut =
        hostErrorCode(error) === "PLUGIN_HTTP_TIMEOUT" ||
        isTimeoutError(error);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw tmdbError(
        "TMDB_UPSTREAM_ERROR",
        `TMDB 返回 HTTP ${response.status}。`,
        { status: response.status }
      );
    }
    if (configured && index > 0) {
      preferredApiBaseUrls.set(configured, baseUrl);
    }
    try {
      return JSON.parse(response.body) as T;
    } catch {
      throw tmdbError("TMDB_UPSTREAM_ERROR", "TMDB 返回结构无法解析。");
    }
  }

  if (timedOut) {
    throw tmdbError("TMDB_TIMEOUT", "TMDB 请求超时，请稍后重试。");
  }
  throw tmdbError(
    "TMDB_UPSTREAM_ERROR",
    "无法连接 TMDB。",
    lastError instanceof Error ? { cause: lastError.message } : undefined
  );
}

function requestBaseUrls(): { configured: string | null; urls: string[] } {
  const baseUrl = `${runtimeConfig.apiServer.replace(/\/+$/, "")}/3`;
  const configured = API_SERVERS.find((server) => baseUrl.startsWith(server));
  if (!configured) {
    return { configured: null, urls: [baseUrl] };
  }
  const suffix = baseUrl.slice(configured.length);
  const urls = [
    `${configured}${suffix}`,
    ...API_SERVERS.filter((server) => server !== configured).map(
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

function normalizeMedia(
  item: TmdbRawMedia,
  mediaType: MetadataMediaType
) {
  const date =
    mediaType === "movie" ? item.release_date : item.first_air_date;
  return {
    source: "tmdb",
    externalId: String(item.id),
    mediaType,
    title:
      (mediaType === "movie" ? item.title : item.name) ?? "未命名",
    originalTitle:
      (mediaType === "movie"
        ? item.original_title
        : item.original_name) ??
      item.title ??
      item.name ??
      "未命名",
    year: date ? Number(date.slice(0, 4)) || null : null,
    overview: item.overview ?? "",
    posterPath: item.poster_path ?? null,
    backdropPath: item.backdrop_path ?? null,
    genreIds:
      item.genre_ids ?? item.genres?.map((genre) => genre.id) ?? [],
    popularity: item.popularity ?? 0,
    voteAverage: item.vote_average ?? 0
  };
}

function normalizeEpisodeAir(episode: TmdbRawMedia["next_episode_to_air"]) {
  if (
    !episode ||
    !Number.isInteger(episode.season_number) ||
    !Number.isInteger(episode.episode_number)
  ) {
    return null;
  }
  return {
    seasonNumber: episode.season_number,
    episodeNumber: episode.episode_number,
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
  mediaType: MetadataMediaType
) {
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
            source: "movie_release"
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
        source: "tv_content_rating"
      }
    ];
  });
}

function normalizeCredits(credits: TmdbRawMedia["credits"]) {
  return {
    directors: uniquePeople(
      (credits?.crew ?? [])
        .filter((person) => person.job === "Director")
        .map((person) => ({
          id: person.id ? String(person.id) : null,
          name: person.name?.trim() ?? "",
          role: "导演",
          avatarPath: person.profile_path ?? null
        }))
    ),
    writers: uniquePeople(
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
    ),
    cast: uniquePeople(
      (credits?.cast ?? []).slice(0, 12).map((person) => ({
        id: person.id ? String(person.id) : null,
        name: person.name?.trim() ?? "",
        role: person.character?.trim() || null,
        avatarPath: person.profile_path ?? null
      }))
    )
  };
}

function uniquePeople(people: TmdbCreditPerson[]) {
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

const RESTRICTED_CERTIFICATIONS: Record<string, string[]> = {
  US: ["R", "NC-17", "TV-MA"],
  GB: ["18", "R18", "R18+"],
  UK: ["18", "R18", "R18+"],
  DE: ["18", "FSK 18"],
  FR: ["18", "18+"],
  JP: ["R18", "R18+"],
  KR: ["18", "19"],
  HK: ["III"],
  TW: ["18", "18+"],
  AU: ["R18+", "X18+"],
  CA: ["R", "18+"],
  NZ: ["R18", "R18+"],
  BR: ["18"],
  ES: ["18"],
  IT: ["18"],
  NL: ["18"],
  SE: ["18"],
  DK: ["18"],
  NO: ["18"],
  FI: ["18"],
  PL: ["18"],
  RU: ["18+"],
  IN: ["A"],
  SG: ["R21", "M18"],
  MY: ["18"],
  TH: ["18", "20"],
  ID: ["21+"],
  PH: ["R-18"],
  MX: ["C"],
  AR: ["18"],
  PT: ["18"],
  IE: ["18"],
  ZA: ["18"],
  CN: ["18", "18+", "III"]
};

function hasRestrictedCertification(
  certifications: Array<{ country: string; rating: string }>
): boolean {
  return certifications.some((item) => {
    const country = item.country.trim().toUpperCase();
    const rating = item.rating
      .trim()
      .toUpperCase()
      .replace(/\s+/g, " ")
      .replace(/^FSK\s*/, "");
    return RESTRICTED_CERTIFICATIONS[country]?.includes(rating) ?? false;
  });
}

function stripSeasonQualifier(query: string): string {
  return query
    .replace(/第\s*[0-9一二三四五六七八九十百]+\s*季/gi, " ")
    .replace(/\bseason\s*\d+\b/gi, " ")
    .replace(/\bS\d{1,2}\b/gi, " ")
    .replace(/全\s*\d*\s*季/gi, " ")
    .replace(/[（(]\s*(?:已完结|全集|全季)\s*[）)]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseExternalId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw tmdbError("TMDB_UPSTREAM_ERROR", "TMDB ID 无效。");
  }
  return id;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return true;
  }
  return /超时|timeout/i.test(error.message);
}

function hostErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("data" in error)) {
    return null;
  }
  const data = error.data;
  if (!data || typeof data !== "object" || !("code" in data)) {
    return null;
  }
  return typeof data.code === "string" ? data.code : null;
}

function tmdbError(
  code: string,
  message: string,
  details?: Record<string, unknown>
): PluginSdkError {
  return new PluginSdkError(-32000, message, {
    code,
    ...(details ?? {})
  });
}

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

interface TmdbCreditPerson {
  id: string | null;
  name: string;
  role: string | null;
  avatarPath: string | null;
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

export function createTmdbWorkerMethods() {
  return {
    "plugin.initialize": async (
      params: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => {
      const input =
        params && typeof params === "object" && !Array.isArray(params)
          ? (params as Record<string, unknown>)
          : {};
      const config =
        input.config &&
        typeof input.config === "object" &&
        !Array.isArray(input.config)
          ? input.config
          : {};
      resetConfig(config);
      await context.host.call("capabilities.replaceAll", {
        capabilities: [capability()]
      });
      return {
        pluginId: "tmdb",
        manifest: input.manifest ?? null,
        config
      };
    },
    "metadataProvider.discoverAll": async (
      _params: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => discoverAll(context),
    "metadataProvider.discover": async (
      rawParams: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => {
      const params = readObject(rawParams);
      return discoverMedia(
        context,
        readMediaType(params.mediaType),
        readStringRecord(params.params)
      );
    },
    "metadataProvider.search": async (
      rawParams: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => {
      const params = readObject(rawParams);
      const page =
        typeof params.page === "number" && Number.isInteger(params.page)
          ? params.page
          : 1;
      return searchMedia(
        context,
        typeof params.query === "string" ? params.query : "",
        page
      );
    },
    "metadataProvider.detail": async (
      rawParams: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => {
      const params = readObject(rawParams);
      return detailMedia(
        context,
        readMediaType(params.mediaType),
        readRequiredString(params.externalId, "TMDB ID 无效。")
      );
    },
    "metadataProvider.season": async (
      rawParams: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => {
      const params = readObject(rawParams);
      const seasonNumber = params.seasonNumber;
      if (
        typeof seasonNumber !== "number" ||
        !Number.isInteger(seasonNumber) ||
        seasonNumber < 0
      ) {
        throw tmdbError("TMDB_UPSTREAM_ERROR", "季号无效。");
      }
      return seasonEpisodes(
        context,
        readRequiredString(params.externalId, "TMDB ID 无效。"),
        seasonNumber
      );
    },
    "metadataProvider.healthCheck": async (
      _params: unknown,
      _request: JsonRpcRequest,
      context: WorkerContext
    ) => healthCheck(context)
  };
}

function readObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readMediaType(value: unknown): MetadataMediaType {
  if (value === "movie" || value === "tv") {
    return value;
  }
  throw tmdbError("TMDB_UPSTREAM_ERROR", "媒体类型无效。");
}

function readRequiredString(value: unknown, message: string): string {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  throw tmdbError("TMDB_UPSTREAM_ERROR", message);
}

function readStringRecord(value: unknown): Record<string, string> {
  const input = readObject(value);
  return Object.fromEntries(
    Object.entries(input).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

const server = createWorkerServer({
  methods: createTmdbWorkerMethods()
});

if (/[\\/]dist[\\/]index\.mjs$/.test(process.argv[1] ?? "")) {
  server.start();
}
