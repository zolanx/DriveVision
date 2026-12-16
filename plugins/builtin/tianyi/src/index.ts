import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "tianyi",
  type: "cloud-client",
  label: "天翼",
  description: "天翼云盘客户端。",
  loginMethods: ["qr", "sson"],
  credentialTypes: ["sson"],
  shareHosts: ["cloud.189.cn"],
  shareUrlPatterns: ["^/t/[A-Za-z0-9_-]+"],
  credentialHints: {
    sson: {
      label: "天翼 SSON",
      placeholder: "粘贴 SSON 或登录后的 Cookie",
      help: "从 cloud.189.cn 登录态中复制 SSON 值；也支持带 SSON= 的 Cookie 片段。"
    }
  },
  capabilities: {
    shareLink: true,
    magnet: false,
    ed2k: false,
    subtitleOffline: false,
    strm: false
  },
  mark: "翼",
  accent: "#4f9cf9"
};

const WEB_BASE = "https://cloud.189.cn";
const API_BASE = "https://api.cloud.189.cn";
const AUTH_BASE = "https://open.e.189.cn";
const ROOT_FOLDER_ID = "-11";
const APP_ID = "8025431004";
const CLIENT_TYPE_PC = "TELEPC";
const CLIENT_VERSION = "6.2";
const CHANNEL_ID = "web_cloud.189.cn";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36";
const BIGINT_ID_FIELDS =
  /"(id|fileId|shareId|taskId|targetFolderId|parentId|pId|shareDirFileId)"\s*:\s*(\d{16,})/g;
const SESSION_AUTH = {
  mode: "custom",
  query: { sessionKey: "sessionKey" }
};
const SSON_COOKIE_AUTH = {
  mode: "custom",
  cookies: { SSON: { fallback: true } }
};
const NO_AUTH = { mode: "custom" };
const COOKIE_AUTH = { mode: "cookie" };
class CloudError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new CloudError(code, message);
}

function parseJson(text) {
  try {
    return JSON.parse(String(text).replace(BIGINT_ID_FIELDS, '"$1":"$2"'));
  } catch {
    return null;
  }
}

function headersObject(headers) {
  if (!headers) {
    return undefined;
  }
  if (headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  return { ...headers };
}

async function hostRequest(context, method, params, timeoutMs = 30_000) {
  const result = await context.host.call(method, params, { timeoutMs });
  return {
    status: Number(result?.status) || 500,
    headers: new Headers(result?.headers ?? {}),
    text: String(result?.body ?? "")
  };
}

async function accountJson(context, accountId, url, init = {}) {
  const result = await hostRequest(context, "cloudAccounts.request", {
    accountId,
    url,
    method: init.method ?? "GET",
    headers: headersObject(init.headers),
    body: typeof init.body === "string" ? init.body : undefined,
    auth: init.auth ?? SESSION_AUTH
  });
  return {
    ...result,
    ok: result.status >= 200 && result.status < 300,
    payload: parseJson(result.text)
  };
}

async function loginJson(context, sessionId, url, init = {}) {
  const result = await hostRequest(context, "cloudAccounts.login.request", {
    sessionId,
    url,
    method: init.method ?? "GET",
    headers: headersObject(init.headers),
    body: typeof init.body === "string" ? init.body : undefined,
    auth: init.auth,
    followRedirects: init.followRedirects
  });
  return {
    ...result,
    ok: result.status >= 200 && result.status < 300,
    payload: parseJson(result.text)
  };
}

async function listFiles(context, accountId, parentId, pageSize) {
  const folderId =
    parentId === "0" || parentId === "root"
      ? ROOT_FOLDER_ID
      : stringOf(parentId) || ROOT_FOLDER_ID;
  const data = await webGet(context, accountId, "/api/open/file/listFiles.action", [
    ["folderId", folderId],
    ["mediaType", "0"],
    ["orderBy", "lastOpTime"],
    ["descending", "true"],
    ["pageNum", "1"],
    ["pageSize", String(Math.max(1, Number(pageSize) || 1000))],
    ["iconOption", "0"]
  ]);
  return mergeListing(data.fileListAO, folderId);
}

async function listAllFiles(context, accountId, parentId) {
  const collected = [];
  const queue = [
    {
      id:
        parentId === "0" || parentId === "root"
          ? ROOT_FOLDER_ID
          : stringOf(parentId) || ROOT_FOLDER_ID,
      prefix: ""
    }
  ];
  while (queue.length > 0) {
    const current = queue.shift();
    const files = await listFiles(context, accountId, current.id);
    for (const file of files) {
      const path = current.prefix
        ? `${current.prefix}/${file.name}`
        : file.name;
      collected.push({ ...file, path });
    }
    for (const file of files) {
      if (file.isDirectory) {
        queue.push({
          id: file.fid,
          prefix: current.prefix
            ? `${current.prefix}/${file.name}`
            : file.name
        });
      }
    }
  }
  return collected;
}

async function ensureFolderPath(context, accountId, path) {
  let parentId = ROOT_FOLDER_ID;
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    const children = await listFiles(context, accountId, parentId);
    const existing = children.find(
      (file) => file.isDirectory && file.name === segment
    );
    if (existing) {
      parentId = existing.fid;
      continue;
    }
    const data = await webPost(
      context,
      accountId,
      "/api/open/file/createFolder.action",
      {
        parentFolderId: parentId,
        folderName: segment
      }
    );
    const fileId = stringOf(data.id || data.fileId);
    if (!fileId) {
      fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼创建目录失败。");
    }
    parentId = fileId;
  }
  return parentId;
}

