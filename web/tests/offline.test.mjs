import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : "chrome")
  });
});
after(() => browser?.close());

const ed2k = "ed2k://|file|Show.S02E05.mkv|1048576|0123456789abcdef0123456789abcdef|/";
const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
const episode = { url: ed2k, protocol: "ed2k", name: "Show.S02E05.mkv", size: 1048576, seasonNumber: 2, episodeNumber: 5 };
const unnamed = { url: magnet, protocol: "magnet", name: "", size: 0 };
const account = {
  id: 7, displayName: "测试盘", cloudClientId: "test", cloudClientName: "测试客户端",
  clientEnabled: true, clientAvailable: true, status: "connected", effectiveStatus: "connected",
  quotaUsed: null, quotaTotal: null, fileCapabilities: { browse: true, move: true, rename: true },
  offlineDownload: { protocols: ["ed2k", "magnet"] }
};

async function openPage(t, path, responses, pageOptions) {
  const page = await browser.newPage(pageOptions);
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  const api = {
    "GET /api/auth/session": { authenticated: true, csrf: "test" },
    "GET /api/notifications/unread-count": { count: 0 },
    "GET /api/offline/active": { count: 2 },
    "GET /api/cloud-accounts": [account],
    ...responses
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== "https://offline.test") return route.abort();
    if (url.pathname.startsWith("/api/")) {
      const response = api[request.method() + " " + url.pathname];
      if (typeof response === "function") return response(route);
      return route.fulfill({ status: response ? 200 : 404, json: response ?? {} });
    }
    const file = url.pathname.startsWith("/assets/") ? url.pathname : "/index.html";
    return route.fulfill({ path: fileURLToPath(new URL("../tmp/offline-dist" + file, import.meta.url)) });
  });
  await page.goto("https://offline.test" + path);
  return page;
}

test("F33 账号展示实际协议与可用操作", async t => {
  const page = await openPage(t, "/accounts", {
    "GET /api/cloud-clients": [],
    "GET /api/cloud-accounts": [{
      ...account,
      cloudClientId: "pan123",
      cloudClientName: "123 云盘",
      offlineDownload: { protocols: ["magnet"], fileSelection: true, cancel: true, progress: true, removeTask: true }
    }]
  });
  const detail = page.locator("details").filter({ hasText: "离线下载" });
  await detail.locator("summary").click();
  assert.equal(await detail.locator("summary").innerText(), "离线下载 · Magnet");
  assert.match(await detail.innerText(), /支持下载前选取/);
  assert.match(await detail.innerText(), /远端取消\s+支持/);
});

test("A15 顶栏显示下载数，空行、重复和错误行不会计入可提交数", async t => {
  let parsed;
  const page = await openPage(t, "/search", {
    "POST /api/offline/parse": route => {
      parsed = route.request().postDataJSON();
      return route.fulfill({ json: { items: [
        episode, unnamed, { ...episode, duplicate: true }, { url: "bad", error: "无效链接" }
      ] } });
    }
  });
  const trigger = page.getByTitle("离线下载");
  await trigger.getByText("2").waitFor();
  await trigger.click();
  await page.getByLabel("下载链接").fill([ed2k, "", magnet, ed2k, "bad"].join("\n"));
  await page.getByText(/已识别 2.*重复 1/).waitFor();
  assert.deepEqual(parsed, { urls: [ed2k, magnet, ed2k, "bad"] });
  await page.getByText(/第 5 行.*无效链接/).waitFor();
  await page.getByRole("button", { name: "开始下载（2）" }).waitFor();
  await page.getByRole("checkbox", { name: "选择第 3 行" }).click();
  await page.getByRole("button", { name: "开始下载（1）" }).waitFor();
});

