import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

class CloudError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class AppError extends CloudError {}

function fail(code, message) {
  throw new AppError(code, message);
}

const CAPABILITY = {
  id: "pan115",
  type: "cloud-client",
  label: "115",
  description: "115 网盘客户端。",
  loginMethods: ["qr"],
  credentialTypes: ["cookie"],
  shareHosts: ["115.com", "115cdn.com", "anxia.com"],
  shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
  qrClients: [
    { id: "alipaymini", label: "支付宝小程序（推荐）" },
    { id: "wechatmini", label: "微信小程序" },
    { id: "ios", label: "iOS客户端" },
    { id: "android", label: "安卓客户端" },
    { id: "harmony", label: "鸿蒙客户端" },
    { id: "115ipad", label: "iPad客户端" },
    { id: "tv", label: "电视端" },
    { id: "web", label: "网页端（不推荐）" }
  ],
  credentialHints: {
    cookie: {
      label: "115 Cookie",
      placeholder: "粘贴包含 UID、CID、SEID 的完整 Cookie",
      help: "扫码登录后会自动保存；手动粘贴时需包含 UID、CID、SEID。"
    }
  },
  capabilities: {
    shareLink: true,
    magnet: true,
    ed2k: false,
    subtitleOffline: true,
    strm: false
  },
  mark: "115",
  accent: "#2f9cf4"
};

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

async function accountRequest(context, accountId, url, init = {}) {
  return hostRequest(context, "cloudAccounts.request", {
    accountId,
    url,
    method: init.method ?? "GET",
    headers: headersObject(init.headers),
    body: typeof init.body === "string" ? init.body : undefined,
    auth: { mode: "cookie" }
  });
}

async function loginRequest(context, sessionId, url, init = {}) {
  const timeoutMs = Number(init.timeoutMs) || undefined;
  return hostRequest(
    context,
    "cloudAccounts.login.request",
    {
      sessionId,
      url,
      method: init.method ?? "GET",
      headers: headersObject(init.headers),
      body: typeof init.body === "string" ? init.body : undefined,
      auth: { mode: "cookie" },
      ...(timeoutMs ? { timeoutMs } : {})
    },
    timeoutMs ? timeoutMs + 5_000 : undefined
  );
}

function hostFetch(context, kind, id) {
  return async (input, init = {}) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init.headers ?? {});
    headers.delete("cookie");
    const result =
      kind === "account"
        ? await accountRequest(context, id, url, {
            method: init.method,
            headers,
            body: init.body
          })
        : await loginRequest(context, id, url, {
            method: init.method,
            headers,
            body: init.body,
            timeoutMs: init.timeoutMs
          });
    return new Response(result.text, {
      status: result.status,
      headers: result.headers
    });
  };
}

function parseShareLink(shareUrl) {
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    fail("SHARE_INVALID", "分享链接格式不正确。");
  }
  const hostname = url.hostname.toLowerCase();
  const allowed = ["115.com", "115cdn.com", "anxia.com"].some(
    (host) => hostname === host || hostname.endsWith(`.${host}`)
  );
  if (!allowed) {
    fail("SHARE_INVALID", "不是 115 分享链接。");
  }
  const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    fail("SHARE_INVALID", "115 分享链接无效。");
  }
  return {
    pwdId: match[1],
    passcode:
      url.searchParams.get("pwd") ||
      url.searchParams.get("code") ||
      url.searchParams.get("passcode") ||
      ""
  };
}

const WEB_API_BASE = "https://webapi.115.com";
const USER_API_BASE = "https://my.115.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_PAGE_SIZE = 1_150;
const SHARE_PAGE_SIZE = 1_500;
const RISK_CONTROL_COOLDOWN_MS = 1_800_000;
const QRCODE_API_BASE = "https://qrcodeapi.115.com";
const QRCODE_USER_AGENT = "Mozilla/5.0 115Browser/27.0.5.7";
const accountLimiters = new Map<string, AsyncSemaphore>();
const accountCooldowns = new Map<string, number>();

