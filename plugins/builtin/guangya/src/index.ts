import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "guangya",
  type: "cloud-client",
  label: "光鸭",
  description: "光鸭网盘客户端。",
  loginMethods: ["qr", "token"],
  credentialTypes: ["token"],
  shareHosts: ["guangyapan.com"],
  shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
  credentialHints: {
    token: {
      label: "光鸭 Token",
      placeholder: "粘贴光鸭访问 Token 或登录 JSON",
      help: "支持纯访问 Token，也支持包含 accessToken、refreshToken、deviceId 的 JSON。"
    }
  },
  capabilities: {
    shareLink: true,
    magnet: false,
    ed2k: false,
    subtitleOffline: false,
    strm: false
  },
  mark: "鸭",
  accent: "#f2c94c"
};

const AUTH_HOST = "https://account.guangyapan.com";
const API_HOST = "https://api.guangyapan.com";
const CLIENT_ID = "aMe-8VSlkrbQXpUR";
const TOKEN_AUTH = {
  mode: "custom",
  bearer: { field: "accessToken", fallback: true }
};

class CloudError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new CloudError(code, message);
}

function deviceIdFor(token) {
  let hash = 2166136261;
  const source = `drivevision-guangya:${token}`;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash).toString(16).padStart(8, "0").repeat(4).slice(0, 32);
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

async function hostRequest(context, method, params, timeoutMs = 25_000) {
  const result = await context.host.call(method, params, { timeoutMs });
  const headers = new Headers(result?.headers ?? {});
  return {
    response: new Response(result?.body ?? "", {
      status: Number(result?.status) || 500,
      headers
    }),
    text: String(result?.body ?? "")
  };
}

async function loginJson(context, sessionId, url, init = {}) {
  const result = await hostRequest(
    context,
    "cloudAccounts.login.request",
    {
      sessionId,
      url,
      method: init.method ?? "GET",
      headers: headersObject(init.headers),
      body: typeof init.body === "string" ? init.body : undefined,
      auth: init.auth
    }
  );
  const text = result.text;
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { response: result.response, payload: asRecord(payload) };
}

async function accountJson(context, accountId, url, init = {}) {
  const headers = {
    ...headersObject(init.headers),
    did: deviceIdFor(`account:${accountId}`)
  };
  const result = await hostRequest(
    context,
    "cloudAccounts.request",
    {
      accountId,
      url,
      method: init.method ?? "GET",
      headers,
      body: typeof init.body === "string" ? init.body : undefined,
      auth: init.auth ?? TOKEN_AUTH
    }
  );
  const text = result.text;
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { response: result.response, payload: asRecord(payload) };
}

async function refreshTokens(context, accountId) {
  const { response, payload } = await accountJson(
    context,
    accountId,
    `${AUTH_HOST}/v1/auth/token`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: "__refresh_token__"
      }),
      auth: {
        mode: "custom",
        body: { refresh_token: { field: "refreshToken" } }
      }
    }
  );
  const accessToken = stringOf(payload.access_token || payload.accessToken);
  if (!response.ok || !accessToken) {
    fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。");
  }
  const fields = { accessToken };
  const refreshToken = stringOf(
    payload.refresh_token || payload.refreshToken
  );
  if (refreshToken) {
    fields.refreshToken = refreshToken;
  }
  await context.host.call("cloudAccounts.updateCredential", {
    accountId,
    fields
  });
}