test("A15 入库逐行修正，重复点击与失败重试复用一次提交", async t => {
  const submissions = [];
  const page = await openPage(t, "/search", {
    "POST /api/offline/parse": { items: [episode, unnamed] },
    "GET /api/metadata/search": { items: [{ title: "测试剧", externalId: "124", mediaType: "tv", year: 2025 }] },
    "POST /api/offline": route => {
      submissions.push(route.request().postDataJSON());
      if (submissions.length === 1) return route.fulfill({ status: 503, json: { error: { message: "响应中断" } } });
      return route.fulfill({ json: { id: 42 } });
    }
  });
  await page.getByTitle("离线下载").click();
  await page.getByLabel("下载链接").fill(ed2k + "\n" + magnet);
  await page.getByLabel("第 1 行文件名").fill("测试剧.mkv");
  await page.getByLabel("第 1 行集数").fill("6");
  await page.getByRole("button", { name: "第 1 行匹配作品" }).click();
  await page.getByLabel("搜索 TMDB 作品").fill("测试剧");
  await page.getByRole("button", { name: "搜索作品" }).click();
  await page.getByRole("button", { name: /测试剧.*2025/ }).click();
  const submit = page.getByRole("button", { name: "开始下载（2）" });
  await submit.evaluate(button => { button.click(); button.click(); });
  await page.getByText("响应中断").waitFor();
  assert.equal(submissions.length, 1);
  await submit.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(submissions.length, 2);
  assert.ok(submissions[0].requestId);
  assert.deepEqual(submissions[1], submissions[0]);
  assert.deepEqual(submissions[0], {
    requestId: submissions[0].requestId, accountId: 7, mode: "library", duplicate: "skip", targetPath: "",
    items: [
      { url: ed2k, name: "测试剧.mkv", externalId: "124", mediaType: "tv", seasonNumber: 2, episodeNumber: 6 },
      { url: magnet, name: "" }
    ]
  });
});

async function choose(page, label, option) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

test("A15 仅下载确认网盘目录，排除不兼容账号与入库字段", async t => {
  let submission;
  const page = await openPage(t, "/search", {
    "GET /api/cloud-accounts": [
      { ...account, id: 1, displayName: "单协议", offlineDownload: { protocols: ["ed2k"] } },
      account
    ],
    "POST /api/offline/parse": { items: [episode, unnamed] },
    "GET /api/library/imports/folders": { folderPath: "/", folders: [{ id: "9", name: "电影" }], breadcrumbs: [] },
    "POST /api/offline": route => {
      submission = route.request().postDataJSON();
      return route.fulfill({ json: { id: 43 } });
    }
  });
  await page.setViewportSize({ width: 375, height: 700 });
  await page.getByTitle("离线下载").click();
  await page.getByLabel("下载链接").fill(ed2k + "\n" + magnet);
  await page.getByLabel("第 1 行集数").waitFor();
  await choose(page, "重复处理", "替换已有版本");
  await page.getByText(/待处理.*确认/).waitFor();
  await page.getByRole("button", { name: "仅下载" }).click();
  const submit = page.getByRole("button", { name: "开始下载（2）" });
  assert.ok(await submit.isDisabled());
  assert.equal(await page.getByLabel("第 1 行集数").count(), 0);
  assert.equal(await page.getByLabel("重复处理").count(), 0);
  await page.getByRole("button", { name: "浏览目录" }).click();
  await page.getByRole("button", { name: "电影", exact: true }).click();
  assert.equal(await page.getByLabel("保存目录").inputValue(), "/电影");
  await submit.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.deepEqual(submission, {
    requestId: submission.requestId, mode: "download", targetPath: "/电影", accountId: 7, duplicate: "skip",
    items: [{ url: ed2k, name: episode.name }, { url: magnet, name: "" }]
  });
});

const tmdbExploreOptions = {
  filters: [
    { key: "mediaType", label: "类型", type: "single", required: true, options: [{ value: "movie", label: "电影" }, { value: "tv", label: "电视剧" }] },
    { key: "sort", label: "排序", type: "single", required: true, options: [{ value: "popularity.desc", label: "热度降序" }, { value: "rating.desc", label: "评分降序" }] },
    { key: "genres", label: "风格", type: "multi", options: [{ value: "35", label: "喜剧" }, { value: "18", label: "剧情" }] },
    { key: "language", label: "语言", type: "single", allLabel: "全部", options: [{ value: "zh", label: "中文" }] },
    { key: "minRating", label: "评分", type: "range", min: 0, max: 10, step: 0.5 },
    { key: "minVotes", label: "人数", type: "number", min: 0, step: 1, prefix: "≥" }
  ],
  defaults: { mediaType: ["movie"], sort: ["popularity.desc"], genres: [], language: [], minRating: ["0"], minVotes: ["10"] }
};

const doubanExploreOptions = {
  filters: [
    { key: "mediaType", label: "类型", type: "single", required: true, options: [{ value: "movie", label: "电影" }, { value: "tv", label: "电视剧" }] },
    { key: "sort", label: "排序", type: "single", required: true, options: [{ value: "U", label: "综合排序" }, { value: "R", label: "首播时间" }, { value: "T", label: "近期热度" }, { value: "S", label: "高分优先" }] },
    { key: "genres", label: "风格", type: "single", options: [{ value: "动作", label: "动作" }, { value: "喜剧", label: "喜剧" }] },
    { key: "regions", label: "地区", type: "single", options: [{ value: "韩国", label: "韩国" }, { value: "中国大陆", label: "中国大陆" }] },
    { key: "years", label: "年代", type: "single", options: [{ value: "2025", label: "2025" }, { value: "2020年代", label: "2020年代" }] }
  ],
  defaults: { mediaType: ["movie"], sort: ["U"], genres: [], regions: [], years: [] }
};