export const PAN115_QR_CLIENTS = [
  { id: "alipaymini", label: "支付宝小程序（推荐）" },
  { id: "wechatmini", label: "微信小程序" },
  { id: "ios", label: "iOS客户端" },
  { id: "android", label: "安卓客户端" },
  { id: "harmony", label: "鸿蒙客户端" },
  { id: "115ipad", label: "iPad客户端" },
  { id: "tv", label: "电视端" },
  { id: "web", label: "网页端（不推荐）" }
] as const;

export type Pan115QrClient = (typeof PAN115_QR_CLIENTS)[number]["id"];

export interface Pan115QrSession {
  uid: string;
  time: string;
  sign: string;
  client: Pan115QrClient;
}

export type Pan115QrPoll =
  | { status: "pending" }
  | { status: "scanned" }
  | { status: "expired" }
  | { status: "success"; cookie: string };

interface Pan115Envelope<T> {
  state?: boolean | number;
  errno?: number | string;
  errNo?: number | string;
  errcode?: number | string;
  errCode?: number | string;
  code?: number | string;
  error?: string;
  msg?: string;
  message?: string;
  data?: T;
  [key: string]: unknown;
}

interface Pan115FileRaw {
  fid?: string | number;
  cid?: string | number;
  pid?: string | number;
  n?: string;
  file_name?: string;
  s?: string | number;
  fs?: string | number;
  t?: string | number;
  te?: string | number;
  tp?: string | number;
  fc?: string | number;
  sha?: string;
  pc?: string;
}

interface Pan115ShareRaw {
  shareinfo?: {
    share_title?: string;
    receive_code?: string;
  };
  count?: string | number;
  list?: Pan115FileRaw[];
}

interface Pan115ShareMetaRaw {
  receive_code?: string;
}

interface Pan115UserRaw {
  user_id?: string | number;
  uid?: string | number;
  user_name?: string;
  nick_name?: string;
  uname?: string;
}

interface Pan115SpaceSize {
  size?: string | number;
}

interface Pan115IndexInfoRaw {
  space_info?: {
    all_total?: Pan115SpaceSize | string | number;
    all_remain?: Pan115SpaceSize | string | number;
    all_use?: Pan115SpaceSize | string | number;
  };
  all_total?: Pan115SpaceSize | string | number;
  all_remain?: Pan115SpaceSize | string | number;
  all_use?: Pan115SpaceSize | string | number;
}

export interface Pan115ClientOptions {
  fetchImpl: typeof fetch;
  accountKey?: string;
  webApiBaseUrl?: string;
  userApiBaseUrl?: string;
}

