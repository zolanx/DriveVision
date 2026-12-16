import { createWorkerServer } from "@drivevision/plugin-sdk";

const PLUGIN_ID = "douban-wish";
const DOUBAN_SOURCE = "douban";
const RECORD_COLLECTION = "records";
const RSS_BASE_URL = "https://www.douban.com/feed/people";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_SUMMARY_ERRORS = 20;
const MAX_ERROR_LENGTH = 2_000;

let runtimeConfig = {};

const SYNC_CAPABILITY = {
  id: "douban-wish.sync",
  type: "task",
  label: "豆瓣想看同步",
  description: "同步豆瓣想看列表并按结果创建订阅。",
  schedules: [
    {
      id: "sync",
      label: "定时同步",
      cronConfigKey: "cron"
    }
  ],
  manualRun: true
};

export function createDoubanWishWorkerMethods() {
  return {
    "plugin.initialize": async (params, request, context) => {
      runtimeConfig = params?.config ?? {};
      await context.host.call("capabilities.replaceAll", {
        capabilities: [SYNC_CAPABILITY]
      });
      return {
        pluginId: PLUGIN_ID,
        manifest: params?.manifest ?? null
      };
    },
    "doubanWish.describe": async () => ({
      id: PLUGIN_ID,
      runtime: "worker",
      capabilities: {
        rss: true,
        metadata: true,
        subscriptions: true,
        notifications: true
      }
    }),
    "doubanWish.run": async (params, request, context) =>
      runSync(params ?? {}, context),
    "task.run": async (params, request, context) =>
      runSync(
        {
          ...params,
          trigger:
            params?.trigger === "cron" || params?.trigger === "scheduled"
              ? "scheduled"
              : "manual"
        },
        context
      ),
    "plugin.dataView": async (params, request, context) => {
      const items = await context.host.call("storage.list", {
        collection: RECORD_COLLECTION,
        limit: 50
      });
      const rows = (Array.isArray(items) ? items : []).map((item) => {
        const record = item?.value ?? {};
        return {
          title: record.title ?? "—",
          user: record.userName ?? record.userId ?? "—",
          status: record.status ?? "—",
          subscribedAt: record.lastAttemptAt
            ? new Date(record.lastAttemptAt).toLocaleString("zh-CN")
            : "—",
          result: record.resolvedTitle ?? record.lastError ?? "—"
        };
      });
      return {
        data: {
          title: "豆瓣想看同步记录",
          generatedAt: new Date().toISOString(),
          summary: [{ label: "记录数", value: rows.length }],
          sections: [
            {
              title: "最近同步",
              columns: [
                { key: "title", label: "作品" },
                { key: "user", label: "用户" },
                { key: "status", label: "状态" },
                { key: "subscribedAt", label: "最近尝试" },
                { key: "result", label: "结果" }
              ],
              rows,
              emptyText: "还没有同步记录。"
            }
          ]
        },
        actions: [
          {
            id: "clear-records",
            label: "清理同步记录",
            description: "只删除同步记录，不删除已创建的订阅。",
            danger: true,
            confirmText: "确认清理全部豆瓣想看同步记录？"
          }
        ]
      };
    },
    "plugin.dataAction": async (params, request, context) => {
      if (params?.actionId !== "clear-records") {
        throw new Error("不支持的数据动作。");
      }
      const result = await context.host.call<{ deleted?: number }>(
        "storage.clear",
        {
          collection: RECORD_COLLECTION
        }
      );
      return { deleted: result?.deleted ?? 0 };
    }
  };
}

const server = createWorkerServer({
  methods: createDoubanWishWorkerMethods()
});

if (/[\\/]dist[\\/]index\.mjs$/.test(process.argv[1] ?? "")) {
  server.start();
}