async function api(context, accountId, path, body, options = {}) {
  const call = async () => {
    const result = await accountJson(
      context,
      accountId,
      `${API_HOST}${path}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          dt: "4"
        },
        body: JSON.stringify(body ?? {})
      }
    );
    const code = numberOrNull(result.payload.code);
    if (
      result.response.status === 401 ||
      [110, 117, 118].includes(code)
    ) {
      return { authExpired: true, ...result };
    }
    return { authExpired: false, ...result };
  };
  let result = await call();
  if (result.authExpired) {
    await refreshTokens(context, accountId);
    result = await call();
  }
  if (result.authExpired) {
    fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。");
  }
  if (result.response.status === 429) {
    fail("RATE_LIMITED", "光鸭接口触发限流，请稍后重试。");
  }
  const message = stringOf(result.payload.msg || result.payload.message);
  const code = numberOrNull(result.payload.code);
  const success =
    (code === null || code === 0) &&
    (message === "" || message.toLowerCase() === "success");
  if (!success) {
    if (options.shareRequest) {
      fail("SHARE_INVALID", message || "光鸭分享不可访问。");
    }
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      message || `光鸭返回 HTTP ${result.response.status}。`
    );
  }
  return result.payload.data === undefined
    ? result.payload
    : result.payload.data;
}

async function listFiles(context, accountId, parentId, pageSize) {
  const folderId =
    parentId === "0" || parentId === "root" ? "" : stringOf(parentId);
  const size = Math.max(1, Math.min(100, Number(pageSize) || 100));
  const output = [];
  let page = 0;
  while (true) {
    const data = await api(
      context,
      accountId,
      "/userres/v1/file/get_file_list",
      {
        parentId: folderId,
        page,
        pageSize: size,
        orderBy: 3,
        sortType: 1,
        fileTypes: []
      }
    );
    const list = Array.isArray(data.list) ? data.list : [];
    for (const item of list) {
      const file = normalizeFile(item, folderId);
      if (file) {
        output.push(file);
      }
    }
    if (list.length < size) {
      return output;
    }
    page += 1;
  }
}

async function listAllFiles(context, accountId, parentId) {
  const collected = [];
  const queue = [
    {
      id:
        parentId === "0" || parentId === "root"
          ? ""
          : stringOf(parentId),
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
  let parentId = "";
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    const children = await listFiles(context, accountId, parentId);
    const existing = children.find(
      (file) => file.isDirectory && file.name === segment
    );
    if (existing) {
      parentId = existing.fid;
      continue;
    }
    const data = await api(
      context,
      accountId,
      "/nd.bizuserres.s/v1/file/create_dir",
      { parentId, dirName: segment }
    );
    const fileId = stringOf(data.fileId || data.id);
    if (!fileId) {
      fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭创建目录失败。");
    }
    parentId = fileId;
  }
  return parentId;
}

async function resolveFolderPath(context, accountId, path) {
  let parentId = "";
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
  const tokenData = await api(
    context,
    accountId,
    "/userres/v1/get_share_access_token",
    { shareId: parsed.pwdId, code: accessCode },
    { shareRequest: true }
  );
  const accessToken = stringOf(
    tokenData.accessToken || tokenData.access_token
  );
  if (!accessToken) {
    fail("SHARE_INVALID", "光鸭分享访问令牌缺失。");
  }
  const files = await listShareFiles(
    context,
    accountId,
    accessToken,
    ""
  );
  return {
    cloudClientId: "guangya",
    title: "",
    files,
    shareId: parsed.pwdId,
    accessToken,
    accessCode: accessCode || null
  };
}

async function listShareFiles(context, accountId, accessToken, parentId) {
  const output = [];
  let cursor;
  for (let page = 0; page < 50; page += 1) {
    const data = await api(
      context,
      accountId,
      "/userres/v1/get_share_page_files_list",
      {
        pageSize: 100,
        accessToken,
        orderBy: 0,
        sortType: 0,
        parentId,
        ...(cursor === undefined ? {} : { cursor })
      },
      { shareRequest: true }
    );
    const list = Array.isArray(data.list) ? data.list : [];
    for (const item of list) {
      const file = normalizeFile(item, parentId);
      if (file) {
        output.push(file);
      }
    }
    const next = numberOrNull(data.cursor);
    if (
      list.length === 0 ||
      next === null ||
      next <= 0 ||
      next === cursor ||
      data.hasMore === false
    ) {
      return output;
    }
    cursor = next;
  }
  fail("SHARE_INVALID", "光鸭分享目录过大，无法完整列出。");
}

async function saveShare(context, accountId, share, targetFolderId, files) {
  if (!share || share.cloudClientId !== "guangya") {
    fail("SHARE_INVALID", "光鸭账号只能转存光鸭分享。");
  }
  const selected = Array.isArray(files) ? files : share.files;
  if (!Array.isArray(selected) || selected.length === 0) {
    fail("SHARE_INVALID", "分享中没有可转存的文件。");
  }
  const data = await api(
    context,
    accountId,
    "/userres/v1/restore_share",
    {
      accessToken: share.accessToken,
      fileIds: selected.map((file) => file.fid),
      parentId: targetFolderId
    },
    { shareRequest: true }
  );
  const taskId = stringOf(data.taskId || data.task_id) || null;
  if (taskId) {
    await waitTask(context, accountId, taskId);
  }
  return { taskId, savedFolderName: null };
}

async function waitTask(context, accountId, taskId) {
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    const data = await api(
      context,
      accountId,
      "/userres/v1/get_task_status",
      { taskId }
    );
    const status = numberOrNull(data.status);
    if (status === 2) {
      return;
    }
    if (status !== null && status !== 1) {
      fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭任务执行失败。");
    }
    await sleep(1_000);
  }
  fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭任务轮询超时。");
}

async function getQuota(context, accountId) {
  const data = await api(context, accountId, "/assets/v1/get_assets", {});
  const total = numberOrNull(data.totalSpaceSize || data.totalSpace);
  const used = numberOrNull(data.usedSpaceSize || data.usedSpace);
  const me = await accountJson(
    context,
    accountId,
    `${AUTH_HOST}/v1/user/me`
  );
  const subject =
    me.response.ok ? stringOf(me.payload.sub) || null : null;
  return {
    total,
    used,
    free:
      total !== null && used !== null ? Math.max(0, total - used) : null,
    displayName: null,
    externalAccountId: subject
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
    case "moveFiles":
      await api(
        context,
        accountId,
        "/nd.bizuserres.s/v1/file/move_file",
        {
          fileIds: payload?.fileIds ?? [],
          parentId: payload?.targetFolderId
        }
      );
      return null;
    case "renameFile":
      await api(
        context,
        accountId,
        "/nd.bizuserres.s/v1/file/rename",
        { fileId: payload?.fileId, newName: payload?.name }
      );
      return null;
    case "deleteFiles":
      await api(
        context,
        accountId,
        "/nd.bizuserres.s/v1/file/delete_file",
        { fileIds: payload?.fileIds ?? [] }
      );
      return null;
    case "getStreamSource":
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "光鸭暂不支持 STRM 播放。");
    case "getQuota":
      return getQuota(context, accountId);
    case "validate":
      await listFiles(context, accountId, "", 1);
      return getQuota(context, accountId);
    default:
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "光鸭插件不支持该操作。");
  }
}

async function qrStart(context) {
  const session = await context.host.call("cloudAccounts.login.start", {
    capabilityId: "guangya",
    credentialType: "token"
  });
  const sessionId = session.sessionId;
  const { response, payload } = await loginJson(
    context,
    sessionId,
    `${AUTH_HOST}/v1/auth/device/code`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLIENT_ID })
    }
  );
  const deviceCode = stringOf(payload.device_code);
  const url = stringOf(payload.verification_url);
  if (!response.ok || !deviceCode || !url) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      stringOf(payload.error_description || payload.error) ||
        "光鸭未返回登录二维码。"
    );
  }
  await context.host.call("cloudAccounts.login.state.set", {
    sessionId,
    state: {
      deviceCode,
      deviceId: globalThis.crypto.randomUUID().replace(/-/g, ""),
      createdAt: Date.now()
    }
  });
  return {
    sessionId,
    url,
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
  if (!state || typeof state.deviceCode !== "string") {
    return { status: "expired" };
  }
  const { response, payload } = await loginJson(
    context,
    sessionId,
    `${AUTH_HOST}/v1/auth/token`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: state.deviceCode
      })
    }
  );
  if (response.ok) {
    const accessToken = stringOf(payload.access_token);
    const refreshToken = stringOf(payload.refresh_token);
    if (!accessToken || !refreshToken) {
      fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭登录未返回完整令牌。");
    }
    const externalAccountId =
      parseJwtSubject(accessToken) || `device:${state.deviceId}`;
    const completed = await context.host.call(
      "cloudAccounts.login.complete",
      {
        sessionId,
        capabilityId: "guangya",
        externalAccountId,
        displayName: null,
        credential: JSON.stringify({
          accessToken,
          refreshToken,
          deviceId: state.deviceId
        })
      }
    );
    return { status: "success", accountId: completed.accountId };
  }
  const error = stringOf(payload.error);
  if (error === "authorization_pending" || error === "slow_down") {
    return { status: "pending" };
  }
  if (error === "expired_token" || error === "access_denied") {
    await context.host.call("cloudAccounts.login.state.set", {
      sessionId,
      state: null
    });
    return { status: "expired" };
  }
  fail(
    "CLOUD_CLIENT_UPSTREAM_ERROR",
    stringOf(payload.error_description) || "光鸭扫码登录失败。"
  );
}

async function verifyLogin(context, sessionId, displayName) {
  const me = await loginJson(
    context,
    sessionId,
    `${AUTH_HOST}/v1/user/me`,
    {
      headers: {
        did: deviceIdFor(`login:${sessionId}`)
      },
      auth: {
        mode: "bearer",
        field: "accessToken",
        fallback: true
      }
    }
  );
  const subject = stringOf(me.payload.sub);
  if (!me.response.ok || !subject) {
    fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录信息已失效，请重新登录。");
  }
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "guangya",
      externalAccountId: subject,
      displayName: displayName || null
    }
  );
  return { accountId: completed.accountId };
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
      error instanceof Error ? error.message : "光鸭插件执行失败。";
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
        pluginId: "guangya",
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
          title: "光鸭网盘",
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
              emptyText: "还没有光鸭网盘账号。"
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

function parseShareLink(shareUrl) {
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    fail("SHARE_INVALID", "分享链接格式不正确。");
  }
  if (
    url.hostname !== "guangyapan.com" &&
    !url.hostname.endsWith(".guangyapan.com")
  ) {
    fail("SHARE_INVALID", "不是光鸭分享链接。");
  }
  const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    fail("SHARE_INVALID", "光鸭分享链接无效。");
  }
  return {
    pwdId: match[1],
    passcode:
      url.searchParams.get("pwd") ||
      url.searchParams.get("password") ||
      url.searchParams.get("code") ||
      url.searchParams.get("passcode") ||
      ""
  };
}

function normalizeFile(raw, parentId) {
  const item = asRecord(raw);
  const fid = stringOf(item.fileId);
  if (!fid) {
    return null;
  }
  return {
    fid,
    name: stringOf(item.fileName),
    isDirectory: numberOrNull(item.resType) === 2,
    size: numberOrNull(item.fileSize) ?? 0,
    parentId: stringOf(item.parentId) || parentId,
    updatedAt: numberOrNull(item.updatedAt || item.updateTime) ?? 0
  };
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
    return stringOf(payload.sub || payload.uid || payload.userId) || null;
  } catch {
    return null;
  }
}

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
