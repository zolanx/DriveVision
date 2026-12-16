import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dedupeCandidates,
  normalizePanSouItems,
  PanSouClient,
  parseEpisodeRange,
  parseSize,
  selectCandidatePool
} from "../src/pansou";
import {
  clearTestCloudClients,
  registerTestCloudClients
} from "./cloud-client-fixtures";

describe("PanSou normalization", () => {
  beforeEach(registerTestCloudClients);
  afterEach(clearTestCloudClients);

  it("keeps supported cloud-drive links, normalizes and deduplicates", () => {
    const items = normalizePanSouItems([
      {
        url: "https://pan.quark.cn/s/abc123?pwd=1111",
        password: "1111",
        note: "某剧 S01E01 1080p 2.5GB"
      },
      {
        url: "https://pan.quark.cn/s/abc123?pwd=1111",
        note: "duplicate"
      },
      { url: "https://pan.baidu.com/s/xyz", note: "baidu" },
      { url: "https://drive.uc.cn/s/uc123", note: "UC 某剧 S01E02 1080p" }
    ]);
    expect(items).toHaveLength(3);
    expect(dedupeCandidates(items)).toHaveLength(2);
    expect(items[0]?.cloudClientId).toBe("quark");
    expect(items[2]?.cloudClientId).toBe("uc");
    expect(items[0]?.sizeBytes).toBe(2.5 * 1024 ** 3);
  });

  it("parses episode ranges and sizes", () => {
    expect(parseEpisodeRange("S02E03")).toBe("S2E3");
    expect(parseEpisodeRange("S02E01-S02E12")).toBe("S2E1-12");
    expect(parseEpisodeRange("S2E1-3")).toBe("S2E1-3");
    expect(parseEpisodeRange("S1E1-S3E26")).toBe("S1E1-S3E26");
    expect(parseEpisodeRange("全12集")).toBe("1-12");
    expect(parseEpisodeRange("第 04 集")).toBe("4");
    expect(parseSize("4.7 GiB")).toBe(Math.round(4.7 * 1024 ** 3));
    expect(parseSize("unknown")).toBeNull();
  });

  it("preserves a password embedded in the share URL", () => {
    const [candidate] = normalizePanSouItems([
      {
        url: "https://pan.quark.cn/s/abc?pwd=8899",
        note: "某电影 4K"
      }
    ]);
    expect(candidate?.password).toBe("8899");
    expect(candidate?.shareUrl).not.toContain("pwd=");
  });

  it("never falls back to title-mismatched candidates", () => {
    const candidates = normalizePanSouItems([
      { url: "https://pan.quark.cn/s/aaaa", note: "另一部作品 全12集 4K" },
      { url: "https://pan.quark.cn/s/bbbb", note: "目标剧 S01E03 1080p" }
    ]);
    expect(selectCandidatePool({ candidates, titles: ["目标剧"] })).toHaveLength(1);
    expect(
      selectCandidatePool({ candidates, titles: ["不存在的剧"] })
    ).toHaveLength(0);
    expect(
      selectCandidatePool({
        candidates,
        titles: ["目标剧", "另一部作品"],
        deadHashes: [candidates[1]?.shareUrlHash ?? ""]
      })
    ).toHaveLength(1);
  });

  it("filters and ranks candidates by target season", () => {
    const candidates = normalizePanSouItems([
      { url: "https://pan.quark.cn/s/season1", note: "纳米核心 第一季 全12集 4GB" },
      { url: "https://pan.quark.cn/s/episode1", note: "纳米核心 S1E01 1080p 2GB" },
      { url: "https://pan.quark.cn/s/season2", note: "纳米核心 第二季 全12集 4GB" },
      { url: "https://pan.quark.cn/s/episode2", note: "纳米核心 S2E01 1080p 2GB" },
      { url: "https://pan.quark.cn/s/all-seasons", note: "纳米核心 全三季" },
      { url: "https://pan.quark.cn/s/cross-season", note: "纳米核心 S1E1-S3E26 1080p" },
      { url: "https://pan.quark.cn/s/generic", note: "纳米核心 1080p" }
    ]);

    const pool = selectCandidatePool({
      candidates,
      titles: ["纳米核心"],
      seasonNumber: 2
    });
    const urls = pool.map((candidate) => candidate.shareUrl);

    expect(urls).toContain("https://pan.quark.cn/s/season2");
    expect(urls).toContain("https://pan.quark.cn/s/episode2");
    expect(urls).toContain("https://pan.quark.cn/s/all-seasons");
    expect(urls).toContain("https://pan.quark.cn/s/cross-season");
    expect(urls).toContain("https://pan.quark.cn/s/generic");
    expect(urls).not.toContain("https://pan.quark.cn/s/season1");
    expect(urls).not.toContain("https://pan.quark.cn/s/episode1");
    expect(urls.indexOf("https://pan.quark.cn/s/season2")).toBeLessThan(
      urls.indexOf("https://pan.quark.cn/s/generic")
    );
    expect(urls.indexOf("https://pan.quark.cn/s/cross-season")).toBeLessThan(
      urls.indexOf("https://pan.quark.cn/s/generic")
    );
  });

  it("reports health details from the PanSou instance", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          status: "ok",
          plugins: ["plugin-a", "plugin-b"],
          channels: ["channel-a"]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      )
    );
    const client = new PanSouClient({
      baseUrl: "https://pansou.example/",
      fetchImpl
    });

    await expect(client.health()).resolves.toEqual({
      status: "ok",
      plugins: ["plugin-a", "plugin-b"],
      channels: ["channel-a"]
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://pansou.example/api/health",
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("does not start a search after the task is aborted", async () => {
    const fetchImpl = vi.fn();
    const client = new PanSouClient({
      baseUrl: "https://pansou.example/",
      fetchImpl
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.search("目标剧", { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("searches only the requested cloud-drive types", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            merged_by_type: {
              quark: [
                {
                  url: "https://pan.quark.cn/s/quark-target",
                  note: "目标剧 S01E01 1080p"
                }
              ],
              "115": [
                {
                  url: "https://115.com/s/115-target",
                  note: "目标剧 S01E02 1080p"
                }
              ]
            }
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      )
    );
    const client = new PanSouClient({
      baseUrl: "https://pansou.example",
      fetchImpl
    });

    const results = await client.search("目标剧", {
      cloudTypes: ["quark"],
      maxPolls: 1
    });

    expect(results.map((candidate) => candidate.cloudClientId)).toEqual(["quark"]);
    const request = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(JSON.parse(String(request?.body))).toMatchObject({
      kw: "目标剧"
    });
  });
});