export class Pan115Client implements CloudDriveAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly accountKey: string;
  private readonly webApiBaseUrl: string;
  private readonly userApiBaseUrl: string;

  constructor(options: Pan115ClientOptions) {
    this.fetchImpl = options.fetchImpl;
    this.accountKey = options.accountKey ?? "115-account";
    this.webApiBaseUrl = options.webApiBaseUrl ?? WEB_API_BASE;
    this.userApiBaseUrl = options.userApiBaseUrl ?? USER_API_BASE;
  }

  async listFiles(parentId = "0", pageSize = 100): Promise<CloudFile[]> {
    const limit = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(pageSize)));
    const output: CloudFile[] = [];
    let offset = 0;
    while (true) {
      const payload = await this.request<Pan115FileRaw[]>(
        `${this.webApiBaseUrl}/files`,
        {
          query: {
            aid: "1",
            cid: parentId || "0",
            offset: String(offset),
            limit: String(limit),
            show_dir: "1",
            snap: "0",
            natsort: "0",
            record_open_time: "1",
            format: "json",
            fc_mix: "0"
          }
        }
      );
      const items = Array.isArray(payload.data) ? payload.data : [];
      output.push(...items.map(normalizeFile));
      offset += items.length;
      const count = numberValue(payload.count);
      if (items.length === 0 || (count !== null && offset >= count)) {
        break;
      }
      if (count === null && items.length < limit) {
        break;
      }
    }
    return output;
  }

  async listAllFiles(parentId = "0"): Promise<CloudFile[]> {
    const collected: CloudFile[] = [];
    const queue: Array<{ id: string; prefix: string }> = [
      { id: parentId, prefix: "" }
    ];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }
      const files = await this.listFiles(current.id);
      for (const file of files) {
        const path = current.prefix
          ? `${current.prefix}/${file.name}`
          : file.name;
        collected.push({ ...file, path });
        if (file.isDirectory) {
          queue.push({ id: file.fid, prefix: path });
        }
      }
    }
    return collected;
  }

  async resolveFolderPath(path: string): Promise<string | null> {
    const segments = path.split("/").filter(Boolean);
    let parentId = "0";
    for (const segment of segments) {
      const children = await this.listFiles(parentId);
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

  async ensureFolderPath(path: string): Promise<string> {
    const segments = path.split("/").filter(Boolean);
    let parentId = "0";
    for (const segment of segments) {
      const children = await this.listFiles(parentId);
      const existing = children.find(
        (file) => file.isDirectory && file.name === segment
      );
      if (existing) {
        parentId = existing.fid;
        continue;
      }
      const created = await this.request<{ cid?: string | number }>(
        `${this.webApiBaseUrl}/files/add`,
        {
          method: "POST",
          form: {
            pid: parentId,
            cname: segment
          }
        }
      );
      const createdId =
        stringValue(created.cid) ??
        stringValue(
          isRecord(created.data) ? created.data.cid : undefined
        );
      if (!createdId) {
        throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "115 创建目录失败。");
      }
      parentId = createdId;
    }
    return parentId;
  }

  async getShareInfo(
    shareUrl: string,
    password?: string | null
  ): Promise<CloudShareInfo> {
    const parsed = parseShareLink("pan115", shareUrl);
    const shareCode = parsed.pwdId;
    let receiveCode = password?.trim() || parsed.passcode || "";
    let autoFillAttempted = false;
    const files: CloudShareFile[] = [];
    let title = "";
    let offset = 0;
    while (true) {
      let payload: Pan115Envelope<Pan115ShareRaw>;
      try {
        payload = await this.request<Pan115ShareRaw>(
          `${this.webApiBaseUrl}/share/snap`,
          {
            query: {
              share_code: shareCode,
              receive_code: receiveCode,
              cid: "0",
              limit: String(SHARE_PAGE_SIZE),
              offset: String(offset),
              asc: "0",
              format: "json"
            },
            referer: buildShareReferer(shareCode, receiveCode)
          }
        );
      } catch (error) {
        if (!receiveCode && !autoFillAttempted && isMissingReceiveCode(error)) {
          autoFillAttempted = true;
          const recoveredCode = await this.getOwnShareReceiveCode(shareCode);
          if (recoveredCode) {
            receiveCode = recoveredCode;
            continue;
          }
        }
        throw error;
      }
      const data = payload.data;
      const items = Array.isArray(data?.list) ? data.list : [];
      title ||= data?.shareinfo?.share_title ?? "";
      receiveCode ||= data?.shareinfo?.receive_code ?? "";
      files.push(
        ...items
          .map(normalizeShareFile)
          .filter((file): file is CloudShareFile => Boolean(file))
      );
      offset += items.length;
      const count = numberValue(data?.count);
      if (items.length === 0 || (count !== null && offset >= count)) {
        break;
      }
      if (count === null && items.length < SHARE_PAGE_SIZE) {
        break;
      }
    }
    if (files.length === 0) {
      throw new AppError("SHARE_INVALID", "分享中没有可转存的文件。");
    }
    return {
      cloudClientId: "pan115",
      title,
      files,
      shareId: shareCode,
      accessToken: null,
      accessCode: receiveCode || null
    };
  }

  private async getOwnShareReceiveCode(shareCode: string): Promise<string | null> {
    try {
      const payload = await this.request<Pan115ShareMetaRaw>(
        `${this.webApiBaseUrl}/share/shareinfo`,
        { query: { share_code: shareCode } }
      );
      return stringValue(payload.data?.receive_code);
    } catch (error) {
      if (error instanceof AppError && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        throw error;
      }
      return null;
    }
  }

  async saveShare(input: {
    share: CloudShareInfo;
    targetFolderId: string;
    files?: CloudShareFile[];
  }): Promise<{ taskId: string | null; savedFolderName: string | null }> {
    if (input.share.cloudClientId !== "pan115") {
      throw new AppError("SHARE_INVALID", "115 账号只能转存 115 分享。");
    }
    const files = input.files ?? input.share.files;
    if (files.length === 0) {
      throw new AppError("SHARE_INVALID", "分享中没有可转存的文件。");
    }
    await this.request(`${this.webApiBaseUrl}/share/receive`, {
      method: "POST",
      form: {
        share_code: input.share.shareId,
        receive_code: input.share.accessCode ?? "",
        file_id: files.map((file) => file.fid).join(","),
        cid: input.targetFolderId,
        is_check: "0"
      },
      referer: buildShareReferer(
        input.share.shareId,
        input.share.accessCode ?? ""
      )
    });
    return { taskId: null, savedFolderName: null };
  }

  async moveFiles(fileIds: string[], targetFolderId: string): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }
    const form: Record<string, string> = { pid: targetFolderId };
    fileIds.forEach((fileId, index) => {
      form[`fid[${index}]`] = fileId;
    });
    await this.request(`${this.webApiBaseUrl}/files/move`, {
      method: "POST",
      form
    });
  }

  async renameFile(fileId: string, name: string): Promise<void> {
    await this.request(`${this.webApiBaseUrl}/files/batch_rename`, {
      method: "POST",
      form: {
        [`files_new_name[${fileId}]`]: name
      }
    });
  }

  async deleteFiles(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }
    const form: Record<string, string> = {};
    fileIds.forEach((fileId, index) => {
      form[`fid[${index}]`] = fileId;
    });
    await this.request(`${this.webApiBaseUrl}/rb/delete`, {
      method: "POST",
      form
    });
  }

  async getStreamSource(_fileId: string): Promise<CloudStreamSource> {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      "115 暂不支持 STRM 播放，请使用夸克或 UC 账号。"
    );
  }

  async getQuota(): Promise<CloudQuota> {
    const quotaPayload = await this.request<Pan115IndexInfoRaw>(
      `${this.webApiBaseUrl}/files/index_info`,
      {
        query: { count_space_nums: "0" }
      }
    );
    let user: Pan115UserRaw | null = null;
    try {
      const userPayload = await this.request<Pan115UserRaw>(
        `${this.userApiBaseUrl}/`,
        {
          query: { ct: "ajax", ac: "nav" }
        }
      );
      user = userPayload.data ?? null;
    } catch (error) {
      if (error instanceof AppError && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        throw error;
      }
    }
    const info = quotaPayload.data ?? {};
    const spaceInfo = info.space_info ?? info;
    const total = sizeValue(spaceInfo.all_total);
    const remain = sizeValue(spaceInfo.all_remain);
    let used = sizeValue(spaceInfo.all_use);
    if (used === null && total !== null && remain !== null) {
      used = Math.max(0, total - remain);
    }
    return {
      total,
      used,
      free:
        remain ??
        (total !== null && used !== null ? Math.max(0, total - used) : null),
      displayName: user
        ? pickString(user, ["user_name", "nick_name", "uname"])
        : null,
      externalAccountId: user
        ? pickString(user, ["user_id", "uid"])
        : null
    };
  }

  async validate(): Promise<CloudQuota> {
    await this.listFiles("0", 1);
    return this.getQuota();
  }

  private async request<T = Record<string, unknown>>(
    url: string,
    init: {
      method?: "GET" | "POST";
      query?: Record<string, string>;
      form?: Record<string, string>;
      referer?: string;
      timeoutMs?: number;
    } = {}
  ): Promise<Pan115Envelope<T>> {
    return accountLimiter(this.accountKey).run(() =>
      this.requestUnlocked<T>(url, init)
    );
  }

  private async requestUnlocked<T = Record<string, unknown>>(
    url: string,
    init: {
      method?: "GET" | "POST";
      query?: Record<string, string>;
      form?: Record<string, string>;
      referer?: string;
      timeoutMs?: number;
    } = {}
  ): Promise<Pan115Envelope<T>> {
    const accountKey = this.accountKey;
    const cooldownUntil = accountCooldowns.get(accountKey) ?? 0;
    const cooldownSeconds = Math.ceil((cooldownUntil - Date.now()) / 1000);
    if (cooldownSeconds > 0) {
      throw new AppError(
        "RATE_LIMITED",
        `115 接口风控冷却中，请 ${cooldownSeconds} 秒后重试。`,
        {
          retryAfterSeconds: cooldownSeconds,
          details: { scope: "upstream", cooldown: true }
        }
      );
    }
    const method = init.method ?? "GET";
    const target = new URL(url);
    for (const [key, value] of Object.entries(init.query ?? {})) {
      target.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      accept: "application/json, text/plain, */*",
      referer: init.referer ?? `${target.origin}/`,
      "user-agent": USER_AGENT
    };
    const body =
      method === "POST" && init.form
        ? new URLSearchParams(init.form).toString()
        : undefined;
    if (body) {
      headers["content-type"] = "application/x-www-form-urlencoded; charset=UTF-8";
    }
    const maxAttempts = method === "GET" ? 3 : 1;
    const timeoutMs = Number(init.timeoutMs) || 25_000;
    let response: Response | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        response = await this.fetchImpl(target, {
          method,
          headers,
          body,
          timeoutMs,
          signal: AbortSignal.timeout(timeoutMs + 5_000)
        });
      } catch (error) {
        if (attempt < maxAttempts) {
          await sleep(1_000 * attempt);
          continue;
        }
        throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法连接 115。", {
          cause: error,
          details: { scope: "upstream" }
        });
      }
      if (
        attempt < maxAttempts &&
        (response.status === 403 ||
          response.status === 429 ||
          response.status >= 500)
      ) {
        await response.body?.cancel().catch(() => undefined);
        await sleep(1_000 * attempt);
        continue;
      }
      break;
    }
    if (!response) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "115 请求失败。");
    }
    if (response.status === 401 || response.status === 407) {
      throw new AppError(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        "115 登录已失效，请重新登录。",
        { details: { status: response.status, scope: "account" } }
      );
    }
    if (
      response.status === 403 ||
      response.status === 405 ||
      response.status === 429
    ) {
      const riskControlled =
        response.status === 403 || response.status === 405;
      if (riskControlled) {
        accountCooldowns.set(
          accountKey,
          Date.now() + RISK_CONTROL_COOLDOWN_MS
        );
      }
      throw new AppError(
        "RATE_LIMITED",
        riskControlled
          ? "115 接口触发风控拦截，请稍后重试。"
          : "115 接口触发限流，请稍后重试。",
        {
          details: { status: response.status, scope: "upstream" },
          ...(riskControlled
            ? { retryAfterSeconds: Math.round(RISK_CONTROL_COOLDOWN_MS / 1000) }
            : {})
        }
      );
    }
    if (!response.ok) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `115 返回 HTTP ${response.status}。`,
        { details: { status: response.status, scope: "upstream" } }
      );
    }
    let payload: Pan115Envelope<T>;
    try {
      payload = (await response.json()) as Pan115Envelope<T>;
    } catch (error) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        "115 返回结构无法解析。",
        { cause: error, details: { scope: "upstream" } }
      );
    }
    if (isFailedEnvelope(payload)) {
      throw mapPan115Error(payload);
    }
    return payload;
  }
}