async function runSync(params, context) {
  const config = normalizeConfig(params.config ?? runtimeConfig);
  const trigger = params.trigger === "scheduled" ? "scheduled" : "manual";
  const runId =
    typeof params.runId === "string" && params.runId.trim()
      ? params.runId.trim()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const startedAt = new Date();
  const summary = {
    trigger,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    users: 0,
    fetched: 0,
    candidates: 0,
    subscribed: 0,
    existing: 0,
    failed: 0,
    skipped: 0,
    errors: []
  };

  await log(context, "info", `豆瓣想看开始同步（${trigger === "manual" ? "手动" : "定时"}）。`, {
    users: config.users.length,
    days: config.days
  });

  const now = new Date();
  const seen = new Set();
  for (const userId of config.users) {
    summary.users += 1;
    let items;
    try {
      items = await fetchDoubanInterests(context, userId);
    } catch (error) {
      summary.failed += 1;
      pushSummaryError(summary, {
        userId,
        title: "",
        message: errorText(error)
      });
      await log(context, "error", `读取豆瓣用户 ${userId} 的 RSS 失败。`, {
        message: errorText(error)
      });
      continue;
    }
    summary.fetched += items.length;

    for (const item of items) {
      if (
        item.kind !== "wish" ||
        !item.doubanId ||
        !isWithinSyncDays(item.pubDate, now, config.days)
      ) {
        summary.skipped += 1;
        continue;
      }
      const key = `${userId}:${item.doubanId}`;
      if (seen.has(key)) {
        summary.skipped += 1;
        continue;
      }
      seen.add(key);

      const existing = await context.host.call("storage.get", {
        collection: RECORD_COLLECTION,
        key
      });
      if (
        (existing?.value?.status === "subscribed" ||
          existing?.value?.status === "existing") &&
        Array.isArray(existing?.value?.subscriptions)
      ) {
        summary.existing += 1;
        continue;
      }

      summary.candidates += 1;
      try {
        const result = await processWishItem(context, item);
        if (result.status === "subscribed") {
          summary.subscribed += 1;
        } else {
          summary.existing += 1;
        }
      } catch (error) {
        summary.failed += 1;
        pushSummaryError(summary, {
          userId,
          title: item.title,
          message: errorText(error)
        });
        await log(context, "error", `同步豆瓣想看《${item.title}》失败。`, {
          userId,
          doubanId: item.doubanId,
          message: errorText(error)
        });
      }
    }
  }

  summary.finishedAt = new Date().toISOString();
  const status = resolveRunStatus(summary);
  const message = runMessage(summary);
  await notifyRunFinished(context, config, summary, status, runId);
  await log(context, "info", message, summary);
  return { ...summary, status };
}

async function processWishItem(context, item) {
  const doubanId = item.doubanId;
  const key = `${item.userId}:${doubanId}`;
  const idempotencyKey = `${PLUGIN_ID}:${item.userId}:${doubanId}`;
  const previous = await context.host.call("storage.get", {
    collection: RECORD_COLLECTION,
    key
  });
  const base = {
    id: previous?.value?.id ?? randomId(),
    userId: item.userId,
    doubanId,
    userName: item.userName,
    title: item.title,
    link: item.link,
    pubDate: item.pubDate ? item.pubDate.toISOString() : null,
    status: "failed",
    attempts: (previous?.value?.attempts ?? 0) + 1,
    lastError: "处理中",
    metadataSource:
      previous?.value?.metadataSource ??
      previous?.value?.canonicalSource ??
      null,
    externalId:
      previous?.value?.externalId ??
      previous?.value?.canonicalExternalId ??
      null,
    canonicalSource:
      previous?.value?.canonicalSource ??
      previous?.value?.metadataSource ??
      null,
    canonicalExternalId:
      previous?.value?.canonicalExternalId ??
      previous?.value?.externalId ??
      null,
    mediaType: previous?.value?.mediaType ?? null,
    seasonNumber: previous?.value?.seasonNumber ?? null,
    seasonNumbers: previous?.value?.seasonNumbers ?? [],
    subscriptions: previous?.value?.subscriptions ?? [],
    resolvedTitle: previous?.value?.resolvedTitle ?? null,
    subscriptionId: previous?.value?.subscriptionId ?? null,
    idempotencyKey:
      previous?.value?.idempotencyKey ?? idempotencyKey,
    lastAttemptAt: new Date().toISOString()
  };
  await setRecord(context, key, base);

  try {
    const identity = await fetchDoubanIdentity(context, item);
    const subscriber = {
      source: PLUGIN_ID,
      name: item.userName?.trim() || item.userId
    };
    const subscription = await context.host.call(
      "subscriptions.ensureFromMetadata",
      {
        metadataSource: DOUBAN_SOURCE,
        externalId: doubanId,
        mediaType: identity.mediaType,
        subscriber,
        idempotencyKey
      }
    );

    const subscriptions = Array.isArray(subscription.subscriptions)
      ? subscription.subscriptions
      : [];
    await setRecord(context, key, {
      ...base,
      status: subscription.status,
      lastError: null,
      metadataSource: subscription.canonical.source,
      externalId: subscription.canonical.externalId,
      canonicalSource: subscription.canonical.source,
      canonicalExternalId: subscription.canonical.externalId,
      mediaType: subscription.canonical.mediaType,
      seasonNumber: subscriptions[0]?.seasonNumber ?? null,
      seasonNumbers: subscriptions.map((item) => item.seasonNumber),
      subscriptions,
      resolvedTitle: subscription.title,
      subscriptionId: subscriptions[0]?.subscriptionId ?? null,
      idempotencyKey,
      lastAttemptAt: new Date().toISOString()
    });
    return {
      status: subscription.status,
      subscriptionId: subscriptions[0]?.subscriptionId ?? null,
      subscriptions
    };
  } catch (error) {
    await setRecord(context, key, {
      ...base,
      status: "failed",
      lastError: errorText(error),
      lastAttemptAt: new Date().toISOString()
    }).catch(() => undefined);
    throw error;
  }
}

