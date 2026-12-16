import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "pan123",
  type: "cloud-client",
  label: "123",
  description: "123 网盘客户端。",
  loginMethods: ["qr", "token"],
  credentialTypes: ["token"],
  shareHosts: [
    "123pan.com",
    "123pan.cn",
    "123684.com",
    "123865.com",
    "yun.123pan.com"
  ],
  shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
  capabilities: {
    shareLink: true,
    magnet: false,
    ed2k: false,
    subtitleOffline: false,
    strm: false
  },
  mark: "123",
  accent: "#1f9d55"
};

const API_BASE = "https://yun.123pan.com/b/api";
const AUTH_CODES = new Set([401, 20101]);
const BIGINT_ID_FIELDS =
  /"(FileId|fileId|ShareId|shareId|file_id|parent_file_id|task_id|resource_id|id)"\s*:\s*(\d{16,})/g;
const NUMERIC_ID_PLACEHOLDER = "\u0000pan123-numeric-id:";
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
    return JSON.parse(
      text.replace(BIGINT_ID_FIELDS, '"$1":"$2"')
    );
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
    auth: init.auth ?? { mode: "bearer" }
  });
  return {
    ...result,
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
    auth: init.auth
  });
  return {
    ...result,
    payload: parseJson(result.text)
  };
}

function signPath(path) {
  const table = "adefghlmyijnopkqrstubcvwsz";
  const random = String(Math.round(1e7 * Math.random()));
  const nowMs = Date.now();
  const timestamp = String(Math.floor(nowMs / 1000));
  const cst = new Date(nowMs + 8 * 3600 * 1000);
  const pad2 = (value) => String(value).padStart(2, "0");
  const nowStr = `${cst.getUTCFullYear()}${pad2(cst.getUTCMonth() + 1)}${pad2(
    cst.getUTCDate()
  )}${pad2(cst.getUTCHours())}${pad2(cst.getUTCMinutes())}`;
  const mapped = Buffer.from(
    [...nowStr].map((ch) => table.charCodeAt(ch.charCodeAt(0) - 48))
  );
  const timeSign = String(crc32(mapped));
  const data = [timestamp, random, path, "web", "3", timeSign].join("|");
  return {
    k: timeSign,
    v: [timestamp, random, String(crc32(Buffer.from(data)))].join("-")
  };
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    let value = (crc ^ byte) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }
    crc = (crc >>> 8) ^ value;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function signed(context, accountId, path, init, shareRequest = false) {
  return signedRequest(
    (url, requestInit) =>
      accountJson(context, accountId, url, requestInit),
    path,
    init,
    shareRequest
  );
}

async function signedLogin(context, sessionId, path, init, shareRequest = false) {
  return signedRequest(
    (url, requestInit) =>
      loginJson(context, sessionId, url, requestInit),
    path,
    init,
    shareRequest
  );
}

async function signedRequest(request, path, init, shareRequest) {
  const url = new URL(API_BASE + path);
  for (const [key, value] of Object.entries(init.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const signature = signPath(url.pathname);
  url.searchParams.set(signature.k, signature.v);
  const result = await request(url.toString(), {
    method: init.method,
    headers: {
      platform: "web",
      "app-version": "3",
      "content-type": "application/json;charset=UTF-8",
      origin: "https://yun.123pan.com",
      referer: "https://yun.123pan.com/",
      "user-agent": "Mozilla/5.0"
    },
    body:
      init.rawBody !== undefined
        ? init.rawBody
        : init.body !== undefined
          ? JSON.stringify(init.body)
          : undefined
  });
  const payload = result.payload;
  if (!payload) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `123 返回结构无法解析（HTTP ${result.status}）。`
    );
  }
  if (result.status === 429) {
    fail("RATE_LIMITED", "123 接口触发限流，请稍后重试。");
  }
  const code = numberOrNull(payload.code);
  if (code !== null && AUTH_CODES.has(code)) {
    fail("CLOUD_CLIENT_AUTH_EXPIRED", "123 登录已失效，请重新登录。");
  }
  if (code === null) {
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `123 返回缺少状态码（HTTP ${result.status}）。`
    );
  }
  if (code !== 0) {
    const message = stringOf(payload.message || payload.msg);
    if (shareRequest) {
      fail("SHARE_INVALID", message || "123 分享不可访问。");
    }
    fail(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      message || "123 接口返回错误。"
    );
  }
  return payload;
}