async function resolveFolderPath(context, accountId, path) {
  let parentId = ROOT_FOLDER_ID;
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    const children = await listFiles(context, accountId, parentId);
    const existing = children.find(
      (file) => file.isDirectory && file.name === segment
    );
    if (!existing) {
      return null;
    }
    parentId = existing.fid;
  }
  return parentId;
}

async function getShareInfo(context, accountId, shareUrl, passcode) {
  const parsed = parseShareLink(shareUrl);
  const accessCode = stringOf(passcode || parsed.passcode);
  const info = await webGet(
    context,
    accountId,
    "/api/open/share/getShareInfoByCodeV2.action",
    [["shareCode", parsed.pwdId]],
    true
  );
  const shareId = stringOf(info.shareId);
  const fileId = stringOf(info.fileId);
  const shareMode = stringOf(info.shareMode) || "1";
  if (!shareId || !fileId) {
    fail("SHARE_INVALID", "天翼分享链接无效或已失效。");
  }
  const state = { shareId, fileId, shareMode };
  const files = await listShareDir(context, accountId, state, accessCode);
  return {
    cloudClientId: "tianyi",
    title: "",
    files,
    shareId: parsed.pwdId,
    accessToken: JSON.stringify(state),
    accessCode: accessCode || null
  };
}

async function listShareDir(context, accountId, state, accessCode) {
  const data = await webGet(
    context,
    accountId,
    "/api/open/share/listShareDir.action",
    [
      ["shareId", state.shareId],
      ["fileId", state.fileId],
      ["isFolder", "true"],
      ["shareMode", state.shareMode],
      ["accessCode", accessCode],
      ["orderBy", "lastOpTime"],
      ["descending", "true"],
      ["pageNum", "1"],
      ["pageSize", "1000"],
      ["iconOption", "0"]
    ],
    true
  );
  const files = mergeListing(data.fileListAO, state.fileId);
  const rawFiles = Array.isArray(data.fileListAO?.fileList)
    ? data.fileListAO.fileList
    : [];
  const md5ById = new Map();
  for (const item of rawFiles) {
    const record = asRecord(item);
    const id = stringOf(record.id);
    const md5 = stringOf(record.md5);
    if (id && md5) {
      md5ById.set(id, md5);
    }
  }
  return files.map((file) => {
    const md5 = md5ById.get(file.fid);
    return md5 ? { ...file, md5 } : file;
  });
}