export class Pan115QrLogin {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch) {
    this.fetchImpl = fetchImpl;
  }

  async start(
    client: Pan115QrClient = "alipaymini"
  ): Promise<{ url: string; session: Pan115QrSession }> {
    const response = await this.request(
      `${QRCODE_API_BASE}/api/1.0/web/1.0/token/`
    );
    const payload = await parseJsonResponse(response, "115 登录二维码获取失败。");
    const data = recordValue(payload.data) ?? payload;
    const uid = stringValue(data.uid);
    const time = stringValue(data.time);
    const sign = stringValue(data.sign);
    if (!uid || !time || !sign) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        "115 未返回完整的二维码参数。"
      );
    }
    return {
      url: `https://115.com/scan/dg-${encodeURIComponent(uid)}`,
      session: { uid, time, sign, client }
    };
  }

  async poll(session: Pan115QrSession): Promise<Pan115QrPoll> {
    const url = new URL(`${QRCODE_API_BASE}/get/status/`);
    url.searchParams.set("uid", session.uid);
    url.searchParams.set("time", session.time);
    url.searchParams.set("sign", session.sign);
    const response = await this.request(url.toString(), { timeoutMs: 40_000 });
    const payload = await parseJsonResponse(
      response,
      "115 扫码状态查询失败。"
    );
    const data = recordValue(payload.data) ?? payload;
    const status = numberValue(data.status);
    if (status === 0) {
      return { status: "pending" };
    }
    if (status === 1) {
      return { status: "scanned" };
    }
    if (status === 2) {
      return {
        status: "success",
        cookie: await this.exchangeLogin(session)
      };
    }
    if (status === -1 || status === -2) {
      return { status: "expired" };
    }
    if (status !== null && status < 0) {
      return { status: "expired" };
    }
    return { status: "pending" };
  }

  private async exchangeLogin(session: Pan115QrSession): Promise<string> {
    let path = session.client as string;
    let userAgent = QRCODE_USER_AGENT;
    if (session.client === "ios") {
      path = "ios";
      userAgent = "UPhone/1.0.0";
    }
    const response = await this.request(
      `${QRCODE_API_BASE}/app/1.0/${encodeURIComponent(path)}/1.0/login/qrcode/`,
      {
        method: "POST",
        body: new URLSearchParams({ account: session.uid }).toString(),
        headers: {
          "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
          "user-agent": userAgent
        }
      }
    );
    const payload = await parseJsonResponse(response, "115 登录确认失败。");
    const data = recordValue(payload.data) ?? payload;
    const rawCookie = data.cookie ?? data.cookies ?? payload.cookie;
    const cookie = normalizeQrCookie(rawCookie, session.uid);
    if (!cookie) {
      throw new AppError(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        "115 未返回有效登录凭据，请重新扫码。"
      );
    }
    return cookie;
  }

  private async request(
    url: string,
    init: {
      method?: "GET" | "POST";
      body?: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {}
  ): Promise<Response> {
    const timeoutMs = Number(init.timeoutMs) || 20_000;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method ?? "GET",
        body: init.body,
        timeoutMs,
        headers: {
          accept: "application/json, text/plain, */*",
          referer: "https://115.com/",
          "user-agent": QRCODE_USER_AGENT,
          ...init.headers
        },
        signal: AbortSignal.timeout(timeoutMs + 5_000)
      });
    } catch (error) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法连接 115 登录服务。", {
        cause: error
      });
    }
    if (!response.ok) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `115 登录服务返回 HTTP ${response.status}。`
      );
    }
    return response;
  }
}

