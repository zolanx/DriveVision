import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type {
  JsonRpcRequest,
  WorkerContext
} from "@drivevision/plugin-sdk";
import { createDoubanWorkerMethods } from "../../../plugins/builtin/douban/src/index";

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

function createHarness(
  onHttp: (
    request: HostHttpRequest,
    index: number
  ) => HostHttpResponse | Promise<HostHttpResponse>
) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const httpRequests: HostHttpRequest[] = [];
  const context: WorkerContext = {
    host: {
      async call<T = unknown>(method: string, params?: unknown): Promise<T> {
        calls.push({ method, params });
        if (method === "capabilities.replaceAll") {
          return { replaced: true } as T;
        }
        if (method === "http.request") {
          const request = params as HostHttpRequest;
          httpRequests.push(request);
          return (await onHttp(
            request,
            httpRequests.length - 1
          )) as T;
        }
        throw new Error(`豆瓣 worker 不应调用宿主能力：${method}`);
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
  methods: ReturnType<typeof createDoubanWorkerMethods>,
  context: WorkerContext
) {
  await methods["plugin.initialize"](
    {
      manifest: { id: "douban" },
      config: {}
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

describe("Douban built-in worker", () => {
  it("stays source-local and does not call other metadata adapters", async () => {
    const source = await readFile(
      new URL(
        "../../../plugins/builtin/douban/src/index.ts",
        import.meta.url
      ),
      "utf8"
    );
    expect(source).not.toContain("@drivevision/core");
    expect(source).not.toContain("api.themoviedb.org");
    expect(source).not.toMatch(/host\.call\(\s*["']metadata\./);
    expect(source).not.toMatch(/host\.call\(\s*["']service\.invoke/);
  });

  it("registers capabilities and serves discovery, search, and details through the host proxy", async () => {
    const methods = createDoubanWorkerMethods();
    const harness = createHarness(({ url }) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/rexxar/api/v2/search/subjects") {
        return jsonResponse({
          subjects: {
            items: [
              {
                target_type: "tv",
                target: {
                  id: "26584183",
                  title: "权力的游戏 第八季",
                  original_title: "Game of Thrones Season 8",
                  year: "2019",
                  uri: "douban://douban.com/tv/26584183",
                  cover_url: "https://img.example.com/poster.jpg",
                  rating: { value: 6, count: 312233 }
                }
              },
              {
                target_type: "subject_collection",
                target: {
                  id: "ECGEHCH2Q",
                  title: "权力的游戏",
                  uri: "douban://douban.com/subject_collection/ECGEHCH2Q"
                }
              }
            ]
          }
        });
      }
      if (parsed.pathname === "/rexxar/api/v2/tv/26584183") {
        return jsonResponse({
          id: 26584183,
          tmdb_id: "1399",
          title: "权力的游戏 第八季",
          original_title: "Game of Thrones Season 8",
          year: "2019",
          type: "tv",
          is_tv: true,
          countries: ["美国"],
          languages: ["英语"],
          genres: ["剧情", "奇幻", "冒险"],
          cover_url: "https://img.example.com/poster.jpg",
          intro: "临冬城大战一触即发。",
          rating: { count: 312233, value: 6 },
          pubdate: ["2019-04-14(美国)"],
          episodes_count: 6,
          last_episode_number: 6,
          directors: [{ id: "1", name: "导演" }],
          actors: [
            {
              id: "2",
              name: "演员",
              character: "角色",
              avatar_url: "https://img.example.com/actor.jpg"
            }
          ]
        });
      }
      if (parsed.pathname.includes("/subject_collection/")) {
        const anime = parsed.pathname.includes("tv_animation");
        return jsonResponse({
          subject_collection_items: [
            {
              id: anime ? "2002" : "2001",
              title: anime ? "动漫" : "热门",
              year: "2025"
            },
            {
              id: "collection",
              title: "合集",
              uri: "douban://douban.com/subject_collection/x"
            }
          ]
        });
      }
      return jsonResponse({}, 404);
    });

    await initialize(methods, harness.context);

    expect(
      harness.calls.find((call) => call.method === "capabilities.replaceAll")
        ?.params
    ).toMatchObject({
      capabilities: [
        {
          id: "douban",
          type: "metadata-provider",
          capabilities: {
            discover: true,
            discoverAll: true,
            search: true,
            detail: true,
            season: true,
            healthCheck: true
          }
        }
      ]
    });

    const results = await methods["metadataProvider.search"](
      { query: "权力的游戏", page: 2 },
      request,
      harness.context
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      source: "douban",
      externalId: "26584183",
      mediaType: "tv",
      title: "权力的游戏 第八季",
      year: 2019,
      popularity: 312233,
      voteAverage: 6
    });
    const searchRequest = new URL(harness.httpRequests[0]?.url ?? "");
    expect(searchRequest.origin).toBe("https://m.douban.com");
    expect(searchRequest.searchParams.get("q")).toBe("权力的游戏");
    expect(searchRequest.searchParams.get("start")).toBe("20");
    expect(searchRequest.searchParams.get("count")).toBe("20");
    expect(harness.httpRequests[0]?.headers).toMatchObject({
      accept: "application/json",
      "accept-language": "zh-CN,zh;q=0.9",
      referer: "https://m.douban.com/"
    });

    const detail = await methods["metadataProvider.detail"](
      { mediaType: "tv", externalId: "26584183" },
      request,
      harness.context
    );
    expect(detail).toMatchObject({
      source: "douban",
      externalId: "26584183",
      mediaType: "tv",
      title: "权力的游戏 第八季",
      status: "已完结",
      originalLanguage: "en",
      countries: ["US"],
      sourceSeasonNumber: 8,
      externalIds: { tmdb: "1399" },
      ratingCount: 312233
    });
    expect(detail.seasons).toEqual([
      {
        seasonNumber: 8,
        title: "权力的游戏 第八季",
        overview: "",
        airDate: "2019-04-14",
        episodeCount: 6,
        posterPath: "https://img.example.com/poster.jpg"
      }
    ]);
    expect(detail.credits).toMatchObject({
      directors: [{ name: "导演", role: null }],
      cast: [{ name: "演员", role: "角色" }]
    });

    const discovered = await methods["metadataProvider.discover"](
      { mediaType: "tv", params: { collection: "tv_animation" } },
      request,
      harness.context
    );
    expect(discovered).toEqual([
      expect.objectContaining({
        externalId: "2002",
        mediaType: "tv",
        title: "动漫"
      })
    ]);

    await expect(
      methods["metadataProvider.discover"](
        { mediaType: "movie", params: { collection: "../invalid" } },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "VALIDATION_ERROR" }
    });

    const groups = await methods["metadataProvider.discoverAll"](
      {},
      request,
      harness.context
    );
    expect(groups.map((group) => group.key)).toEqual([
      "movie",
      "tv",
      "anime"
    ]);
    expect(groups[2]?.items[0]?.externalId).toBe("2002");

    await expect(
      methods["metadataProvider.healthCheck"](
        {},
        request,
        harness.context
      )
    ).resolves.toBeNull();
    expect(
      harness.calls.every(
        (call) =>
          call.method === "capabilities.replaceAll" ||
          call.method === "http.request"
      )
    ).toBe(true);
  });

  it("derives source-local episodes from the Douban season count", async () => {
    const methods = createDoubanWorkerMethods();
    const harness = createHarness(() =>
      jsonResponse({
        id: "9001",
        title: "年度剧集 第二季",
        original_title: "Annual Series Season 2",
        type: "tv",
        is_tv: true,
        episodes_count: 2,
        last_episode_number: 2
      })
    );
    await initialize(methods, harness.context);

    const episodes = await methods["metadataProvider.season"](
      { externalId: "9001", seasonNumber: 2 },
      request,
      harness.context
    );
    expect(episodes).toEqual([
      {
        seasonNumber: 2,
        episodeNumber: 1,
        title: "第 1 集",
        overview: "",
        airDate: null,
        runtime: null,
        stillPath: null
      },
      {
        seasonNumber: 2,
        episodeNumber: 2,
        title: "第 2 集",
        overview: "",
        airDate: null,
        runtime: null,
        stillPath: null
      }
    ]);
    await expect(
      methods["metadataProvider.season"](
        { externalId: "9001", seasonNumber: 1 },
        request,
        harness.context
      )
    ).resolves.toEqual([]);
    expect(harness.calls.map((call) => call.method)).not.toContain(
      "metadata.detail"
    );
  });

  it("maps timeout, HTTP, and invalid JSON failures to metadata errors", async () => {
    const methods = createDoubanWorkerMethods();
    let mode: "timeout" | "http" | "json" | "unauthorized" = "timeout";
    const harness = createHarness(() => {
      if (mode === "timeout") {
        throw hostError("PLUGIN_HTTP_TIMEOUT", "插件网络请求超时。");
      }
      if (mode === "http") {
        return jsonResponse(
          {
            localized_message: "服务维护中"
          },
          503
        );
      }
      if (mode === "json") {
        return { status: 200, body: "{invalid" };
      }
      throw hostError("PLUGIN_UNAUTHORIZED", "插件没有网络权限。");
    });
    await initialize(methods, harness.context);

    await expect(
      methods["metadataProvider.search"](
        { query: "测试" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      message: "豆瓣请求超时，请稍后重试。",
      data: { code: "METADATA_UPSTREAM_ERROR" }
    });

    mode = "http";
    await expect(
      methods["metadataProvider.search"](
        { query: "测试" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      message: "豆瓣返回 HTTP 503：服务维护中",
      data: { code: "METADATA_UPSTREAM_ERROR", status: 503 }
    });

    mode = "json";
    await expect(
      methods["metadataProvider.search"](
        { query: "测试" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      message: "豆瓣返回结构无法解析。",
      data: { code: "METADATA_UPSTREAM_ERROR" }
    });

    mode = "unauthorized";
    await expect(
      methods["metadataProvider.search"](
        { query: "测试" },
        request,
        harness.context
      )
    ).rejects.toMatchObject({
      data: { code: "PLUGIN_UNAUTHORIZED" }
    });
  });
});