async function saveShare(context, accountId, share, targetFolderId, files) {
  if (!share || share.cloudClientId !== "tianyi") {
    fail("SHARE_INVALID", "天翼账号只能转存天翼分享。");
  }
  const state = parseShareState(share.accessToken);
  if (!state) {
    fail("SHARE_INVALID", "天翼分享状态已失效，请重新解析。");
  }
  const selected = Array.isArray(files) ? files : share.files;
  if (!Array.isArray(selected) || selected.length === 0) {
    fail("SHARE_INVALID", "分享中没有可转存的文件。");
  }
  const taskInfos = selected.map((file) => ({
    fileId: file.fid,
    fileName: file.name,
    isFolder: file.isDirectory ? 1 : 0,
    ...(file.md5 ? { md5: file.md5 } : {})
  }));
  const created = await webPost(
    context,
    accountId,
    "/api/open/batch/createBatchTask.action",
    {
      type: "SHARE_SAVE",
      taskInfos: JSON.stringify(taskInfos),
      targetFolderId,
      shareId: state.shareId
    },
    true
  );
  const taskId = stringOf(created.taskId);
  if (!taskId) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼转存任务未返回 taskId。");
  }
  await pollShareTask(context, accountId, taskId, targetFolderId);
  return { taskId, savedFolderName: null };
}

async function pollShareTask(context, accountId, taskId, targetFolderId) {
  for (let index = 0; index < 60; index += 1) {
    const data = await webPost(
      context,
      accountId,
      "/api/open/batch/checkBatchTask.action",
      { type: "SHARE_SAVE", taskId }
    );
    const status = numberOrNull(data.taskStatus);
    if (status === 4) {
      const failed = numberOrNull(data.failedCount) ?? 0;
      if (failed > 0) {
        fail(
          "CLOUD_CLIENT_UPSTREAM_ERROR",
          `天翼转存有 ${failed} 个文件失败或被拦截。`
        );
      }
      return;
    }
    if (status === 2) {
      const conflict = await webPost(
        context,
        accountId,
        "/api/open/batch/getConflictTaskInfo.action",
        { taskId, type: "SHARE_SAVE" }
      );
      const taskInfos = (
        Array.isArray(conflict.taskInfos) ? conflict.taskInfos : []
      )
        .map((item) => asRecord(item))
        .map((item) => ({ ...item, dealWay: 1, isConflict: 1 }));
      await webPost(
        context,
        accountId,
        "/api/open/batch/manageBatchTask.action",
        {
          taskId,
          type: "SHARE_SAVE",
          targetFolderId:
            stringOf(conflict.targetFolderId) || targetFolderId,
          taskInfos: JSON.stringify(taskInfos)
        }
      );
    }
    await sleep(2_000);
  }
  fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼转存任务轮询超时。");
}

async function getQuota(context, accountId) {
  const data = await webGet(
    context,
    accountId,
    "/api/open/user/getUserInfo.action",
    []
  );
  const total = numberOrNull(data.capacity);
  const available = numberOrNull(data.available);
  return {
    total,
    used:
      total !== null && available !== null ? total - available : null,
    free: available,
    displayName: stringOf(data.loginName || data.nickName) || null,
    externalAccountId: stringOf(data.loginName) || null
  };
}

