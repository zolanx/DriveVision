import { describe, expect, it } from "vitest";
import type {
  JsonRpcRequest,
  WorkerContext
} from "@drivevision/plugin-sdk";
import { createDoubanWishWorkerMethods } from "../../../plugins/builtin/douban-wish/src/index";

interface StoredRecord {
  value: Record<string, unknown>;
}

function rssResponse(doubanId: string, title: string, userName: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <item>
    <title>想看${title}</title>
    <link>https://movie.douban.com/subject/${doubanId}/</link>
    <dc:creator>${userName}</dc:creator>
    <pubDate>${new Date().toUTCString()}</pubDate>
  </item>
</channel>
</rss>`;
}

function createHarness(options: {
  records?: Map<string, StoredRecord>;
  subscription?: (input: Record<string, unknown>) => unknown;
}) {
  const records = options.records ?? new Map<string, StoredRecord>();
  const calls: Array<{ method: string; params: unknown }> = [];
  const context: WorkerContext = {
    host: {
      async call<T = unknown>(method: string, params?: unknown): Promise<T> {
        calls.push({ method, params });
        if (method === "capabilities.replaceAll") {
          return { replaced: true } as T;
        }
        if (method === "http.request") {
          return {
            status: 200,
            body: rssResponse("26584183", "权力的游戏 第八季", "阿北")
          } as T;
        }
        if (method === "metadata.detail") {
          return {
            source: "douban",
            externalId: "26584183",
            mediaType: "tv",
            title: "权力的游戏 第八季",
            originalTitle: "Game of Thrones Season 8",
            year: 2019
          } as T;
        }
        if (method === "subscriptions.ensureFromMetadata") {
          const input = params as Record<string, unknown>;
          if (options.subscription) {
            return options.subscription(input) as T;
          }
          return {
            status: "subscribed",
            canonical: {
              source: "tmdb",
              externalId: "1399",
              mediaType: "tv"
            },
            subscriptions: [
              { seasonNumber: 1, subscriptionId: 11 },
              { seasonNumber: 2, subscriptionId: 12 }
            ],
            title: "权力的游戏",
            year: 2011
          } as T;
        }
        if (method === "storage.get") {
          const input = params as { key: string };
          return (records.get(input.key) ?? null) as T;
        }
        if (method === "storage.set") {
          const input = params as {
            key: string;
            value: Record<string, unknown>;
          };
          records.set(input.key, { value: input.value });
          return { stored: true } as T;
        }
        if (method === "logger.write" || method === "notifications.emit") {
          return { ok: true } as T;
        }
        throw new Error(`未预期的宿主调用：${method}`);
      }
    }
  };
  return { context, calls, records };
}

const request: JsonRpcRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "test"
};

function config() {
  return {
    users: ["ahbei"],
    days: 7,
    notify: false
  };
}

describe("Douban wish built-in worker", () => {
  it("passes an idempotency key and stores every canonical season reference", async () => {
    const methods = createDoubanWishWorkerMethods();
    const harness = createHarness({});

    const result = await methods["doubanWish.run"](
      { config: config(), trigger: "manual" },
      request,
      harness.context
    );

    const ensureCall = harness.calls.find(
      (call) => call.method === "subscriptions.ensureFromMetadata"
    );
    expect(ensureCall?.params).toEqual({
      metadataSource: "douban",
      externalId: "26584183",
      mediaType: "tv",
      subscriber: { source: "douban-wish", name: "阿北" },
      idempotencyKey: "douban-wish:ahbei:26584183"
    });

    const record = harness.records.get("ahbei:26584183")?.value;
    expect(record).toMatchObject({
      status: "subscribed",
      canonicalSource: "tmdb",
      canonicalExternalId: "1399",
      seasonNumber: 1,
      seasonNumbers: [1, 2],
      subscriptionId: 11,
      idempotencyKey: "douban-wish:ahbei:26584183",
      resolvedTitle: "权力的游戏"
    });
    expect(record?.subscriptions).toEqual([
      { seasonNumber: 1, subscriptionId: 11 },
      { seasonNumber: 2, subscriptionId: 12 }
    ]);
    expect(result).toMatchObject({ subscribed: 1, existing: 0, failed: 0 });
  });

  it("skips a completed record that already stores season references", async () => {
    const methods = createDoubanWishWorkerMethods();
    const records = new Map<string, StoredRecord>([
      [
        "ahbei:26584183",
        {
          value: {
            status: "existing",
            subscriptions: [
              { seasonNumber: 8, subscriptionId: 21 }
            ],
            seasonNumbers: [8]
          }
        }
      ]
    ]);
    const harness = createHarness({ records });

    const result = await methods["doubanWish.run"](
      { config: config(), trigger: "manual" },
      request,
      harness.context
    );

    expect(
      harness.calls.some(
        (call) => call.method === "subscriptions.ensureFromMetadata"
      )
    ).toBe(false);
    expect(result).toMatchObject({ existing: 1, subscribed: 0, failed: 0 });
    expect(harness.records.get("ahbei:26584183")?.value.seasonNumbers).toEqual([
      8
    ]);
  });

  it("replays a legacy record without season references", async () => {
    const methods = createDoubanWishWorkerMethods();
    const records = new Map<string, StoredRecord>([
      [
        "ahbei:26584183",
        {
          value: {
            status: "existing",
            subscriptionId: 5
          }
        }
      ]
    ]);
    const harness = createHarness({
      records,
      subscription() {
        return {
          status: "existing",
          canonical: {
            source: "tmdb",
            externalId: "1399",
            mediaType: "tv"
          },
          subscriptions: [
            { seasonNumber: 1, subscriptionId: 11 },
            { seasonNumber: 2, subscriptionId: 12 }
          ],
          title: "权力的游戏",
          year: 2011
        };
      }
    });

    const result = await methods["doubanWish.run"](
      { config: config(), trigger: "scheduled" },
      request,
      harness.context
    );

    expect(
      harness.calls.filter(
        (call) => call.method === "subscriptions.ensureFromMetadata"
      )
    ).toHaveLength(1);
    expect(result).toMatchObject({ existing: 1, subscribed: 0, failed: 0 });
    expect(harness.records.get("ahbei:26584183")?.value).toMatchObject({
      status: "existing",
      seasonNumbers: [1, 2],
      subscriptionId: 11
    });
  });

  it("keeps a failed record retryable without season references", async () => {
    const methods = createDoubanWishWorkerMethods();
    const harness = createHarness({
      subscription() {
        throw new Error("TMDB 请求超时。");
      }
    });

    const result = await methods["doubanWish.run"](
      { config: config(), trigger: "manual" },
      request,
      harness.context
    );

    expect(result).toMatchObject({ failed: 1, subscribed: 0, existing: 0 });
    expect(harness.records.get("ahbei:26584183")?.value).toMatchObject({
      status: "failed",
      lastError: "TMDB 请求超时。",
      seasonNumbers: []
    });
  });
});