async function setRecord(context, key, value) {
  await context.host.call("storage.set", {
    collection: RECORD_COLLECTION,
    key,
    value
  });
}

async function fetchDoubanDetail(context, doubanId) {
  try {
    return await context.host.call("metadata.detail", {
      source: DOUBAN_SOURCE,
      mediaType: "movie",
      externalId: doubanId
    });
  } catch (movieError) {
    try {
      return await context.host.call("metadata.detail", {
        source: DOUBAN_SOURCE,
        mediaType: "tv",
        externalId: doubanId
      });
    } catch {
      throw new Error(`豆瓣条目 ${doubanId} 无法读取。`);
    }
  }
}

async function fetchDoubanIdentity(context, item) {
  const doubanId = item.doubanId;
  try {
    const detail = await fetchDoubanDetail(context, doubanId);
    return {
      externalId: detail.externalId,
      mediaType: detail.mediaType,
      title: detail.title,
      originalTitle: detail.originalTitle,
      year: detail.year
    };
  } catch (detailError) {
    try {
      const candidates = await context.host.call("metadata.search", {
        source: DOUBAN_SOURCE,
        query: item.title,
        page: 1
      });
      const match = candidates.find(
        (candidate) => candidate.externalId === doubanId
      );
      if (!match) {
        throw detailError;
      }
      return {
        externalId: match.externalId,
        mediaType: match.mediaType,
        title: match.title,
        originalTitle: match.originalTitle,
        year: match.year
      };
    } catch {
      throw detailError;
    }
  }
}

async function fetchDoubanInterests(context, userId) {
  const url = `${RSS_BASE_URL}/${encodeURIComponent(userId)}/interests`;
  const response = await context.host.call("http.request", {
    url,
    headers: {
      "user-agent": USER_AGENT,
      "accept-language": "zh-CN,zh;q=0.9",
      referer: "https://www.douban.com/"
    },
    timeoutMs: 15_000,
    maxBytes: 5 * 1024 * 1024
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`豆瓣 RSS 返回 HTTP ${response.status}。`);
  }
  return parseDoubanInterestsRss(response.body, userId);
}

async function notifyRunFinished(context, config, summary, status, runId) {
  if (!config.notify) {
    return;
  }
  try {
    await context.host.call("notifications.emit", {
      severity:
        status === "failed"
          ? "error"
          : status === "partial_failed"
            ? "warning"
            : "info",
      title:
        status === "failed"
          ? "豆瓣想看同步失败"
          : status === "partial_failed"
            ? "豆瓣想看部分失败"
            : "豆瓣想看同步完成",
      body: `新增订阅 ${summary.subscribed} 条，已存在 ${summary.existing} 条，失败 ${summary.failed} 条，跳过 ${summary.skipped} 条。`,
      linkPath: "/plugins",
      dedupeKey: `plugin:${PLUGIN_ID}:run:${runId}`,
      metadata: {
        trigger: summary.trigger,
        status,
        subscribed: summary.subscribed,
        existing: summary.existing,
        failed: summary.failed,
        skipped: summary.skipped
      }
    });
  } catch (error) {
    await log(context, "warning", "豆瓣想看运行通知发送失败。", {
      message: errorText(error)
    });
  }
}