async function handleRequest(context, accountId, action, payload) {
  switch (action) {
    case "listFiles":
      return listFiles(
        context,
        accountId,
        payload?.parentId,
        payload?.pageSize
      );
    case "listAllFiles":
      return listAllFiles(context, accountId, payload?.parentId);
    case "resolveFolderPath":
      return resolveFolderPath(context, accountId, payload?.path);
    case "ensureFolderPath":
      return ensureFolderPath(context, accountId, payload?.path);
    case "getShareInfo":
      return getShareInfo(
        context,
        accountId,
        payload?.shareUrl,
        payload?.passcode
      );
    case "saveShare":
      return saveShare(
        context,
        accountId,
        payload?.share,
        payload?.targetFolderId,
        payload?.files
      );
    case "moveFiles": {
      const entries = (payload?.fileIds ?? []).map((fileId) => ({
        fileId,
        isFolder: payload?.isFolderByFileId?.[fileId] ? 1 : 0
      }));
      const created = await webPost(
        context,
        accountId,
        "/api/open/batch/createBatchTask.action",
        {
          type: "MOVE",
          taskInfos: JSON.stringify(entries),
          targetFolderId: payload?.targetFolderId
        }
      );
      await pollGenericTask(
        context,
        accountId,
        stringOf(created.taskId),
        "MOVE"
      );
      return null;
    }
    case "renameFile":
      await webPost(
        context,
        accountId,
        "/api/open/file/renameFile.action",
        {
          fileId: payload?.fileId,
          destFileName: payload?.name
        }
      );
      return null;
    case "deleteFiles": {
      const entries = (payload?.fileIds ?? []).map((fileId) => ({
        fileId,
        isFolder: payload?.isFolderByFileId?.[fileId] ? 1 : 0
      }));
      const created = await webPost(
        context,
        accountId,
        "/api/open/batch/createBatchTask.action",
        { type: "DELETE", taskInfos: JSON.stringify(entries) }
      );
      await pollGenericTask(
        context,
        accountId,
        stringOf(created.taskId),
        "DELETE"
      );
      return null;
    }
    case "getStreamSource":
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "天翼暂不支持 STRM 播放。");
    case "getQuota":
      return getQuota(context, accountId);
    case "validate":
      await listFiles(context, accountId, ROOT_FOLDER_ID, 1);
      return getQuota(context, accountId);
    default:
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "天翼插件不支持该操作。");
  }
}

async function pollGenericTask(context, accountId, taskId, type) {
  if (!taskId) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `天翼${type === "MOVE" ? "移动" : "删除"}任务未返回 taskId。`
    );
  }
  for (let index = 0; index < 60; index += 1) {
    const data = await webPost(
      context,
      accountId,
      "/api/open/batch/checkBatchTask.action",
      { type, taskId }
    );
    if (numberOrNull(data.taskStatus) === 4) {
      const failed = numberOrNull(data.failedCount) ?? 0;
      if (failed > 0) {
        fail(
          "CLOUD_CLIENT_UPSTREAM_ERROR",
          `天翼任务有 ${failed} 项失败。`
        );
      }
      return;
    }
    await sleep(1_500);
  }
  fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼任务轮询超时。");
}

async function webGet(
  context,
  accountId,
  path,
  params,
  shareRequest = false,
  retried = false
) {
  const query = new URLSearchParams(params ?? []);
  query.set("noCach", nextNoCach());
  return unwrap(
    context,
    accountId,
    await accountJson(
      context,
      accountId,
      `${WEB_BASE}${path}?${query.toString()}`,
      {
        method: "GET",
        headers: webHeaders()
      }
    ),
    path,
    () =>
      webGet(context, accountId, path, params, shareRequest, true),
    shareRequest,
    retried
  );
}

async function webPost(
  context,
  accountId,
  path,
  form,
  shareRequest = false,
  retried = false
) {
  const query = new URLSearchParams();
  query.set("noCach", nextNoCach());
  return unwrap(
    context,
    accountId,
    await accountJson(
      context,
      accountId,
      `${WEB_BASE}${path}?${query.toString()}`,
      {
        method: "POST",
        headers: {
          ...webHeaders(),
          "content-type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams(form ?? {}).toString()
      }
    ),
    path,
    () =>
      webPost(context, accountId, path, form, shareRequest, true),
    shareRequest,
    retried
  );
}

async function unwrap(
  context,
  accountId,
  result,
  path,
  retry,
  shareRequest,
  retried
) {
  const payload = result.payload;
  if (payload === null) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `天翼返回结构无法解析（HTTP ${result.status}）。`
    );
  }
  const code = payload.res_code ?? payload.errorCode;
  const message = stringOf(payload.res_message || payload.errorMsg);
  if (isSessionDead(code, message)) {
    if (retried) {
      fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼登录已失效，请重新登录。");
    }
    await renewSession(context, accountId);
    return retry();
  }
  if (result.status === 429) {
    fail("RATE_LIMITED", "天翼接口触发限流，请稍后重试。");
  }
  if (
    result.status >= 400 &&
    (code === undefined || code === null)
  ) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      message || `天翼返回 HTTP ${result.status}。`
    );
  }
  if (code !== 0 && code !== undefined && code !== null && code !== "0") {
    if (shareRequest) {
      fail("SHARE_INVALID", message || "天翼分享不可访问。");
    }
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      message || "天翼接口返回错误。"
    );
  }
  return payload;
}

