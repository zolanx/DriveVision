import { describe, expect, it } from "vitest";
import type {
  JsonRpcRequest,
  WorkerContext
} from "@drivevision/plugin-sdk";
import { createTmdbWorkerMethods } from "../../../plugins/builtin/tmdb/src/index";

interface HostHttpResponse {
  status: number;
  body: string;
}

interface HostHttpRequest {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

interface HarnessOptions {
  secret?: string | null;
  onHttp?: (
    request: HostHttpRequest,
    index: number
  ) => HostHttpResponse | Promise<HostHttpResponse>;
}

function createHarness(options: HarnessOptions = {}) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const httpRequests: HostHttpRequest[] = [];
  const context: WorkerContext = {
    host: {
      async call<T = unknown>(method: string, params?: unknown): Promise<T> {
        calls.push({ method, params });
        if (method === "capabilities.replaceAll") {
          return { replaced: true } as T;
        }
        if (method === "secrets.get") {
          return { value: options.secret ?? null } as T;
        }
        if (method === "http.request") {
          const request = params as HostHttpRequest;
          httpRequests.push(request);
          if (!options.onHttp) {
            throw new Error("测试没有提供 HTTP 响应。");
          }
          return (await options.onHttp(
            request,
            httpRequests.length - 1
          )) as T;
        }
        throw new Error(`未预期的宿主调用：${method}`);
      }
    }
  };
  return { context, calls, httpRequests };
}

const request: JsonRpcRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "test"
};

async function initialize(
  methods: ReturnType<typeof createTmdbWorkerMethods>,
  context: WorkerContext,
  config: Record<string, unknown> = {}
) {
  await methods["plugin.initialize"](
    {
      manifest: { id: "tmdb" },
      config: {
        apiServer: "https://api.themoviedb.org",
        imageBaseUrl: "https://images.example.com/",
        language: "zh-CN",
        cacheTtlHours: 24,
        ...config
      }
    },
    request,
    context
  );
}

function jsonResponse(value: unknown, status = 200): HostHttpResponse {
  return {
    status,
    body: JSON.stringify(value)
  };
}

function hostError(code: string, message = "宿主调用失败。"): Error {
  return Object.assign(new Error(message), {
    data: {
      code,
      source: "host"
    }
  });
}