function exploreItem(source, externalId, mediaType, title) {
  return {
    source, externalId, mediaType, title, originalTitle: title, year: 2025,
    overview: "", posterPath: null, backdropPath: null, genreIds: [],
    popularity: 10, voteAverage: 8.2
  };
}

test("A04 搜索结果卡片按入库、订阅、评分展示，悬停或聚焦后可操作", async t => {
  let subscribed = false;
  const page = await openPage(t, "/search?q=test", {
    "GET /api/settings": { metadataProviders: [{ id: "tmdb", capabilities: { season: true } }] },
    "GET /api/metadata/search": { items: [
      exploreItem("tmdb", "1", "movie", "电影"),
      exploreItem("tmdb", "2", "tv", "剧集"),
      exploreItem("tmdb", "3", "movie", "已入库"),
      { ...exploreItem("tmdb", "4", "movie", "暂无评分"), voteAverage: 0 }
    ] },
    "POST /api/media-status/batch": route => {
      const { items } = route.request().postDataJSON();
      return route.fulfill({ json: items.map(identity => ({
        identity,
        subscribed: identity.externalId === "1" ? subscribed : identity.externalId !== "4",
        subscribedSeasons: identity.externalId === "2" ? [1, 2] : [],
        fullyIngested: identity.externalId === "3"
      })) });
    },
    "POST /api/subscriptions": route => {
      subscribed = true;
      return route.fulfill({ json: {} });
    },
    "POST /api/subscriptions/cancel": route => {
      subscribed = false;
      return route.fulfill({ json: { deletedSeasons: [0] } });
    },
    "GET /api/subscriptions/options": { title: "剧集", seasons: [] }
  });

  const cards = page.locator(".search-poster-card");
  const movie = cards.first();
  const button = movie.getByRole("button");
  await movie.getByText("8.2").waitFor();
  assert.equal(await cards.locator(".search-poster-rating").count(), 1);
  assert.equal(await cards.locator(".search-poster-status").count(), 2);
  await cards.nth(2).getByRole("img", { name: "完整入库" }).waitFor();
  const series = cards.nth(1);
  await series.getByRole("img", { name: "已订阅" }).waitFor();
  await series.getByText("S1 · S2").waitFor();
  assert.equal(await button.textContent(), "");
  assert.equal(await button.evaluate(el => getComputedStyle(el).opacity), "0");
  assert.equal(await button.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  await movie.getByRole("link").focus();
  await page.keyboard.press("Tab");
  assert.equal(await button.evaluate(el => el.matches(":focus-visible")), true);
  await page.keyboard.press("Enter");
  await movie.getByRole("img", { name: "已订阅" }).waitFor();
  assert.equal(await movie.locator(".search-poster-rating").count(), 0);
  await movie.hover();
  await movie.getByRole("button", { name: "取消订阅《电影》" }).click();
  await movie.getByText("8.2").waitFor();
  await series.hover();
  await series.getByRole("button", { name: "管理《剧集》的订阅" }).click();
  await page.getByRole("dialog", { name: "订阅《剧集》" }).waitFor();
});

test("A04 触屏探索页直接显示搜索结果卡片的图标按钮", async t => {
  const page = await openPage(t, "/explore", {
    "GET /api/metadata/explore/sources": { sources: [{ id: "tmdb", label: "TMDB" }], defaultSource: "tmdb" },
    "GET /api/metadata/explore/options": tmdbExploreOptions,
    "GET /api/metadata/explore": {
      items: [exploreItem("tmdb", "1", "movie", "电影")], page: 1, totalPages: 1, totalResults: 1
    },
    "POST /api/media-status/batch": []
  }, { hasTouch: true, viewport: { width: 390, height: 844 } });
  const button = page.getByRole("button", { name: "订阅《电影》" });
  assert.equal(await button.evaluate(el => getComputedStyle(el).opacity), "1");
  assert.equal(await button.textContent(), "");
});

test("A08-A11 探索来源独立保留条件、结果与菜单状态", async t => {
  const requests = [];
  const page = await openPage(t, "/explore", {
    "GET /api/metadata/explore/sources": {
      sources: [{ id: "tmdb", label: "TMDB" }, { id: "douban", label: "豆瓣" }],
      defaultSource: "tmdb"
    },
    "GET /api/metadata/explore/options": route => {
      const url = new URL(route.request().url());
      const source = url.searchParams.get("source") || "tmdb";
      requests.push(`options:${url.search}`);
      return route.fulfill({ json: source === "douban" ? doubanExploreOptions : tmdbExploreOptions });
    },
    "GET /api/metadata/explore": route => {
      const url = new URL(route.request().url());
      const source = url.searchParams.get("source") || "tmdb";
      requests.push(`explore:${url.search}`);
      const pageNumber = Number(url.searchParams.get("page") || "1");
      if (source === "douban") {
        const title = url.searchParams.get("genres") === "动作" ? "豆瓣动作片" : "豆瓣默认结果";
        return route.fulfill({ json: { items: [exploreItem("douban", "d1", "movie", title)], page: 1, totalPages: 1, totalResults: 1 } });
      }
      const tv = url.searchParams.get("mediaType") === "tv";
      const comedy = url.searchParams.get("genres") === "35";
      const title = tv && comedy
        ? (pageNumber === 2 ? "TMDB 喜剧剧集二" : "TMDB 喜剧剧集一")
        : tv ? "TMDB 默认剧集" : "TMDB 默认电影";
      const items = Array.from({ length: 18 }, (_, index) => exploreItem(
        "tmdb",
        `${pageNumber === 2 ? "t2" : "t1"}-${index}`,
        tv ? "tv" : "movie",
        index === 0 ? title : `${title} ${index}`
      ));
      return route.fulfill({
        json: {
          items,
          page: pageNumber,
          totalPages: tv && comedy ? 2 : 1,
          totalResults: tv && comedy ? 2 : 1
        }
      });
    },
    "GET /api/settings": {}
  });

  await page.getByRole("button", { name: "TMDB", exact: true }).waitFor();
  await page.getByRole("button", { name: "TMDB", exact: true }).getAttribute("aria-pressed").then(value => assert.equal(value, "true"));
  await page.getByText("TMDB 默认电影", { exact: true }).waitFor();

  await page.getByRole("button", { name: "电视剧", exact: true }).click();
  await page.getByText("TMDB 默认剧集", { exact: true }).waitFor();
  await page.getByRole("button", { name: "喜剧", exact: true }).click();
  await page.getByText("TMDB 喜剧剧集一", { exact: true }).waitFor();
  await page.getByRole("button", { name: "加载更多" }).click();
  await page.getByText("TMDB 喜剧剧集二", { exact: true }).waitFor();
  const tmdbScroll = await page.locator('[data-page="/explore"]').evaluate(element => {
    element.scrollTop = 420;
    return element.scrollTop;
  });
  assert.ok(tmdbScroll > 0);
  const tabs = await page.getByRole("navigation", { name: "探索来源" }).evaluate(bar => {
    const scroll = bar.closest(".app-page-scroll").getBoundingClientRect();
    const search = document.querySelector("form[role=search]").getBoundingClientRect();
    return {
      gap: bar.querySelector("button").getBoundingClientRect().top - search.bottom,
      bottomPadding: bar.getBoundingClientRect().bottom - bar.lastElementChild.getBoundingClientRect().bottom,
      coversTop: [scroll.left + 1, scroll.right - 4].every(x =>
        bar.contains(document.elementFromPoint(x, scroll.top + 1))
      )
    };
  });
  assert.deepEqual(tabs, { gap: 20, bottomPadding: 8, coversTop: true });

  await page.getByRole("button", { name: "豆瓣", exact: true }).click();
  await page.getByText("豆瓣默认结果").waitFor();
  await page.getByRole("button", { name: "动作", exact: true }).click();
  await page.getByText("豆瓣动作片").waitFor();
  await page.getByRole("button", { name: "韩国", exact: true }).click();
  await page.getByRole("button", { name: "2025", exact: true }).click();
  await page.waitForFunction(() => {
    const link = document.querySelector('a[aria-label="查看《豆瓣动作片》详情"]');
    if (!link) return false;
    const explore = new URL(link.href).searchParams.get("explore") || "";
    return new URLSearchParams(explore).get("years") === "2025";
  });
  assert.ok(requests.some(item => {
    if (!item.startsWith("explore:")) return false;
    const params = new URL("https://explore.test" + item.slice(8)).searchParams;
    return params.get("source") === "douban" && params.get("genres") === "动作" &&
      params.get("regions") === "韩国" && params.get("years") === "2025";
  }), JSON.stringify(requests));
  const detailHref = await page.getByRole("link", { name: "查看《豆瓣动作片》详情" }).getAttribute("href");
  const detailParams = new URL(detailHref, "https://explore.test").searchParams;
  assert.equal(detailParams.get("from"), "explore");
  const returnParams = new URLSearchParams(detailParams.get("explore"));
  assert.equal(returnParams.get("source"), "douban");
  assert.equal(returnParams.get("genres"), "动作");
  assert.equal(returnParams.get("regions"), "韩国");
  assert.equal(returnParams.get("years"), "2025");
  const afterDouban = requests.length;

  await page.getByRole("button", { name: "TMDB", exact: true }).click();
  await page.getByText("TMDB 喜剧剧集二", { exact: true }).waitFor();
  await page.waitForFunction(saved => document.querySelector('[data-page="/explore"]')?.scrollTop === saved, tmdbScroll);
  assert.equal(await page.getByRole("button", { name: "电视剧", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "喜剧", exact: true }).getAttribute("aria-pressed"), "true");
  await page.waitForTimeout(150);
  assert.equal(requests.length, afterDouban);

  await page.getByRole("button", { name: "豆瓣", exact: true }).click();
  await page.getByText("豆瓣动作片").waitFor();
  assert.equal(await page.getByRole("button", { name: "动作", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "韩国", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "2025", exact: true }).getAttribute("aria-pressed"), "true");
  await page.waitForTimeout(150);
  assert.equal(requests.length, afterDouban);

  await page.getByRole("link", { name: "设置", exact: true }).click();
  await page.waitForTimeout(100);
  await page.getByRole("link", { name: "探索", exact: true }).click();
  await page.getByText("豆瓣动作片").waitFor();
  assert.ok(new URL(page.url()).searchParams.get("genres") === "动作");
  await page.waitForTimeout(150);
  assert.equal(requests.length, afterDouban);

  await page.reload();
  await page.getByText("豆瓣动作片").waitFor();
  assert.equal(await page.getByRole("button", { name: "豆瓣", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "动作", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "TMDB", exact: true }).click();
  await page.getByText("TMDB 喜剧剧集一", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "电视剧", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("button", { name: "喜剧", exact: true }).getAttribute("aria-pressed"), "true");

  const fresh = await openPage(t, "/explore", {
    "GET /api/metadata/explore/sources": {
      sources: [{ id: "tmdb", label: "TMDB" }, { id: "douban", label: "豆瓣" }],
      defaultSource: "tmdb"
    },
    "GET /api/metadata/explore/options": route => route.fulfill({ json: tmdbExploreOptions }),
    "GET /api/metadata/explore": route => route.fulfill({
      json: { items: [exploreItem("tmdb", "t1", "movie", "TMDB 默认电影")], page: 1, totalPages: 1, totalResults: 1 }
    })
  });
  await fresh.getByText("TMDB 默认电影", { exact: true }).waitFor();
  assert.equal(await fresh.getByRole("button", { name: "TMDB", exact: true }).getAttribute("aria-pressed"), "true");
});

function logEntry(id, message) {
  return { id, level: "info", scope: "app", message, line: message };
}

test("A12 实时日志离开菜单暂停接收，返回按游标续接", async t => {
  let snapshots = 0;
  const streamCursors = [];
  const page = await openPage(t, "/logs", {
    "GET /api/logs": route => {
      snapshots += 1;
      return route.fulfill({ json: { entries: [logEntry("1", "初始日志")], counts: { debug: 0, info: 1, warning: 0, error: 0 }, scopes: [{ scope: "app", count: 1 }], scannedBytes: 10, truncated: false, cursor: "c1" } });
    },
    "GET /api/logs/stream": route => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor") || "";
      streamCursors.push(cursor);
      const payload = cursor === "c1"
        ? { entries: [logEntry("2", "离开前日志")], cursor: "c2" }
        : { entries: [logEntry("3", "离开期间日志")], cursor: "c3" };
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify(payload)}\n\n` });
    },
    "GET /api/settings": {}
  });

  await page.getByText("初始日志").waitFor();
  await page.getByText("离开前日志").waitFor();
  assert.equal(snapshots, 1);
  assert.deepEqual(streamCursors, ["c1"]);

  await page.getByRole("link", { name: "设置", exact: true }).click();
  await page.waitForTimeout(3400);
  assert.equal(streamCursors.length, 1);
  assert.equal(snapshots, 1);

  await page.getByRole("link", { name: "日志", exact: true }).click();
  await page.getByText("离开期间日志").waitFor();
  assert.equal(snapshots, 1);
  assert.deepEqual(streamCursors, ["c1", "c2"]);
  const logText = await page.getByLabel("日志文本").textContent();
  assert.equal(logText.split("离开前日志").length - 1, 1);
  assert.equal(logText.split("初始日志").length - 1, 1);
  assert.equal(logText.split("离开期间日志").length - 1, 1);
});