async function renewSession(context, accountId) {
  if (await tryExchangeAccessToken(context, accountId)) {
    return;
  }
  if (await tryRefreshAccessToken(context, accountId)) {
    if (await tryExchangeAccessToken(context, accountId)) {
      return;
    }
  }
  fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼登录已失效，请重新登录。");
}

async function tryExchangeAccessToken(context, accountId) {
  try {
    const query = new URLSearchParams({
      appId: APP_ID,
      clientType: CLIENT_TYPE_PC,
      version: CLIENT_VERSION,
      channelId: CHANNEL_ID,
      rand: String(Date.now()),
      accessToken: ""
    });
    const result = await accountJson(
      context,
      accountId,
      `${API_BASE}/getSessionForPC.action?${query.toString()}`,
      {
        method: "POST",
        headers: { accept: "application/json;charset=UTF-8" },
        auth: {
          mode: "custom",
          query: { accessToken: "accessToken" }
        }
      }
    );
    const sessionKey = stringOf(result.payload?.sessionKey);
    if (!result.ok || !sessionKey) {
      return false;
    }
    await updateCredential(context, accountId, sessionCredential(result.payload));
    return true;
  } catch {
    return false;
  }
}

async function tryRefreshAccessToken(context, accountId) {
  try {
    const body = new URLSearchParams({
      clientId: APP_ID,
      refreshToken: "",
      grantType: "refresh_token",
      format: "json"
    }).toString();
    const result = await accountJson(
      context,
      accountId,
      `${AUTH_BASE}/api/oauth2/refreshToken.do`,
      {
        method: "POST",
        headers: {
          "user-agent": USER_AGENT,
          accept: "application/json;charset=UTF-8",
          "content-type": "application/x-www-form-urlencoded"
        },
        body,
        auth: {
          mode: "custom",
          body: { refreshToken: { field: "refreshToken" } }
        }
      }
    );
    const accessToken = stringOf(result.payload?.accessToken);
    if (!result.ok || !accessToken) {
      return false;
    }
    const refreshToken = stringOf(result.payload?.refreshToken);
    await updateCredential(context, accountId, {
      accessToken,
      ...(refreshToken ? { refreshToken } : {})
    });
    return true;
  } catch {
    return false;
  }
}

async function updateCredential(context, accountId, fields) {
  if (!fields || Object.keys(fields).length === 0) {
    return;
  }
  await context.host.call("cloudAccounts.updateCredential", {
    accountId,
    fields
  });
}

function sessionCredential(payload) {
  const fields = {};
  for (const key of [
    "sessionKey",
    "sessionSecret",
    "accessToken",
    "refreshToken",
    "familySessionKey",
    "loginName"
  ]) {
    const value = stringOf(payload?.[key]);
    if (value) {
      fields[key] = value;
    }
  }
  return fields;
}

async function qrStart(context) {
  const session = await context.host.call("cloudAccounts.login.start", {
    capabilityId: "tianyi",
    credentialType: "sson"
  });
  const sessionId = session.sessionId;
  const params = await initLoginParams(context, sessionId, COOKIE_AUTH);
  const { ok, payload } = await loginJson(
    context,
    sessionId,
    `${AUTH_BASE}/api/logbox/oauth2/getUUID.do`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ appId: APP_ID }).toString(),
      auth: COOKIE_AUTH
    }
  );
  const uuid = stringOf(payload?.uuid);
  if (!ok || !uuid) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼未返回登录二维码。");
  }
  await context.host.call("cloudAccounts.login.state.set", {
    sessionId,
    state: {
      uuid,
      encryuuid: stringOf(payload?.encryuuid),
      paramId: params.paramId,
      reqId: params.reqId,
      lt: params.lt,
      createdAt: Date.now()
    }
  });
  return {
    sessionId,
    url: uuid,
    expiresAt: session.expiresAt,
    client: null
  };
}