describe("TMDB built-in worker", () => {
  it("registers metadata capabilities and rejects requests without an API key", async () => {
    const methods = createTmdbWorkerMethods();
    const harness = createHarness({ secret: null });

    await initialize(methods, harness.context);

    const capabilitiesCall = harness.calls.find(
      (call) => call.method === "capabilities.replaceAll"
    );
    expect(capabilitiesCall?.params).toMatchObject({
      capabilities: [
        {
          id: "tmdb",
          type: "metadata-provider",
          capabilities: {
            discover: true,
            discoverAll: true,
            search: true,
            detail: true,
            season: true,
            healthCheck: true
          },
          imageUrlTemplate:
            "https://images.example.com/t/p/{size}{path}",
          cacheTtlHours: 24
        }
      ]
    });

    await expect(
      methods["metadataProvider.search"](
        { query: "The Bear" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "TMDB_NOT_CONFIGURED" }
    });
    expect(harness.httpRequests).toHaveLength(0);
  });

  it("uses the host HTTP proxy for search, discovery, and health checks", async () => {
    const methods = createTmdbWorkerMethods();
    const harness = createHarness({
      secret: "tmdb-key",
      onHttp({ url }) {
        const parsed = new URL(url);
        if (parsed.pathname === "/3/search/multi") {
          return jsonResponse({
            results: [
              {
                id: 11,
                media_type: "tv",
                name: "The Bear",
                original_name: "The Bear",
                first_air_date: "2022-06-23",
                overview: "厨房故事",
                poster_path: "/bear.jpg",
                backdrop_path: "/bear-wide.jpg",
                genre_ids: [18, 35],
                popularity: 99,
                vote_average: 8.7
              },
              {
                id: 12,
                media_type: "person",
                name: "Not a media item"
              }
            ]
          });
        }
        if (parsed.pathname === "/3/discover/movie") {
          return jsonResponse({
            results: Array.from({ length: 12 }, (_, index) => ({
              id: 100 + index,
              title: `Movie ${index}`,
              release_date: "2025-01-01"
            }))
          });
        }
        if (parsed.pathname === "/3/discover/tv") {
          const anime = parsed.searchParams.get("with_genres") === "16";
          return jsonResponse({
            results: [
              {
                id: anime ? 202 : 201,
                name: anime ? "Anime" : "Series",
                first_air_date: "2025-02-01"
              }
            ]
          });
        }
        if (parsed.pathname === "/3/configuration") {
          return jsonResponse({ images: { base_url: "https://image.tmdb.org" } });
        }
        return jsonResponse({}, 404);
      }
    });

    await initialize(methods, harness.context, { language: "zh-CN" });

    await expect(
      methods["metadataProvider.search"](
        { query: "The Bear S03", page: 2 },
        request,
        harness.context
      )
    ).resolves.toEqual([
      {
        source: "tmdb",
        externalId: "11",
        mediaType: "tv",
        title: "The Bear",
        originalTitle: "The Bear",
        year: 2022,
        overview: "厨房故事",
        posterPath: "/bear.jpg",
        backdropPath: "/bear-wide.jpg",
        genreIds: [18, 35],
        popularity: 99,
        voteAverage: 8.7
      }
    ]);

    const searchRequest = new URL(harness.httpRequests[0]?.url ?? "");
    expect(searchRequest.origin).toBe("https://api.themoviedb.org");
    expect(searchRequest.pathname).toBe("/3/search/multi");
    expect(searchRequest.searchParams.get("query")).toBe("The Bear");
    expect(searchRequest.searchParams.get("page")).toBe("2");
    expect(searchRequest.searchParams.get("include_adult")).toBe("false");
    expect(searchRequest.searchParams.get("language")).toBe("zh-CN");
    expect(searchRequest.searchParams.get("api_key")).toBe("tmdb-key");
    expect(harness.httpRequests[0]?.headers).toEqual({
      accept: "application/json"
    });

    const discovered = await methods["metadataProvider.discover"](
      {
        mediaType: "tv",
        params: { with_genres: "16", "vote_count.gte": "10" }
      },
      request,
      harness.context
    );
    expect(discovered[0]).toMatchObject({
      externalId: "202",
      title: "Anime",
      year: 2025
    });
    const discoverRequest = new URL(harness.httpRequests[1]?.url ?? "");
    expect(discoverRequest.pathname).toBe("/3/discover/tv");
    expect(discoverRequest.searchParams.get("with_genres")).toBe("16");
    expect(discoverRequest.searchParams.get("vote_count.gte")).toBe("10");

    const groups = await methods["metadataProvider.discoverAll"](
      {},
      request,
      harness.context
    );
    expect(groups.map((group) => group.key)).toEqual(["movie", "tv", "anime"]);
    expect(groups[0]?.items).toHaveLength(10);
    expect(groups[1]?.items[0]?.externalId).toBe("201");
    expect(groups[2]?.items[0]?.externalId).toBe("202");

    await expect(
      methods["metadataProvider.healthCheck"](
        {},
        request,
        harness.context
      )
    ).resolves.toBeNull();
  });

  it("normalizes TMDB details and season episodes", async () => {
    const methods = createTmdbWorkerMethods();
    const harness = createHarness({
      secret: "tmdb-key",
      onHttp({ url }) {
        const parsed = new URL(url);
        if (parsed.pathname === "/3/movie/42") {
          return jsonResponse({
            id: 42,
            title: "Test Movie",
            original_title: "Original Movie",
            original_language: "EN",
            release_date: "2025-03-01",
            overview: "详情",
            status: "Released",
            runtime: 121,
            vote_count: 77,
            production_countries: [{ iso_3166_1: "us" }],
            genres: [{ id: 28, name: "动作" }],
            release_dates: {
              results: [
                {
                  iso_3166_1: "US",
                  release_dates: [
                    {
                      certification: "R",
                      iso_639_1: "en",
                      type: 3
                    }
                  ]
                }
              ]
            },
            credits: {
              crew: [
                {
                  id: 1,
                  name: "Director",
                  job: "Director",
                  profile_path: "/director.jpg"
                }
              ],
              cast: [
                {
                  id: 2,
                  name: "Actor",
                  character: "Hero",
                  profile_path: "/actor.jpg"
                }
              ]
            }
          });
        }
        if (parsed.pathname === "/3/tv/42/season/2") {
          return jsonResponse({
            episodes: [
              {
                season_number: 2,
                episode_number: 3,
                name: "第三集",
                overview: "分集简介",
                air_date: "2025-04-01",
                runtime: 45,
                still_path: "/still.jpg"
              }
            ]
          });
        }
        return jsonResponse({}, 404);
      }
    });

    await initialize(methods, harness.context);

    const detail = await methods["metadataProvider.detail"](
      { mediaType: "movie", externalId: "42" },
      request,
      harness.context
    );
    expect(detail).toMatchObject({
      source: "tmdb",
      externalId: "42",
      mediaType: "movie",
      title: "Test Movie",
      originalTitle: "Original Movie",
      year: 2025,
      originalLanguage: "en",
      countries: ["US"],
      restricted: true,
      ratingCount: 77,
      runtime: 121,
      status: "Released"
    });
    expect(detail.certifications).toEqual([
      {
        country: "US",
        rating: "R",
        language: "en",
        releaseType: 3,
        source: "movie_release"
      }
    ]);
    expect(detail.credits).toMatchObject({
      directors: [{ name: "Director", role: "导演" }],
      cast: [{ name: "Actor", role: "Hero" }]
    });
    const detailRequest = new URL(harness.httpRequests[0]?.url ?? "");
    expect(detailRequest.searchParams.get("append_to_response")).toBe(
      "release_dates,credits"
    );

    const episodes = await methods["metadataProvider.season"](
      { externalId: "42", seasonNumber: 2 },
      request,
      harness.context
    );
    expect(episodes).toEqual([
      {
        seasonNumber: 2,
        episodeNumber: 3,
        title: "第三集",
        overview: "分集简介",
        airDate: "2025-04-01",
        runtime: 45,
        stillPath: "/still.jpg"
      }
    ]);
  });

  it("maps upstream failures and retries the alternate TMDB host", async () => {
    const methods = createTmdbWorkerMethods();
    let mode: "timeout" | "http" | "json" | "unauthorized" = "timeout";
    const harness = createHarness({
      secret: "tmdb-key",
      onHttp({ url }) {
        const parsed = new URL(url);
        if (mode === "timeout") {
          if (parsed.origin === "https://api.themoviedb.org") {
            throw hostError("PLUGIN_HTTP_TIMEOUT", "插件网络请求超时。");
          }
          return jsonResponse({ results: [] });
        }
        if (mode === "http") {
          return jsonResponse({ status_message: "Invalid API key" }, 401);
        }
        if (mode === "json") {
          return { status: 200, body: "{invalid" };
        }
        throw hostError("PLUGIN_UNAUTHORIZED", "插件没有网络权限。");
      }
    });

    await initialize(methods, harness.context);

    await expect(
      methods["metadataProvider.search"](
        { query: "Fallback" },
        request,
        harness.context
      )
    ).resolves.toEqual([]);
    expect(
      harness.httpRequests.map((item) => new URL(item.url).origin)
    ).toEqual(["https://api.themoviedb.org", "https://api.tmdb.org"]);

    await initialize(methods, harness.context);
    mode = "timeout";
    harness.httpRequests.length = 0;
    const originalCall = harness.context.host.call;
    harness.context.host.call = async <T = unknown>(
      method: string,
      params?: unknown
    ): Promise<T> => {
      if (method === "http.request") {
        throw hostError("PLUGIN_HTTP_TIMEOUT", "插件网络请求超时。");
      }
      return originalCall<T>(method, params);
    };
    await expect(
      methods["metadataProvider.search"](
        { query: "Timeout" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "TMDB_TIMEOUT" }
    });

    await initialize(methods, harness.context);
    harness.httpRequests.length = 0;
    harness.context.host.call = originalCall;
    mode = "http";
    await expect(
      methods["metadataProvider.search"](
        { query: "HTTP error" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      message: "TMDB 返回 HTTP 401。",
      data: { code: "TMDB_UPSTREAM_ERROR", status: 401 }
    });
    expect(harness.httpRequests).toHaveLength(1);

    mode = "json";
    await expect(
      methods["metadataProvider.search"](
        { query: "Invalid JSON" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "TMDB_UPSTREAM_ERROR" }
    });

    mode = "unauthorized";
    await expect(
      methods["metadataProvider.search"](
        { query: "Unauthorized" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "PLUGIN_UNAUTHORIZED" }
    });
    expect(harness.httpRequests.at(-1)?.url).toContain(
      "https://api.themoviedb.org"
    );
  });
});