async function listFiles(request, parentId, pageSize) {
  const limit = Math.max(1, Math.min(100, Number(pageSize) || 100));
  const output = [];
  let next = "0";
  for (let guard = 0; guard < 100; guard += 1) {
    const payload = await request("/file/list/new", {
      method: "GET",
      query: {
        driveId: "0",
        limit: String(limit),
        next,
        orderBy: "file_id",
        orderDirection: "desc",
        parentFileId: stringOf(parentId) || "0",
        trashed: "false",
        Page: "1"
      }
    });
    const data = asRecord(payload.data);
    const items = Array.isArray(data.InfoList) ? data.InfoList : [];
    for (const item of items) {
      const file = normalizeFile(item, parentId);
      if (file) {
        output.push(file);
      }
    }
    if (isStopCursor(data.Next)) {
      return output;
    }
    next = String(data.Next);
  }
  fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 目录分页超过安全上限。");
}

async function listAllFiles(request, parentId) {
  const collected = [];
  const queue = [
    { id: stringOf(parentId) || "0", prefix: "" }
  ];
  while (queue.length > 0) {
    const current = queue.shift();
    const files = await listFiles(request, current.id);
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

async function ensureFolderPath(request, path) {
  let parentId = "0";
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    const children = await listFiles(request, parentId);
    const existing = children.find(
      (file) => file.isDirectory && file.name === segment
    );
    if (existing) {
      parentId = existing.fid;
      continue;
    }
    const payload = await request("/file/upload_request", {
      method: "POST",
      body: {
        driveId: 0,
        etag: "",
        fileName: segment,
        parentFileId: parentId,
        size: 0,
        type: 1
      }
    });
    const data = asRecord(payload.data);
    const info = asRecord(data.Info);
    const fileId =
      stringOf(info.FileId) || stringOf(data.FileId);
    if (!fileId) {
      fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 创建目录失败。");
    }
    parentId = fileId;
  }
  return parentId;
}

async function resolveFolderPath(request, path) {
  let parentId = "0";
  for (const segment of String(path ?? "").split("/").filter(Boolean)) {
    const children = await listFiles(request, parentId);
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

async function getShareInfo(request, shareUrl, passcode) {
  const parsed = parseShareLink(shareUrl);
  const accessCode = stringOf(passcode || parsed.passcode);
  const files = await listShareDir(
    request,
    parsed.pwdId,
    accessCode,
    "0"
  );
  return {
    cloudClientId: "pan123",
    title: "",
    files,
    shareId: parsed.pwdId,
    accessToken: null,
    accessCode: accessCode || null
  };
}

async function listShareDir(request, shareKey, sharePwd, parentFileId) {
  const output = [];
  let next = "0";
  for (let guard = 0; guard < 100; guard += 1) {
    const payload = await request(
      "/share/get",
      {
        method: "GET",
        query: {
          ShareKey: shareKey,
          SharePwd: sharePwd,
          parentFileId,
          Page: "1",
          limit: "100",
          next,
          orderBy: "file_name",
          orderDirection: "asc",
          event: "homeListFile"
        }
      },
      true
    );
    const data = asRecord(payload.data);
    const items = Array.isArray(data.InfoList) ? data.InfoList : [];
    for (const item of items) {
      const file = normalizeFile(item, parentFileId);
      if (file) {
        output.push({
          ...file,
          etag: stringOf(asRecord(item).Etag || asRecord(item).etag)
        });
      }
    }
    if (isStopCursor(data.Next)) {
      return output;
    }
    next = String(data.Next);
  }
  fail("SHARE_INVALID", "123 分享目录过大，无法完整列出。");
}

async function saveShare(request, share, targetFolderId, files) {
  if (!share || share.cloudClientId !== "pan123") {
    fail("SHARE_INVALID", "123 账号只能转存 123 分享。");
  }
  const selected = Array.isArray(files) ? files : share.files;
  if (!Array.isArray(selected) || selected.length === 0) {
    fail("SHARE_INVALID", "分享中没有可转存的文件。");
  }
  await request("/file/copy/async", {
    method: "POST",
    body: {
      share_key: share.shareId,
      share_pwd: share.accessCode ?? "",
      current_level: 1,
      event: "transfer",
      file_list: selected.map((file) => ({
        file_id: file.fid,
        file_name: file.name,
        etag: file.etag ?? "",
        size: file.size,
        parent_file_id: targetFolderId,
        drive_id: 0,
        type: file.isDirectory ? 1 : 0
      }))
    }
  });
  return { taskId: null, savedFolderName: null };
}

async function getQuota(request) {
  const payload = await request("/user/info", { method: "GET" });
  const data = asRecord(payload.data);
  const total = numberOrNull(data.SpacePermanent);
  const used = numberOrNull(data.SpaceUsed);
  return {
    total,
    used,
    free:
      total !== null && used !== null ? Math.max(0, total - used) : null,
    displayName:
      stringOf(data.Nickname || data.nickname || data.NickName) || null,
    externalAccountId:
      stringOf(data.UserId || data.userId || data.Uid || data.uid) || null
  };
}

async function verifyLogin(context, sessionId, displayName) {
  const request = (path, init, shareRequest) =>
    signedLogin(context, sessionId, path, init, shareRequest);
  await listFiles(request, "0", 1);
  const quota = await getQuota(request);
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "pan123",
      externalAccountId: quota.externalAccountId ?? undefined,
      displayName: displayName?.trim() || quota.displayName || null,
      quotaTotal: quota.total,
      quotaUsed: quota.used
    }
  );
  return { accountId: completed.accountId };
}

async function handleRequest(context, accountId, action, payload) {
  const request = (path, init, shareRequest) =>
    signed(context, accountId, path, init, shareRequest);
  switch (action) {
    case "listFiles":
      return listFiles(request, payload?.parentId, payload?.pageSize);
    case "listAllFiles":
      return listAllFiles(request, payload?.parentId);
    case "resolveFolderPath":
      return resolveFolderPath(request, payload?.path);
    case "ensureFolderPath":
      return ensureFolderPath(request, payload?.path);
    case "getShareInfo":
      return getShareInfo(
        request,
        payload?.shareUrl,
        payload?.passcode
      );
    case "saveShare":
      return saveShare(
        request,
        payload?.share,
        payload?.targetFolderId,
        payload?.files
      );
    case "moveFiles":
      await request("/file/mod_pid", {
        method: "POST",
        body: {
          fileIdList: (payload?.fileIds ?? []).map((fileId) => ({
            FileId: fileId
          })),
          parentFileId: payload?.targetFolderId,
          event: "fileMove"
        }
      });
      return null;
    case "renameFile":
      await request("/file/rename", {
        method: "POST",
        body: {
          FileId: payload?.fileId,
          fileName: payload?.name,
          driveId: 0,
          duplicate: 0,
          event: "fileRename"
        }
      });
      return null;
    case "deleteFiles":
      return deleteFiles(request, payload?.fileIds ?? []);
    case "getStreamSource":
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "123 暂不支持 STRM 播放。");
    case "getQuota":
      return getQuota(request);
    case "validate":
      await listFiles(request, "0", 1);
      return getQuota(request);
    default:
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "123 插件不支持该操作。");
  }
}