function normalizeFile(raw: Pan115FileRaw): CloudFile {
  const fileId = stringValue(raw.fid);
  const isDirectory = !fileId;
  const fid = fileId ?? stringValue(raw.cid) ?? "";
  return {
    fid,
    name: raw.n ?? raw.file_name ?? "未命名",
    isDirectory,
    size: numberValue(raw.s ?? raw.fs) ?? 0,
    parentId: isDirectory
      ? stringValue(raw.pid) ?? "0"
      : stringValue(raw.cid) ?? stringValue(raw.pid) ?? "0",
    updatedAt: parseUpdatedAt(raw.te ?? raw.t ?? raw.tp)
  };
}

function normalizeShareFile(raw: Pan115FileRaw): CloudShareFile | null {
  const fid = stringValue(raw.fid) ?? stringValue(raw.cid);
  if (!fid) {
    return null;
  }
  return {
    fid,
    name: raw.n ?? raw.file_name ?? "未命名",
    isDirectory: numberValue(raw.fc) === 0,
    size: numberValue(raw.s ?? raw.fs) ?? 0,
    parentId: stringValue(raw.pid) ?? stringValue(raw.cid) ?? "0",
    updatedAt: parseUpdatedAt(raw.te ?? raw.t ?? raw.tp)
  };
}

