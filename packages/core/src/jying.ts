import { AppError } from "./errors";
import { hashValue, normalizeShareUrl } from "./crypto";
import { candidateTitleMatches } from "./files";
import { dedupeCandidates, parseEpisodeRange, parseSize } from "./pansou";
import { detectShareCloudClient } from "./cloud-clients";
import type {
  MediaType,
  NormalizedSearchCandidate,
  CloudClientId
} from "./types";

export const DEFAULT_JYING_BASE_URL = "https://www.jying.top";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_MOVIES = 3;
const DEFAULT_MOVIE_PAGE_SIZE = 20;
const DEFAULT_RESOURCE_PAGE_SIZE = 50;

interface JyingMovie {
  id?: number;
  title?: string;
  movie_type?: string;
  tmdb_media_type?: string;
  release_year?: number | null;
  year?: number | null;
  resource_count?: number | null;
  netdisk_count?: number | null;
}

interface JyingResource {
  id?: number;
  resource_type?: string;
  share_link?: string;
  extraction_code?: string;
  link_exposed?: boolean;
  link_hidden_reason?: string;
  file_size?: string;
  resolution?: string;
  match_score?: number | null;
  added_at?: string | null;
}

interface JyingMoviesResponse {
  status?: string;
  code?: string;
  message?: string;
  results?: JyingMovie[];
}

interface JyingResourcesResponse {
  status?: string;
  code?: string;
  message?: string;
  resources?: JyingResource[];
}

export interface JyingSearchOptions {
  mediaType?: MediaType;
  titles?: string[];
  year?: number | null;
  cloudClientIds?: CloudClientId[];
  maxMovies?: number;
  signal?: AbortSignal;
}

export interface JyingConnectionTestResult {
  results: number;
}

interface CacheEntry {
  expiresAt: number;
  candidates: NormalizedSearchCandidate[];
}