async function qrPoll(context, sessionId) {
  const stored = await context.host.call(
    "cloudAccounts.login.state.get",
    { sessionId }
  );
  const state = stored?.state;
  if (!state || typeof state.uuid !== "string") {
    return { status: "expired" };
  }
  const { payload } = await loginJson(
    context,
    sessionId,
    `${AUTH_BASE}/api/logbox/oauth2/qrcodeLoginState.do`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        referer: AUTH_BASE,
        reqid: state.reqId,
        lt: state.lt
      },
      body: new URLSearchParams({
        appId: APP_ID,
        clientType: "10020",
        returnUrl:
          "https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html",
        paramId: state.paramId,
        uuid: state.uuid,
        encryuuid: state.encryuuid,
        date: formatDate(new Date()),
        timeStamp: String(Date.now())
      }).toString(),
      auth: COOKIE_AUTH
    }
  );
  if (!payload) {
    return { status: "pending" };
  }
  const status = numberOrNull(payload.status);
  if (status === 0) {
    const redirectUrl = stringOf(payload.redirectUrl);
    if (redirectUrl) {
      const credential = await exchangeSession(
        context,
        sessionId,
        redirectUrl,
        COOKIE_AUTH
      );
      const completed = await completeLogin(
        context,
        sessionId,
        credential,
        null
      );
      return { status: "success", accountId: completed.accountId };
    }
  }
  if (status === -11002) {
    return { status: "scanned" };
  }
  if (status === -11001) {
    await context.host.call("cloudAccounts.login.state.set", {
      sessionId,
      state: null
    });
    return { status: "expired" };
  }
  return { status: "pending" };
}

async function verifyLogin(context, sessionId, displayName) {
  const params = await initLoginParams(context, sessionId, NO_AUTH);
  const query = new URLSearchParams({
    appId: APP_ID,
    clientType: "10020",
    paramId: params.paramId,
    returnUrl:
      "https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html",
    timeStamp: String(Date.now())
  });
  const result = await loginJson(
    context,
    sessionId,
    `${AUTH_BASE}/api/logbox/oauth2/loginBySsoCooike.do?${query.toString()}`,
    {
      method: "GET",
      headers: {
        referer: AUTH_BASE,
        reqid: params.reqId,
        lt: params.lt
      },
      auth: SSON_COOKIE_AUTH
    }
  );
  const redirectUrl = extractSsoRedirect(result);
  if (!redirectUrl) {
    fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼 SSON 已失效，请重新获取。");
  }
  const credential = await exchangeSession(
    context,
    sessionId,
    redirectUrl,
    NO_AUTH
  );
  return completeLogin(context, sessionId, credential, displayName);
}

async function exchangeSession(context, sessionId, redirectUrl, auth) {
  const query = new URLSearchParams({
    clientType: CLIENT_TYPE_PC,
    version: CLIENT_VERSION,
    channelId: CHANNEL_ID,
    rand: String(Date.now()),
    redirectURL: redirectUrl
  });
  const result = await loginJson(
    context,
    sessionId,
    `${API_BASE}/getSessionForPC.action?${query.toString()}`,
    {
      method: "POST",
      headers: { accept: "application/json;charset=UTF-8" },
      auth
    }
  );
  const sessionKey = stringOf(result.payload?.sessionKey);
  if (!result.ok || !sessionKey) {
    fail(
      "CLOUD_CLIENT_AUTH_EXPIRED",
      "天翼登录会话交换失败，请重新登录。"
    );
  }
  const credential = sessionCredential(result.payload);
  credential.sessionKey = sessionKey;
  return credential;
}