async function deleteFiles(request, fileIds) {
  if (fileIds.length === 0) {
    return null;
  }
  const payload = await request("/file/trash", {
    method: "POST",
    rawBody: rawJsonWithNumericIds(
      {
        driveId: 0,
        event: "intoRecycle",
        operation: true,
        fileTrashInfoList: fileIds.map((fileId) => ({
          FileId: numericIdPlaceholder(fileId),
          Type: 0
        }))
      },
      fileIds
    )
  });
  const data = asRecord(payload.data);
  const echoed = new Set(
    (Array.isArray(data.InfoList) ? data.InfoList : [])
      .map((item) => stringOf(asRecord(item).FileId))
      .filter(Boolean)
  );
  const missing = fileIds.filter((fileId) => !echoed.has(fileId));
  if (missing.length > 0) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 删除接口未确认全部文件。");
  }
  return null;
}

async function qrStart(context) {
  const session = await context.host.call("cloudAccounts.login.start", {
    capabilityId: "pan123",
    credentialType: "token"
  });
  const sessionId = session.sessionId;
  const result = await loginJson(
    context,
    sessionId,
    "https://login.123pan.com/api/user/qr-code/generate",
    {
      method: "GET",
      headers: loginHeaders()
    }
  );
  const payload = asRecord(result.payload);
  const data = asRecord(payload.data);
  const uniID = stringOf(data.uniID);
  const baseUrl = stringOf(data.url);
  if (numberOrNull(payload.code) !== 0 || !uniID || !baseUrl) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 未返回登录二维码。");
  }
  await context.host.call("cloudAccounts.login.state.set", {
    sessionId,
    state: { uniID, createdAt: Date.now() }
  });
  return {
    sessionId,
    url: `${baseUrl}?env=production&uniID=${uniID}&source=123pan&type=login`,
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
  const uniID = stringOf(state?.uniID);
  if (!uniID) {
    return { status: "expired" };
  }
  const result = await loginJson(
    context,
    sessionId,
    `https://login.123pan.com/api/user/qr-code/result?uniID=${encodeURIComponent(
      uniID
    )}`,
    {
      method: "GET",
      headers: loginHeaders()
    }
  );
  const payload = asRecord(result.payload);
  const data = asRecord(payload.data);
  const token = stringOf(data.token);
  if (token) {
    await context.host.call("cloudAccounts.login.credential.set", {
      sessionId,
      credential: token
    });
    const completed = await verifyLogin(context, sessionId, null);
    return { status: "success", accountId: completed.accountId };
  }
  if (data.loginStatus === undefined || data.loginStatus === null) {
    return {
      status: numberOrNull(payload.code) !== 0 ? "expired" : "pending"
    };
  }
  switch (numberOrNull(data.loginStatus)) {
    case 0:
      return { status: "pending" };
    case 1:
      return { status: "scanned" };
    case 2:
    case 4:
      await context.host.call("cloudAccounts.login.state.set", {
        sessionId,
        state: null
      });
      return { status: "expired" };
    case 3:
      return { status: "pending" };
    default:
      return { status: "pending" };
  }
}