function isFailedEnvelope(payload: Pan115Envelope<unknown>): boolean {
  if (payload.state === false || payload.state === 0) {
    return true;
  }
  const errno = upstreamCode(payload);
  return errno !== null && errno !== 0;
}

function mapPan115Error(payload: Pan115Envelope<unknown>): AppError {
  const code = upstreamCode(payload);
  const message =
    stringValue(payload.error) ??
    stringValue(payload.msg) ??
    stringValue(payload.message) ??
    "115 接口返回错误。";
  const details = code === null ? undefined : { upstreamCode: code };
  if (
    code !== null &&
    [99, 911, 990001, 40101004, 40101017, 40101032].includes(code)
  ) {
    return new AppError(
      "CLOUD_CLIENT_AUTH_EXPIRED",
      "115 登录已失效，请重新登录。",
      { details }
    );
  }
  if (
    (code !== null &&
      [4100008, 4100009, 4100010, 4100026].includes(code)) ||
    /分享.*(不存在|失效|删除|取消)|接收码|密码.*错误/i.test(message)
  ) {
    const shareMessage =
      code === 4100008
        ? "分享需要提取码或提取码错误。"
        : "分享链接已失效或提取码错误。";
    return new AppError("SHARE_INVALID", shareMessage, { details });
  }
  if (
    (code !== null && [91005].includes(code)) ||
    /空间不足|容量不足|存储空间/i.test(message)
  ) {
    return new AppError("QUOTA_EXCEEDED", "115 账号空间不足。", { details });
  }
  if (
    (code !== null &&
      [4100030, 51012, 590075, 990005, 990009, 990019].includes(code)) ||
    /频繁|稍候|限流|风控|正在处理/i.test(message)
  ) {
    return new AppError("RATE_LIMITED", "115 接口繁忙，请稍后重试。", {
      details
    });
  }
  return new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", message, { details });
}

