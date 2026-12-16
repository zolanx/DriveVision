import { z } from "zod";
import { AppError } from "./errors";
import { parseDoubanSeasonNumber } from "./douban-wish";
import { MediaIdentityResolver } from "./media-identity";
import {
  METADATA_PROVIDER_CONTRACT_VERSION,
  type MetadataClient,
  type MetadataClientContext,
  type MetadataCanonicalResolution,
  type MetadataCreditPerson,
  type MetadataDiscoverGroup,
  type MetadataEpisode,
  type MetadataImageSize,
  type MetadataMediaDetail,
  type MetadataMediaSummary,
  type MetadataProvider,
  type MetadataProviderManifest,
  type MetadataSubscriptionResolution,
  type MetadataSubscriptionResolutionInput
} from "./metadata";
import type { MediaType } from "./types";

export const DOUBAN_METADATA_SOURCE = "douban";

const DOUBAN_MOBILE_BASE_URL = "https://m.douban.com";
const DOUBAN_REQUEST_TIMEOUT_MS = 12_000;
const DOUBAN_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const doubanMetadataConfigSchema = z.object({});

export type DoubanMetadataConfig = z.infer<typeof doubanMetadataConfigSchema>;

export const doubanMetadataManifest = {
  id: DOUBAN_METADATA_SOURCE,
  name: "豆瓣",
  description: "豆瓣电影与剧集元数据源，提供热门发现、搜索、详情和剧集订阅解析。",
  version: "1.2.0",
  contractVersion: METADATA_PROVIDER_CONTRACT_VERSION,
  required: false,
  canDisable: true,
  capabilities: {
    discover: true,
    discoverAll: true,
    search: true,
    detail: true,
    season: true,
    imageUrl: true,
    healthCheck: true
  },
  configFields: [],
  configSchema: doubanMetadataConfigSchema
} satisfies MetadataProviderManifest<DoubanMetadataConfig>;

interface DoubanRating {
  count?: number;
  max?: number;
  star_count?: number;
  value?: number;
}

interface DoubanImage {
  url?: string;
}

interface DoubanPerson {
  id?: string | number;
  name?: string;
  character?: string;
  avatar?: DoubanImage;
  avatar_url?: string;
}

interface DoubanSubject {
  id?: string | number;
  tmdb_id?: string | number;
  tmdbId?: string | number;
  title?: string;
  original_title?: string;
  aka?: string[];
  year?: string | number;
  type?: string;
  is_tv?: boolean;
  durations?: string[];
  countries?: string[];
  languages?: string[];
  genres?: string[];
  cover_url?: string;
  pic?: {
    large?: string;
    normal?: string;
  };
  cover?: DoubanImage;
  intro?: string;
  rating?: DoubanRating;
  pubdate?: string[];
  release_date?: string;
  episodes_count?: number;
  last_episode_number?: number;
  uri?: string;
  card_subtitle?: string;
  info?: string;
  actors?: DoubanPerson[];
  directors?: DoubanPerson[];
  writers?: DoubanPerson[];
}

interface DoubanSearchResponse {
  subjects?: {
    items?: Array<{
      target?: DoubanSubject;
      target_type?: string;
    }>;
  };
}

interface DoubanCollectionResponse {
  subject_collection_items?: DoubanSubject[];
}

const DOUBAN_DISCOVER_COLLECTIONS = [
  {
    key: "movie" as const,
    title: "豆瓣热门电影",
    collection: "movie_hot_gaia",
    mediaType: "movie" as const
  },
  {
    key: "tv" as const,
    title: "豆瓣热门剧集",
    collection: "tv_hot",
    mediaType: "tv" as const
  },
  {
    key: "anime" as const,
    title: "豆瓣热门动漫",
    collection: "tv_animation",
    mediaType: "tv" as const
  }
];

const GENRE_IDS: Record<string, number> = {
  动作: 28,
  冒险: 12,
  动画: 16,
  喜剧: 35,
  犯罪: 80,
  纪录片: 99,
  剧情: 18,
  家庭: 10751,
  奇幻: 14,
  历史: 36,
  恐怖: 27,
  音乐: 10402,
  悬疑: 9648,
  爱情: 10749,
  科幻: 878,
  惊悚: 53,
  战争: 10752,
  西部: 37,
  动作冒险: 10759,
  儿童: 10762,
  新闻: 10763,
  真人秀: 10764,
  科幻奇幻: 10765,
  肥皂剧: 10766,
  脱口秀: 10767,
  战争政治: 10768
};

