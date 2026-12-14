import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JyingClient } from "../src/jying";
import {
  clearTestCloudClients,
  registerTestCloudClients
} from "./cloud-client-fixtures";

function jsonResponse(payload: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init
  });
}

describe("JyingClient", () => {
  beforeEach(registerTestCloudClients);
  afterEach(clearTestCloudClients);

  it("queries matching movies and normalizes supported resources", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          results: [
            {
              id: 12,
              title: "另一部剧",
              movie_type: "tv",
              resource_count: 99
            },
            {
              id: 11,
              title: "目标剧",
              movie_type: "tv",
              release_year: 2024,
              resource_count: 2
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          resources: [
            {
              id: 1,
              share_link: "https://pan.quark.cn/s/quark-target?pwd=8899",
              extraction_code: "8899",
              resolution: "1080p",
              file_size: "2.5GB",
              link_exposed: true
            },
            {
              id: 2,
              share_link: "https://115.com/s/115-target?password=1111",
              resolution: "4K",
              link_exposed: true
            },
            {
              id: 3,
              share_link: "https://pan.baidu.com/s/unsupported",
              link_exposed: true
            },
            {
              id: 4,
              share_link: "magnet:?xt=urn:btih:abc",
              link_exposed: true
            },
            {
              id: 5,
              share_link: "https://pan.quark.cn/s/hidden",
              link_exposed: false
            }
          ]
        })
      );
    const client = new JyingClient({
      apiKey: "personal-key",
      baseUrl: "https://jying.example/",
      fetchImpl,
      cacheTtlMs: 60_000
    });

    const quarkCandidates = await client.search("目标剧", {
      mediaType: "tv",
      titles: ["目标剧"],
      cloudClientIds: ["quark"]
    });

    expect(quarkCandidates).toHaveLength(1);
    expect(quarkCandidates[0]).toMatchObject({
      cloudClientId: "quark",
      title: "目标剧 1080P 2.5GB",
      password: "8899",
      sizeBytes: Math.round(2.5 * 1024 ** 3),
      source: "jying"
    });
    expect(quarkCandidates[0]?.shareUrl).toBe(
      "https://pan.quark.cn/s/quark-target"
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "https://jying.example/api/read/v1/movies/?q=%E7%9B%AE%E6%A0%87%E5%89%A7&page_size=20",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-API-Key": "personal-key"
        }),
        redirect: "error"
      })
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://jying.example/api/read/v1/movie/11/resources/?page_size=50",
      expect.any(Object)
    );

    const pan115Candidates = await client.search("目标剧", {
      mediaType: "tv",
      titles: ["目标剧"],
      cloudClientIds: ["pan115"]
    });
    expect(pan115Candidates).toHaveLength(1);
    expect(pan115Candidates[0]).toMatchObject({
      cloudClientId: "pan115",
      password: "1111"
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports invalid API keys without exposing the key", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          status: "error",
          code: "invalid_api_key",
          message: "API Key 无效或已撤销"
        },
        { status: 401 }
      )
    );
    const client = new JyingClient({
      apiKey: "secret-key",
      baseUrl: "https://jying.example",
      fetchImpl
    });

    await expect(
      client.search("目标剧", { titles: ["目标剧"] })
    ).rejects.toMatchObject({
      code: "SEARCH_UPSTREAM_ERROR",
      message: "聚影 API Key 无效或已撤销，请在设置中更新。",
      details: {
        source: "jying",
        status: 401,
        code: "invalid_api_key"
      }
    });
  });

  it("accepts animated films when TMDB marks them as movies", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          results: [
            {
              id: 80074,
              title: "八仙！",
              movie_type: "anime",
              tmdb_media_type: "movie",
              release_year: 2026,
              resource_count: 25
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "success",
          resources: [
            {
              id: 474577,
              share_link: "https://115.com/s/swlh37k3zyr?password=xa13",
              extraction_code: "xa13",
              resolution: "1080p",
              file_size: "7.8 GB",
              link_exposed: true
            }
          ]
        })
      );
    const client = new JyingClient({
      apiKey: "personal-key",
      baseUrl: "https://jying.example",
      fetchImpl
    });

    const candidates = await client.search("八仙！", {
      mediaType: "movie",
      titles: ["八仙！"],
      cloudClientIds: ["pan115"]
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      cloudClientId: "pan115",
      title: "八仙！ 1080P 7.8 GB",
      password: "xa13",
      source: "jying"
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://jying.example/api/read/v1/movie/80074/resources/?page_size=50",
      expect.any(Object)
    );
  });

  it("tests connection with a minimal personal API query", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: "success", results: [] })
    );
    const client = new JyingClient({
      apiKey: "personal-key",
      baseUrl: "https://jying.example",
      fetchImpl
    });

    await expect(client.testConnection()).resolves.toEqual({ results: 0 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://jying.example/api/read/v1/movies/?q=%E6%B5%8B%E8%AF%95&page_size=1",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-API-Key": "personal-key"
        })
      })
    );
  });
});