function upstreamCode(payload: Pan115Envelope<unknown>): number | null {
  return numberValue(
    payload.errno ??
      payload.errNo ??
      payload.errcode ??
      payload.errCode ??
      payload.code
  );
}

function buildShareReferer(shareCode: string, receiveCode: string): string {
  const url = new URL(`https://115cdn.com/s/${shareCode}`);
  if (receiveCode) {
    url.searchParams.set("password", receiveCode);
  }
  return url.toString();
}

function isMissingReceiveCode(error: unknown): boolean {
  if (!(error instanceof AppError) || error.code !== "SHARE_INVALID") {
    return false;
  }
  if (!isRecord(error.details)) {
    return false;
  }
  return numberValue(error.details.upstreamCode) === 4100008;
}

function parseUpdatedAt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value !== "string" || !value.trim()) {
    return 0;
  }
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    return Number(text);
  }
  const timestamp = Date.parse(`${text.replace(" ", "T")}:00+08:00`);
  return Number.isFinite(timestamp) ? Math.trunc(timestamp / 1000) : 0;
}

function sizeValue(value: unknown): number | null {
  if (isRecord(value) && "size" in value) {
    return sizeValue(value.size);
  }
  return numberValue(value);
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (
    typeof value === "string" &&
    value.trim() !== "" &&
    Number.isFinite(Number(value))
  ) {
    return Number(value);
  }
  return null;
}

function stringValue(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function pickString(payload: object, keys: string[]): string | null {
  for (const key of keys) {
    const value = stringValue((payload as Record<string, unknown>)[key]);
    if (value) {
      return value;
    }
  }
  return null;
}

class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    while (this.active >= this.max) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      next?.();
    }
  }
}

function accountLimiter(accountKey: string): AsyncSemaphore {
  let limiter = accountLimiters.get(accountKey);
  if (!limiter) {
    limiter = new AsyncSemaphore(1);
    accountLimiters.set(accountKey, limiter);
  }
  return limiter;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

async function parseJsonResponse(
  response: Response,
  message: string
): Promise<Pan115Envelope<unknown>> {
  let payload: Pan115Envelope<unknown>;
  try {
    payload = (await response.json()) as Pan115Envelope<unknown>;
  } catch (error) {
    throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", message, { cause: error });
  }
  if (payload.state === false) {
    throw new AppError(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      stringValue(payload.error) ??
        stringValue(payload.msg) ??
        stringValue(payload.message) ??
        message
    );
  }
  return payload;
}

function normalizeQrCookie(value: unknown, uid: string): string | null {
  const cookies = new Map<string, string>();
  if (typeof value === "string") {
    for (const item of value.split(";")) {
      const separator = item.indexOf("=");
      if (separator <= 0) {
        continue;
      }
      cookies.set(
        item.slice(0, separator).trim(),
        item.slice(separator + 1).trim()
      );
    }
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      const cookieValue = stringValue(item);
      if (key.trim() && cookieValue) {
        cookies.set(key.trim(), cookieValue);
      }
    }
  }
  if (!findCookie(cookies, "UID")) {
    cookies.set("UID", uid);
  }
  if (!findCookie(cookies, "CID") || !findCookie(cookies, "SEID")) {
    return null;
  }
  cookies.set("uid", uid);
  return [...cookies.entries()].map(([key, item]) => `${key}=${item}`).join("; ");
}