const COUNTRY_CODES: Record<string, string> = {
  中国大陆: "CN",
  中国: "CN",
  中国香港: "HK",
  香港: "HK",
  中国台湾: "TW",
  台湾: "TW",
  美国: "US",
  英国: "GB",
  日本: "JP",
  韩国: "KR",
  法国: "FR",
  德国: "DE",
  意大利: "IT",
  西班牙: "ES",
  印度: "IN",
  泰国: "TH",
  加拿大: "CA",
  澳大利亚: "AU",
  新西兰: "NZ",
  俄罗斯: "RU",
  巴西: "BR",
  墨西哥: "MX",
  瑞典: "SE",
  挪威: "NO",
  丹麦: "DK",
  芬兰: "FI",
  荷兰: "NL",
  比利时: "BE",
  爱尔兰: "IE",
  波兰: "PL",
  土耳其: "TR",
  阿根廷: "AR",
  伊朗: "IR",
  以色列: "IL",
  罗马尼亚: "RO",
  捷克: "CZ",
  奥地利: "AT",
  瑞士: "CH",
  葡萄牙: "PT",
  希腊: "GR",
  新加坡: "SG",
  马来西亚: "MY",
  印度尼西亚: "ID",
  菲律宾: "PH",
  越南: "VN"
};

const LANGUAGE_CODES: Record<string, string> = {
  汉语普通话: "zh",
  普通话: "zh",
  中文: "zh",
  汉语: "zh",
  粤语: "zh",
  英语: "en",
  日语: "ja",
  韩语: "ko",
  法语: "fr",
  德语: "de",
  西班牙语: "es",
  意大利语: "it",
  葡萄牙语: "pt",
  俄语: "ru",
  泰语: "th",
  印地语: "hi",
  土耳其语: "tr",
  阿拉伯语: "ar",
  希伯来语: "he",
  波兰语: "pl",
  荷兰语: "nl",
  瑞典语: "sv",
  挪威语: "no",
  丹麦语: "da",
  芬兰语: "fi",
  希腊语: "el",
  捷克语: "cs",
  罗马尼亚语: "ro",
  匈牙利语: "hu",
  越南语: "vi",
  印度尼西亚语: "id",
  马来语: "ms",
  乌克兰语: "uk"
};

class DoubanMetadataClient implements MetadataClient {
  readonly source = DOUBAN_METADATA_SOURCE;
  private readonly fetchImpl: typeof fetch;
  private readonly context?: MetadataClientContext;