function loginHeaders() {
  return {
    "content-type": "application/json;charset=UTF-8",
    platform: "web",
    "app-version": "3",
    origin: "https://login.123pan.com",
    referer: "https://login.123pan.com/",
    "user-agent": "Mozilla/5.0"
  };
}

function normalizeFile(raw, parentId) {
  const item = asRecord(raw);
  const fid = stringOf(item.FileId || item.fileId);
  if (!fid) {
    return null;
  }
  return {
    fid,
    name: stringOf(item.FileName || item.fileName),
    isDirectory: numberOrNull(item.Type || item.type) === 1,
    size: numberOrNull(item.Size || item.size) ?? 0,
    parentId: stringOf(parentId) || "0",
    updatedAt:
      numberOrNull(
        item.UpdateAt || item.updateAt || item.CreateAt || item.createAt
      ) ?? 0
  };
}

function parseShareLink(shareUrl) {
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    fail("SHARE_INVALID", "分享链接格式不正确。");
  }
  const hosts = [
    "123pan.com",
    "123pan.cn",
    "123684.com",
    "123865.com",
    "yun.123pan.com"
  ];
  if (
    !hosts.some(
      (host) =>
        url.hostname === host || url.hostname.endsWith(`.${host}`)
    )
  ) {
    fail("SHARE_INVALID", "不是 123 分享链接。");
  }
  const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    fail("SHARE_INVALID", "123 分享链接无效。");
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

function numericIdPlaceholder(id) {
  if (!/^(?:0|[1-9]\d*)$/.test(id)) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 文件 ID 不是有效数字。");
  }
  return `${NUMERIC_ID_PLACEHOLDER}${id}`;
}

function rawJsonWithNumericIds(body, ids) {
  let raw = JSON.stringify(body);
  for (const id of ids) {
    raw = raw
      .split(JSON.stringify(numericIdPlaceholder(id)))
      .join(id);
  }
  return raw;
}

function isStopCursor(value) {
  if (value === null || value === undefined) {
    return true;
  }
  const text = String(value).trim();
  return text === "" || text === "-1" || text === "0";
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
      error instanceof Error ? error.message : "123 插件执行失败。";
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
        pluginId: "pan123",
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
          title: "123 网盘",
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
              emptyText: "还没有 123 网盘账号。"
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