function findCookie(cookies: Map<string, string>, name: string): string | null {
  for (const [key, value] of cookies) {
    if (key.toUpperCase() === name) {
      return value;
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeQrClient(value) {
  const id = String(value ?? "").trim();
  return PAN115_QR_CLIENTS.some((item) => item.id === id)
    ? id
    : "alipaymini";
}

async function qrStart(context, requestedClient) {
  const session = await context.host.call("cloudAccounts.login.start", {
    capabilityId: "pan115",
    credentialType: "cookie"
  });
  const sessionId = session.sessionId;
  const login = new Pan115QrLogin(
    hostFetch(context, "login", sessionId)
  );
  const started = await login.start(normalizeQrClient(requestedClient));
  await context.host.call("cloudAccounts.login.state.set", {
    sessionId,
    state: { session: started.session, createdAt: Date.now() }
  });
  return {
    sessionId,
    url: started.url,
    expiresAt: session.expiresAt,
    client: started.session.client
  };
}

async function qrPoll(context, sessionId) {
  const stored = await context.host.call(
    "cloudAccounts.login.state.get",
    { sessionId }
  );
  const state = stored?.state;
  if (!state || !state.session) {
    return { status: "expired" };
  }
  const login = new Pan115QrLogin(
    hostFetch(context, "login", sessionId)
  );
  const result = await login.poll(state.session);
  if (result.status === "expired") {
    await context.host.call("cloudAccounts.login.state.set", {
      sessionId,
      state: null
    });
    return { status: "expired" };
  }
  if (result.status !== "success") {
    return { status: result.status };
  }
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "pan115",
      credential: result.cookie
    }
  );
  return { status: "success", accountId: completed.accountId };
}

async function verifyLogin(context, sessionId, displayName) {
  const client = new Pan115Client({
    fetchImpl: hostFetch(context, "login", sessionId),
    accountKey: `login:${sessionId}`
  });
  const quota = await client.validate();
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "pan115",
      externalAccountId: quota.externalAccountId ?? undefined,
      displayName: displayName?.trim() || quota.displayName || null,
      quotaTotal: quota.total,
      quotaUsed: quota.used
    }
  );
  return { accountId: completed.accountId };
}

async function handleRequest(context, accountId, action, payload) {
  const client = new Pan115Client({
    fetchImpl: hostFetch(context, "account", accountId),
    accountKey: `account:${accountId}`
  });
  switch (action) {
    case "listFiles":
      return client.listFiles(payload?.parentId, payload?.pageSize);
    case "listAllFiles":
      return client.listAllFiles(payload?.parentId);
    case "resolveFolderPath":
      return client.resolveFolderPath(payload?.path);
    case "ensureFolderPath":
      return client.ensureFolderPath(payload?.path);
    case "getShareInfo":
      return client.getShareInfo(payload?.shareUrl, payload?.passcode);
    case "saveShare":
      return client.saveShare(payload);
    case "moveFiles":
      return client.moveFiles(payload?.fileIds ?? [], payload?.targetFolderId);
    case "renameFile":
      return client.renameFile(payload?.fileId, payload?.name);
    case "deleteFiles":
      return client.deleteFiles(payload?.fileIds ?? []);
    case "getStreamSource":
      return client.getStreamSource(payload?.fileId);
    case "getTranscodedStreamSource":
      return null;
    case "getQuota":
      return client.getQuota();
    case "validate":
      return client.validate();
    default:
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "115 插件不支持该操作。");
  }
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
      error instanceof Error ? error.message : "115 插件执行失败。";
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
        pluginId: "pan115",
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
          title: "115 网盘",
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
              emptyText: "还没有 115 网盘账号。"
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
      guarded(() => qrStart(context, params?.client)),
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