  constructor(fetchImpl?: typeof fetch, context?: MetadataClientContext) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.context = context;
  }

  async discoverAll(): Promise<MetadataDiscoverGroup[]> {
    const groups = await Promise.all(
      DOUBAN_DISCOVER_COLLECTIONS.map(async (group) => {
        const items = await this.fetchCollection(group.collection, group.mediaType, 10);
        return {
          key: group.key,
          title: group.title,
          items
        };
      })
    );
    return groups;
  }

  async discover(
    mediaType: MediaType,
    params: Record<string, string> = {}
  ): Promise<MetadataMediaSummary[]> {
    const requested = params.collection?.trim();
    const collection = requested || (mediaType === "movie" ? "movie_hot_gaia" : "tv_hot");
    if (!/^[a-z0-9_]+$/.test(collection)) {
      throw new AppError("VALIDATION_ERROR", "豆瓣榜单名称不合法。");
    }
    return this.fetchCollection(collection, mediaType, 20);
  }

  async search(query: string, page = 1): Promise<MetadataMediaSummary[]> {
    const cleaned = query.trim();
    if (!cleaned) {
      return [];
    }
    const start = (Math.max(1, page) - 1) * 20;
    const payload = await this.get<DoubanSearchResponse>(
      "/rexxar/api/v2/search/subjects",
      {
        q: cleaned,
        start: String(start),
        count: "20"
      }
    );
    const result: MetadataMediaSummary[] = [];
    for (const item of payload.subjects?.items ?? []) {
      const subject = item.target;
      if (!subject) {
        continue;
      }
      const mediaType =
        doubanUriMediaType(subject.uri) ??
        parseMediaType(item.target_type) ??
        parseMediaType(subject.type);
      if (!mediaType || !subject.id) {
        continue;
      }
      result.push(normalizeSummary(subject, mediaType));
    }
    return result;
  }

  async detail(
    mediaType: MediaType,
    externalId: string
  ): Promise<MetadataMediaDetail> {
    const payload = await this.fetchSubject(mediaType, externalId);
    const resolvedMediaType =
      payload.is_tv === true || payload.type === "tv" ? "tv" : mediaType;
    return buildDoubanDetail(payload, resolvedMediaType);
  }

  async resolveSubscription(
    input: MetadataSubscriptionResolutionInput
  ): Promise<MetadataSubscriptionResolution> {
    return this.identityResolver().resolveSubscription({
      metadataSource: this.source,
      mediaType: input.mediaType,
      externalId: input.externalId,
      seasonNumbers: input.seasonNumbers
    });
  }

  async resolveCanonical(
    input: MetadataSubscriptionResolutionInput
  ): Promise<MetadataCanonicalResolution> {
    return this.identityResolver().resolveCanonical({
      metadataSource: this.source,
      mediaType: input.mediaType,
      externalId: input.externalId
    });
  }

  private identityResolver(): MediaIdentityResolver {
    return new MediaIdentityResolver(async (source) => {
      if (source === DOUBAN_METADATA_SOURCE) {
        return this;
      }
      return this.context?.resolveMetadataClient?.(source) ?? null;
    });
  }

  private async fetchSubject(
    mediaType: MediaType,
    externalId: string
  ): Promise<DoubanSubject> {
    const id = externalId.trim();
    if (!/^\d+$/.test(id)) {
      throw new AppError("VALIDATION_ERROR", "豆瓣条目 ID 无效。");
    }
    return this.get<DoubanSubject>(`/rexxar/api/v2/${mediaType}/${id}`);
  }

  async season(
    externalId: string,
    seasonNumber: number
  ): Promise<MetadataEpisode[]> {
    const resolution = await this.resolveSubscription({
      mediaType: "tv",
      externalId,
      seasonNumbers: [seasonNumber]
    });
    return resolution.seasons[0]?.episodes ?? [];
  }

  imageUrl(
    path: string | null,
    _size: MetadataImageSize = "medium"
  ): string | null {
    return doubanImageUrl(path);
  }

  private async fetchCollection(
    collection: string,
    mediaType: MediaType,
    count: number
  ): Promise<MetadataMediaSummary[]> {
    const payload = await this.get<DoubanCollectionResponse>(
      `/rexxar/api/v2/subject_collection/${collection}/items`,
      {
        start: "0",
        count: String(count)
      }
    );
    return (payload.subject_collection_items ?? [])
      .filter((item) => item.id && !isSubjectCollection(item))
      .map((item) => normalizeSummary(item, mediaType));
  }

  private async get<T>(
    path: string,
    params: Record<string, string> = {}
  ): Promise<T> {
    const url = new URL(`${DOUBAN_MOBILE_BASE_URL}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "accept-language": "zh-CN,zh;q=0.9",
          referer: "https://m.douban.com/",
          "user-agent": DOUBAN_USER_AGENT
        },
        signal: AbortSignal.timeout(DOUBAN_REQUEST_TIMEOUT_MS),
        next: { revalidate: 900 }
      } as RequestInit);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new AppError(
          "METADATA_UPSTREAM_ERROR",
          "豆瓣请求超时，请稍后重试。",
          { cause: error }
        );
      }
      throw new AppError("METADATA_UPSTREAM_ERROR", "无法连接豆瓣。", {
        cause: error
      });
    }
    if (!response.ok) {
      let upstreamMessage = "";
      try {
        const body = (await response.json()) as {
          localized_message?: string;
          msg?: string;
        };
        upstreamMessage =
          body.localized_message?.trim() || body.msg?.trim() || "";
      } catch {
        upstreamMessage = "";
      }
      throw new AppError(
        "METADATA_UPSTREAM_ERROR",
        `豆瓣返回 HTTP ${response.status}${upstreamMessage ? `：${upstreamMessage}` : "。"}`,
        { details: { status: response.status } }
      );
    }
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new AppError("METADATA_UPSTREAM_ERROR", "豆瓣返回结构无法解析。", {
        cause: error
      });
    }
  }
}

export const doubanMetadataProvider = {
  manifest: doubanMetadataManifest,
  createClient(
    _config: DoubanMetadataConfig,
    context?: MetadataClientContext
  ): MetadataClient {
    return new DoubanMetadataClient(context?.fetchImpl, context);
  }
} satisfies MetadataProvider<DoubanMetadataConfig>;

function buildDoubanDetail(
  payload: DoubanSubject,
  resolvedMediaType: MediaType
): MetadataMediaDetail {
  const summary = normalizeSummary(payload, resolvedMediaType);
  const genres = normalizeGenres(payload.genres ?? []);
  const releaseDate =
    normalizeDate(payload.release_date) ??
    normalizeDate(payload.pubdate?.[0] ?? null);
  const sourceSeasonNumber =
    resolvedMediaType === "tv"
      ? parseDoubanSeasonNumber(
          payload.title,
          payload.original_title,
          ...(payload.aka ?? [])
        )
      : null;
  const seasonNumber =
    resolvedMediaType === "tv" ? sourceSeasonNumber ?? 1 : 1;
  const episodeCount =
    resolvedMediaType === "tv" && Number.isInteger(payload.episodes_count)
      ? Math.max(0, payload.episodes_count ?? 0)
      : 0;
  const tmdbId = extractDoubanTmdbId(payload);

  return {
    ...summary,
    genres,
    status: resolvedMediaType === "tv" ? doubanTvStatus(payload) : "",
    releaseDate,
    runtime:
      resolvedMediaType === "movie"
        ? parseDoubanRuntime(payload.durations?.[0] ?? null)
        : null,
    numberOfSeasons: resolvedMediaType === "tv" ? 1 : 0,
    seasons:
      resolvedMediaType === "tv"
        ? [
            {
              seasonNumber,
              title: payload.title?.trim() || `第 ${seasonNumber} 季`,
              overview: "",
              airDate: releaseDate,
              episodeCount,
              posterPath: coverPath(payload)
            }
          ]
        : [],
    originalLanguage: normalizeLanguage(payload.languages?.[0] ?? null),
    countries: normalizeCountries(payload.countries ?? []),
    certifications: [],
    restricted: false,
    nextEpisodeToAir: null,
    lastEpisodeToAir: null,
    ratingCount: summary.popularity,
    ...(resolvedMediaType === "tv" ? { sourceSeasonNumber } : {}),
    ...(tmdbId ? { externalIds: { tmdb: tmdbId } } : {}),
    credits: {
      directors: normalizePeople(payload.directors, false),
      writers: normalizePeople(payload.writers, false),
      cast: normalizePeople(payload.actors, true)
    }
  };
}

function extractDoubanTmdbId(subject: DoubanSubject): string | null {
  for (const value of [subject.tmdb_id, subject.tmdbId]) {
    if (
      (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
      (typeof value === "string" && /^\d+$/.test(value.trim()))
    ) {
      return String(value).trim();
    }
  }
  const info = subject.info ?? "";
  const match = info.match(/\b(?:TMDB|tmdb)\s*[:：]?\s*(\d{1,12})\b/);
  return match?.[1] ?? null;
}

function normalizeSummary(
  subject: DoubanSubject,
  mediaType: MediaType
): MetadataMediaSummary {
  const year = Number(subject.year);
  const title = subject.title?.trim() || "未命名";
  return {
    source: DOUBAN_METADATA_SOURCE,
    externalId: String(subject.id),
    mediaType,
    title,
    originalTitle: pickOriginalTitle(subject, title),
    year: Number.isInteger(year) && year > 0 ? year : null,
    overview: subject.intro?.trim() || "",
    posterPath: coverPath(subject),
    backdropPath: null,
    genreIds: normalizeGenreIds(subject),
    popularity: subject.rating?.count ?? 0,
    voteAverage: subject.rating?.value ?? 0
  };
}

function pickOriginalTitle(subject: DoubanSubject, fallback: string): string {
  const explicit = subject.original_title?.trim();
  if (explicit) {
    return explicit;
  }
  const aliases = (subject.aka ?? [])
    .map((value) => value.trim())
    .filter(Boolean);
  return (
    aliases.find((value) => /[a-z]/i.test(value)) ??
    aliases[0] ??
    fallback
  );
}

function coverPath(subject: DoubanSubject): string | null {
  return (
    subject.cover_url?.trim() ||
    subject.cover?.url?.trim() ||
    subject.pic?.large?.trim() ||
    subject.pic?.normal?.trim() ||
    null
  );
}

export function doubanImageUrl(path: string | null): string | null {
  const value = path?.trim();
  if (!value) {
    return null;
  }
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  if (value.startsWith("//")) {
    return `https:${value}`;
  }
  return `https://img9.doubanio.com${value.startsWith("/") ? "" : "/"}${value}`;
}

function normalizeGenres(names: readonly string[]): Array<{ id: number; name: string }> {
  const genres: Array<{ id: number; name: string }> = [];
  const seen = new Set<number>();
  for (const name of names) {
    const id = GENRE_IDS[name.trim()];
    if (id && !seen.has(id)) {
      seen.add(id);
      genres.push({ id, name: name.trim() });
    }
  }
  return genres;
}

function normalizeGenreIds(subject: DoubanSubject): number[] {
  const names = new Set(subject.genres ?? []);
  const subtitle = subject.card_subtitle ?? subject.info ?? "";
  for (const segment of subtitle.split("/")) {
    for (const token of segment.trim().split(/\s+/)) {
      if (GENRE_IDS[token]) {
        names.add(token);
      }
    }
  }
  return [
    ...new Set(
      [...names]
        .map((name) => GENRE_IDS[name.trim()])
        .filter((id): id is number => typeof id === "number")
    )
  ];
}

function normalizeCountries(values: readonly string[]): string[] {
  return [
    ...new Set(
      values
        .map((value) => COUNTRY_CODES[value.trim()])
        .filter((value): value is string => Boolean(value))
    )
  ];
}

function normalizePeople(
  values: readonly DoubanPerson[] | undefined,
  includeCharacter: boolean
): MetadataCreditPerson[] {
  const people: MetadataCreditPerson[] = [];
  const seen = new Set<string>();
  for (const value of values ?? []) {
    const name = value.name?.trim();
    if (!name) {
      continue;
    }
    const id = value.id === undefined ? null : String(value.id);
    const key = id ?? name;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    people.push({
      id,
      name,
      role: includeCharacter ? value.character?.trim() || null : null,
      avatarPath: value.avatar?.url?.trim() || value.avatar_url?.trim() || null
    });
  }
  return people;
}

function normalizeLanguage(value: string | null): string | null {
  const name = value?.trim();
  return name ? LANGUAGE_CODES[name] ?? null : null;
}

function normalizeDate(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const match = value.match(/\d{4}-\d{2}-\d{2}/);
  return match?.[0] ?? null;
}

function parseDoubanRuntime(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const match = value.match(/(\d+)\s*分钟/);
  if (!match?.[1]) {
    return null;
  }
  const runtime = Number(match[1]);
  return Number.isInteger(runtime) && runtime > 0 ? runtime : null;
}

function doubanTvStatus(subject: DoubanSubject): string {
  const episodes = subject.episodes_count ?? 0;
  const last = subject.last_episode_number ?? 0;
  return episodes > 0 && last >= episodes ? "已完结" : "连载中";
}

function doubanUriMediaType(uri: string | undefined): MediaType | null {
  if (!uri) {
    return null;
  }
  if (uri.includes("/movie/")) {
    return "movie";
  }
  if (uri.includes("/tv/")) {
    return "tv";
  }
  return null;
}

function parseMediaType(value: string | undefined): MediaType | null {
  return value === "movie" || value === "tv" ? value : null;
}

function isSubjectCollection(subject: DoubanSubject): boolean {
  return String(subject.uri ?? "").includes("/subject_collection/");
}