async function completeLogin(context, sessionId, credential, displayName) {
  const loginName = stringOf(credential.loginName);
  const externalAccountId =
    loginName ||
    parseJwtSubject(credential.accessToken) ||
    `credential:${hashString(credential.sessionKey)}`;
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "tianyi",
      externalAccountId,
      displayName: displayName?.trim() || loginName || null,
      credential: JSON.stringify(credential)
    }
  );
  return { accountId: completed.accountId };
}

async function initLoginParams(context, sessionId, auth) {
  const query = new URLSearchParams({
    appId: APP_ID,
    clientType: "10020",
    returnURL:
      "https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html",
    timeStamp: String(Date.now())
  });
  const response = await loginJson(
    context,
    sessionId,
    `${WEB_BASE}/api/portal/unifyLoginForPC.action?${query.toString()}`,
    {
      method: "GET",
      auth,
      followRedirects: true
    }
  );
  const lt = /lt = "(.+?)"/.exec(response.text)?.[1] ?? "";
  const paramId = /paramId = "(.+?)"/.exec(response.text)?.[1] ?? "";
  const reqId = /reqId = "(.+?)"/.exec(response.text)?.[1] ?? "";
  if (!lt || !paramId || !reqId) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼登录页初始化失败。");
  }
  return { lt, paramId, reqId };
}

function extractSsoRedirect(result) {
  const location = result.headers.get("location");
  if (location) {
    return location;
  }
  const payload = result.payload;
  const value = stringOf(
    payload?.toUrl || payload?.redirectUrl || payload?.redirect
  );
  if (value) {
    return value;
  }
  return /toUrl['"]?\s*[:=]\s*['"]([^'"]+)['"]/.exec(result.text)?.[1] ?? "";
}

function mergeListing(raw, parentId) {
  const data = asRecord(raw);
  const folders = Array.isArray(data.folderList) ? data.folderList : [];
  const files = Array.isArray(data.fileList) ? data.fileList : [];
  const output = [];
  for (const item of folders) {
    const file = normalizeItem(item, true, parentId);
    if (file) {
      output.push(file);
    }
  }
  for (const item of files) {
    const file = normalizeItem(item, false, parentId);
    if (file) {
      output.push(file);
    }
  }
  return output;
}

function normalizeItem(raw, isDirectory, parentId) {
  const item = asRecord(raw);
  const fid = stringOf(item.id || item.fileId);
  if (!fid) {
    return null;
  }
  return {
    fid,
    name: stringOf(item.name || item.fileName),
    isDirectory,
    size: isDirectory ? 0 : numberOrNull(item.size) ?? 0,
    parentId,
    updatedAt:
      numberOrNull(
        item.lastOpTime ?? item.updateDate ?? item.createDate
      ) ?? 0
  };
}

function parseShareState(value) {
  if (!value) {
    return null;
  }
  try {
    const parsed = JSON.parse(value);
    const shareId = stringOf(parsed.shareId);
    const fileId = stringOf(parsed.fileId);
    if (!shareId || !fileId) {
      return null;
    }
    return {
      shareId,
      fileId,
      shareMode: stringOf(parsed.shareMode) || "1"
    };
  } catch {
    return null;
  }
}

function parseShareLink(shareUrl) {
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    fail("SHARE_INVALID", "分享链接格式不正确。");
  }
  if (
    url.hostname !== "cloud.189.cn" &&
    !url.hostname.endsWith(".cloud.189.cn")
  ) {
    fail("SHARE_INVALID", "不是天翼分享链接。");
  }
  const match = url.pathname.match(/\/t\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    fail("SHARE_INVALID", "天翼分享链接无效。");
  }
  return {
    pwdId: match[1],
    passcode:
      url.searchParams.get("pwd") ||
      url.searchParams.get("code") ||
      url.searchParams.get("accessCode") ||
      url.searchParams.get("passcode") ||
      ""
  };
}

function isSessionDead(code, message) {
  if (code === "InvalidSessionKey") {
    return true;
  }
  return /userSessionBO is null|InvalidSessionKey|会话失效|sessionKey invalid|check ip error/i.test(
    message
  );
}

function webHeaders() {
  return {
    "user-agent": USER_AGENT,
    accept: "application/json;charset=UTF-8",
    referer: `${WEB_BASE}/web/main/`
  };
}