export class JyingClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly limiter = new AsyncSemaphore(1);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: {
    apiKey: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    cacheTtlMs?: number;
  }) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_JYING_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey.trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  async search(
    query: string,
    options: JyingSearchOptions = {}
  ): Promise<NormalizedSearchCandidate[]> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      throw new AppError("VALIDATION_ERROR", "搜索词不能为空。");
    }
    if (!this.apiKey) {
      throw new AppError("SEARCH_UPSTREAM_ERROR", "尚未配置聚影 API Key。");
    }
    if (options.cloudClientIds?.length === 0) {
      return [];
    }

    const titles = (options.titles ?? [])
      .map((title) => title.trim())
      .filter(Boolean);
    const cacheKey = JSON.stringify({
      query: normalizedQuery,
      mediaType: options.mediaType ?? null,
      titles,
      year: options.mediaType === "movie" ? options.year ?? null : null
    });
    let candidates = this.cached(cacheKey);
    if (!candidates) {
      candidates = await this.limiter.run(
        () => this.fetchCandidates(normalizedQuery, options, titles),
        options.signal
      );
      this.remember(cacheKey, candidates);
    }
    const allowed = options.cloudClientIds
      ? new Set(options.cloudClientIds)
      : null;
    return allowed
      ? candidates.filter((candidate) => allowed.has(candidate.cloudClientId))
      : candidates;
  }

  async testConnection(signal?: AbortSignal): Promise<JyingConnectionTestResult> {
    if (!this.apiKey) {
      throw new AppError("VALIDATION_ERROR", "请填写聚影 API Key。");
    }
    const payload = await this.request<JyingMoviesResponse>(
      "/api/read/v1/movies/",
      new URLSearchParams({ q: "测试", page_size: "1" }),
      signal
    );
    return {
      results: Array.isArray(payload.results) ? payload.results.length : 0
    };
  }

  private cached(key: string): NormalizedSearchCandidate[] | null {
    const entry = this.cache.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.candidates;
  }

  private remember(key: string, candidates: NormalizedSearchCandidate[]): void {
    if (this.cacheTtlMs <= 0) {
      return;
    }
    if (this.cache.size >= 50) {
      const oldest = this.cache.keys().next().value;
      if (oldest) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, {
      expiresAt: Date.now() + this.cacheTtlMs,
      candidates
    });
  }

  private async fetchCandidates(
    query: string,
    options: JyingSearchOptions,
    titles: string[]
  ): Promise<NormalizedSearchCandidate[]> {
    const moviesPayload = await this.request<JyingMoviesResponse>(
      "/api/read/v1/movies/",
      new URLSearchParams({
        q: query,
        page_size: String(DEFAULT_MOVIE_PAGE_SIZE)
      }),
      options.signal
    );
    const movieType = options.mediaType;
    const matchingTitles = titles.length > 0 ? titles : [query];
    const movies = selectMovies(
      Array.isArray(moviesPayload.results) ? moviesPayload.results : [],
      {
        movieType,
        titles: matchingTitles,
        year: options.year,
        maxMovies: options.maxMovies ?? DEFAULT_MAX_MOVIES
      }
    );
    const candidates: NormalizedSearchCandidate[] = [];
    for (const movie of movies) {
      options.signal?.throwIfAborted();
      if (!Number.isInteger(movie.id) || !movie.id || !movie.title) {
        continue;
      }
      const resourcesPayload = await this.request<JyingResourcesResponse>(
        `/api/read/v1/movie/${movie.id}/resources/`,
        new URLSearchParams({ page_size: String(DEFAULT_RESOURCE_PAGE_SIZE) }),
        options.signal
      );
      const resources = Array.isArray(resourcesPayload.resources)
        ? resourcesPayload.resources
        : [];
      for (const resource of resources) {
        const candidate = normalizeJyingResource(movie, resource);
        if (candidate) {
          candidates.push(candidate);
        }
      }
    }
    return dedupeCandidates(candidates);
  }

  private async request<T extends { status?: string; code?: string; message?: string }>(
    path: string,
    searchParams: URLSearchParams,
    signal?: AbortSignal
  ): Promise<T> {
    const url = `${this.baseUrl}${path}?${searchParams.toString()}`;
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DEFAULT_TIMEOUT_MS);
    const requestSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "X-API-Key": this.apiKey
        },
        redirect: "error",
        signal: requestSignal
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new AppError("TASK_CANCELLED", "任务已停止。", {
          retryable: false,
          cause: error
        });
      }
      if (timedOut) {
        throw new AppError("SEARCH_TIMEOUT", "聚影搜索超时。", { cause: error });
      }
      throw new AppError("SEARCH_UPSTREAM_ERROR", "无法连接聚影。", {
        cause: error
      });
    } finally {
      clearTimeout(timeout);
    }

    let payload: T;
    try {
      payload = (await response.json()) as T;
    } catch (error) {
      throw new AppError("SEARCH_INVALID_RESPONSE", "聚影返回结构无法解析。", {
        cause: error
      });
    }
    if (!response.ok || payload.status === "error") {
      throw new AppError(
        "SEARCH_UPSTREAM_ERROR",
        jyingErrorMessage(response.status, payload),
        {
          details: {
            source: "jying",
            status: response.status,
            code: payload.code ?? null
          },
          ...(response.status === 429
            ? { retryAfterSeconds: retryAfterSeconds(response) }
            : {})
        }
      );
    }
    return payload;
  }
}

