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

async function openPage(t, path, responses) {
  const page = await browser.newPage();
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