let noCachSeq = 0;
function nextNoCach() {
  noCachSeq += 1;
  return `${Date.now()}-${noCachSeq}`;
}

function formatDate(date) {
  const pad2 = (value) => String(value).padStart(2, "0");
  const pad3 = (value) => String(value).padStart(3, "0");
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
  );
}

function parseJwtSubject(token) {
  const segment = String(token ?? "").split(".")[1];
  if (!segment) {
    return null;
  }
  try {
    const payload = JSON.parse(
      Buffer.from(segment, "base64url").toString("utf8")
    );
    return stringOf(payload.uid || payload.sub || payload.userId) || null;
  } catch {
    return null;
  }
}

function hashString(value) {
  let hash = 2166136261;
  const source = String(value ?? "");
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

async function guarded(handler) {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof PluginSdkError) {
      const hostCode =
        error.data && typeof error.data === "object" && "code" in error.data
          ? error.data.code
          : null;
      if (
        hostCode === "CLOUD_CLIENT_ACCOUNT_MISMATCH" ||
        hostCode === "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE"
      ) {
        throw error;
      }
    }
    if (error instanceof CloudError) {
      throw new PluginSdkError(-32000, error.message, {
        code: error.code
      });
    }
    const message =
      error instanceof Error ? error.message : "天翼插件执行失败。";
    throw new PluginSdkError(-32000, message, {
      code: "CLOUD_CLIENT_UPSTREAM_ERROR"
    });
  }
}

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params, request, context) => {
      await context.host.call("capabilities.replaceAll", {
        capabilities: [CAPABILITY]
      });
      return {
        pluginId: "tianyi",
        manifest: params?.manifest ?? null
      };
    },
    "plugin.dataView": async (params, request, context) => {
      const [accountResult, fileResult] = await Promise.all([
        context.host.call("cloudAccounts.list", {}),
        context.host.call("cloudFiles.list", { limit: 50 })
      ]);
      const accounts = Array.isArray(accountResult?.accounts)
        ? accountResult.accounts
        : [];
      const files = Array.isArray(fileResult?.files) ? fileResult.files : [];
      return {
        data: {
          title: "天翼云盘",
          generatedAt: new Date().toISOString(),
          summary: [
            { label: "账号", value: accounts.length },
            { label: "关联文件", value: files.length }
          ],
          sections: [
            {
              title: "网盘账号",
              columns: [
                { key: "name", label: "账号" },
                { key: "status", label: "状态" },
                { key: "quota", label: "容量" }
              ],
              rows: accounts.map((account) => ({
                name: account.displayName,
                status: account.status === "connected" ? "可用" : "不可用",
                quota:
                  formatBytes(account.quotaUsed) +
                  " / " +
                  formatBytes(account.quotaTotal)
              })),
              emptyText: "还没有天翼云盘账号。"
            },
            {
              title: "关联媒体文件",
              columns: [
                { key: "title", label: "媒体" },
                { key: "path", label: "文件" },
                { key: "state", label: "状态" }
              ],
              rows: files.map((file) => ({
                title: file.mediaTitle,
                path: file.remotePath,
                state: file.state === "present" ? "存在" : "缺失"
              })),
              emptyText: "还没有关联的媒体库文件。"
            }
          ]
        },
        actions: []
      };
    },
    "cloudClient.login.start": async (params, request, context) =>
      guarded(() => qrStart(context)),
    "cloudClient.login.poll": async (params, request, context) =>
      guarded(() => qrPoll(context, params?.sessionId)),
    "cloudClient.login.verify": async (params, request, context) =>
      guarded(() =>
        verifyLogin(context, params?.sessionId, params?.displayName)
      ),
    "cloudClient.request": async (params, request, context) =>
      guarded(() =>
        handleRequest(
          context,
          params?.accountId,
          params?.action,
          params?.payload
        )
      )
  }
});

server.start();

function formatBytes(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    return "—";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = number;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function stringOf(value) {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function numberOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asRecord(value) {
  return typeof value === "object" && value !== null ? value : {};
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