export function normalizeJyingResource(
  movie: Pick<JyingMovie, "id" | "title">,
  resource: JyingResource
): NormalizedSearchCandidate | null {
  const rawShareLink = resource.share_link?.trim();
  if (!rawShareLink || resource.link_exposed === false) {
    return null;
  }
  const cloudClientId = detectShareCloudClient(rawShareLink);
  if (!cloudClientId) {
    return null;
  }
  let shareUrl: string;
  let urlPassword: string | null = null;
  try {
    const parsed = new URL(rawShareLink);
    urlPassword =
      parsed.searchParams.get("pwd") ??
      parsed.searchParams.get("password") ??
      parsed.searchParams.get("code");
    shareUrl = normalizeShareUrl(rawShareLink);
  } catch {
    return null;
  }
  const title = [
    movie.title?.trim(),
    resource.resolution?.trim().toUpperCase(),
    resource.file_size?.trim()
  ]
    .filter(Boolean)
    .join(" ");
  if (!title) {
    return null;
  }
  return {
    cloudClientId,
    shareUrl,
    shareUrlHash: hashValue(shareUrl),
    title,
    password:
      resource.extraction_code?.trim() ||
      urlPassword?.trim() ||
      null,
    sizeBytes: parseSize(resource.file_size ?? ""),
    episodeRange: parseEpisodeRange(title),
    publishedAt: resource.added_at ?? null,
    source: "jying",
    raw: {
      source: "jying",
      movieId: movie.id ?? null,
      resourceId: resource.id ?? null,
      resourceType: resource.resource_type ?? null,
      resolution: resource.resolution ?? null,
      matchScore: resource.match_score ?? null
    }
  };
}

function selectMovies(
  movies: JyingMovie[],
  options: {
    movieType?: MediaType;
    titles: string[];
    year?: number | null;
    maxMovies: number;
  }
): JyingMovie[] {
  return movies
    .filter((movie) => {
      if (!movie.id || !movie.title) {
        return false;
      }
      if (!jyingMovieTypeMatches(movie, options.movieType)) {
        return false;
      }
      return candidateTitleMatches(movie.title, options.titles);
    })
    .sort((left, right) => movieScore(right, options) - movieScore(left, options))
    .slice(0, Math.max(1, options.maxMovies));
}

function movieScore(
  movie: JyingMovie,
  options: { titles: string[]; year?: number | null }
): number {
  const title = movie.title?.trim().toLowerCase() ?? "";
  let score = 0;
  if (options.titles.some((expected) => title === expected.trim().toLowerCase())) {
    score += 100;
  }
  if (
    options.year &&
    (movie.release_year === options.year || movie.year === options.year)
  ) {
    score += 20;
  }
  score += Math.min(20, Math.max(0, movie.resource_count ?? 0));
  return score;
}

function jyingMovieTypeMatches(
  movie: Pick<JyingMovie, "movie_type" | "tmdb_media_type">,
  mediaType: MediaType | undefined
): boolean {
  if (!mediaType) {
    return true;
  }
  if (movie.tmdb_media_type === "movie" || movie.tmdb_media_type === "tv") {
    return movie.tmdb_media_type === mediaType;
  }
  if (mediaType === "tv") {
    return movie.movie_type === "tv" || movie.movie_type === "anime";
  }
  return movie.movie_type === "movie" || movie.movie_type === "doc";
}

function jyingErrorMessage(
  status: number,
  payload: { message?: string; code?: string }
): string {
  if (status === 401 || payload.code === "invalid_api_key") {
    return "聚影 API Key 无效或已撤销，请在设置中更新。";
  }
  if (status === 403) {
    return payload.message
      ? `聚影拒绝访问：${payload.message}`
      : "聚影 API Key 被停用或没有访问权限。";
  }
  if (status === 429) {
    return "聚影请求过于频繁，请稍后重试。";
  }
  return payload.message
    ? `聚影返回错误：${payload.message}`
    : `聚影返回 HTTP ${status}。`;
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (reason?: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.max) {
      await new Promise<void>((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          signal,
          onAbort: undefined as (() => void) | undefined
        };
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          reject(signal?.reason);
        };
        signal?.addEventListener("abort", waiter.onAbort, { once: true });
        this.waiters.push(waiter);
        if (signal?.aborted) {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          signal.removeEventListener("abort", waiter.onAbort);
          reject(signal.reason);
        }
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) {
        if (next.signal && next.onAbort) {
          next.signal.removeEventListener("abort", next.onAbort);
        }
        next.resolve();
      }
    }
  }
}