async function log(context, level, message, details) {
  try {
    await context.host.call("logger.write", {
      level,
      message,
      details
    });
  } catch {
    // Logging must not fail the sync.
  }
}

function normalizeConfig(value) {
  const config = value && typeof value === "object" ? value : {};
  const users = [];
  const seen = new Set();
  for (const raw of Array.isArray(config.users) ? config.users : []) {
    const user = extractDoubanUserId(String(raw ?? "").trim());
    if (!user || seen.has(user)) {
      continue;
    }
    seen.add(user);
    users.push(user);
  }
  return {
    cron: typeof config.cron === "string" ? config.cron : "*/30 * * * *",
    days:
      Number.isInteger(config.days) && config.days >= 1
        ? Math.min(365, config.days)
        : 7,
    users,
    notify: config.notify === true
  };
}

function extractDoubanUserId(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const urlMatch = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?douban\.com\/people\/([^/?#\s]+)/i
  );
  const candidate = urlMatch?.[1]?.trim() || trimmed;
  return /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) ? candidate : null;
}

function extractDoubanSubjectId(value) {
  try {
    const url = new URL(value);
    if (url.hostname !== "movie.douban.com") {
      return null;
    }
    const match = url.pathname.match(/^\/subject\/(\d+)(?:\/|$)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function parseDoubanInterestsRss(xml, userId) {
  const items = [];
  const itemPattern = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  for (const match of xml.matchAll(itemPattern)) {
    const body = match[1] ?? "";
    const rawTitle = decodeXml(extractTag(body, "title")).trim();
    if (!rawTitle) {
      continue;
    }
    const link = decodeXml(extractTag(body, "link")).trim() || null;
    const pubDateText = decodeXml(extractTag(body, "pubDate")).trim();
    const pubDate = pubDateText ? new Date(pubDateText) : null;
    const kind = rawTitle.startsWith("想看") ? "wish" : "other";
    items.push({
      userId,
      userName: decodeXml(extractTag(body, "dc:creator")).trim() || null,
      rawTitle,
      title: kind === "wish" ? rawTitle.slice(2).trim() : rawTitle,
      kind,
      doubanId: link ? extractDoubanSubjectId(link) : null,
      link,
      pubDate: pubDate && !Number.isNaN(pubDate.getTime()) ? pubDate : null
    });
  }
  return items;
}

function isWithinSyncDays(pubDate, now, days) {
  if (!pubDate) {
    return false;
  }
  const age = now.getTime() - pubDate.getTime();
  return age >= 0 && age <= days * 24 * 60 * 60 * 1_000;
}

function extractTag(body, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = body.match(
    new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i")
  );
  return stripCdata(match?.[1] ?? "");
}

function stripCdata(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) {
    return trimmed.slice(9, -3);
  }
  return trimmed;
}

function decodeXml(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, decimal) =>
      String.fromCodePoint(Number(decimal))
    );
}

function resolveRunStatus(summary) {
  if (summary.failed === 0) {
    return "succeeded";
  }
  return summary.subscribed + summary.existing > 0
    ? "partial_failed"
    : "failed";
}

function runMessage(summary) {
  return `同步完成：新增订阅 ${summary.subscribed} 条，已存在 ${summary.existing} 条，失败 ${summary.failed} 条，跳过 ${summary.skipped} 条。`;
}

function pushSummaryError(summary, error) {
  if (summary.errors.length < MAX_SUMMARY_ERRORS) {
    summary.errors.push(error);
  }
}

function errorText(error) {
  const message = error instanceof Error ? error.message : "未知错误";
  return message.slice(0, MAX_ERROR_LENGTH);
}

function randomId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}
