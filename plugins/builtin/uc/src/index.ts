import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CONFIG = {
  id: "uc",
  label: "UC",
  baseUrl: "https://pc-api.uc.cn/1/clouddrive",
  commonQuery: "pr=UCBrowser&fr=pc&sys=win32&uc_param_str=",
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
  referer: "https://drive.uc.cn/",
  shareHosts: ["uc.cn"]
};

const CAPABILITY = {
  id: "uc",
  type: "cloud-client",
  label: "UC",
  description: "UC 网盘客户端。",
  loginMethods: ["qr", "cookie"],
  credentialTypes: ["cookie"],
  shareHosts: ["uc.cn"],
  shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
  credentialHints: {
    cookie: {
      label: "UC Cookie",
      placeholder: "粘贴 drive.uc.cn 的完整 Cookie",
      help: "需包含 __pus 或 __puus；扫码登录后会自动保存。"
    }
  },
  capabilities: {
    shareLink: true,
    magnet: false,
    ed2k: false,
    subtitleOffline: false,
    strm: true
  },
  mark: "UC",
  accent: "#ff8a1f"
};

const NON_SHARE_CLIENT_ERROR_STATUSES = new Set([401, 407, 408, 425, 429]);
const loginStates = new Map();
const UC_QR_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 8.0.0; SM-G955U Build/R16NW) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36";

class CloudError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new CloudError(code, message);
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
  const status = Number(result?.status) || 500;
  return {
    status,
    ok: status >= 200 && status < 300,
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
  return hostRequest(context, "cloudAccounts.login.request", {
    sessionId,
    url,
    method: init.method ?? "GET",
    headers: headersObject(init.headers),
    body: typeof init.body === "string" ? init.body : undefined,
    auth: { mode: "cookie" }
  });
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
            body: init.body
          });
    return new Response(result.text, {
      status: result.status,
      headers: result.headers
    });
  };
}

class QuarkDriveClient {
  constructor(options) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl;
  }

  async listFiles(parentId = "0", pageSize = 100) {
    const output = [];
    let page = 1;
    while (true) {
      const payload = await this.request(
        `/file/sort?${this.config.commonQuery}&pdir_fid=${encodeURIComponent(
          parentId
        )}&_page=${page}&_size=${pageSize}&_sort=file_type:asc,file_name:asc&_fetch_total=1`,
        { method: "GET" }
      );
      const items = payload.list ?? [];
      output.push(...items.map(normalizeFile));
      if (items.length < pageSize) {
        break;
      }
      page += 1;
    }
    return output;
  }

  async listAllFiles(parentId = "0") {
    const collected = [];
    const queue = [{ id: parentId, prefix: "" }];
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

  async resolveFolderPath(path) {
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

  async ensureFolderPath(path) {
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
      const created = await this.request(
        `/file?${this.config.commonQuery}`,
        {
          method: "POST",
          body: JSON.stringify({
            pdir_fid: parentId,
            file_name: segment,
            dir_path: "",
            dir_init_lock: false
          })
        }
      );
      if (!created.fid) {
        fail("CLOUD_CLIENT_UPSTREAM_ERROR", `${this.config.label}创建目录失败。`);
      }
      parentId = created.fid;
    }
    return parentId;
  }

  async getShareInfo(shareUrl, passcode) {
    const parsed = parseShareLink(shareUrl, this.config);
    const tokenPayload = await this.request(
      `/share/sharepage/token?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          pwd_id: parsed.pwdId,
          passcode: passcode || parsed.passcode || "",
          support_visit_limit_private_share: true
        })
      },
      { shareRequest: true }
    );
    if (!tokenPayload.stoken) {
      fail("SHARE_INVALID", "分享链接无效或提取码错误。");
    }
    const detail = await this.request(
      `/share/sharepage/detail?${this.config.commonQuery}&pwd_id=${encodeURIComponent(
        parsed.pwdId
      )}&stoken=${encodeURIComponent(
        tokenPayload.stoken
      )}&pdir_fid=0&force=0&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc`,
      { method: "GET" },
      { shareRequest: true }
    );
    const files = (detail.list ?? [])
      .map(normalizeShareFile)
      .filter(Boolean);
    return {
      cloudClientId: this.config.id,
      title: detail.title ?? "",
      files,
      shareId: parsed.pwdId,
      accessToken: tokenPayload.stoken,
      accessCode: passcode || parsed.passcode || null
    };
  }

  async saveShare(input) {
    if (input.share.cloudClientId !== this.config.id) {
      fail(
        "SHARE_INVALID",
        `${this.config.label}账号只能转存${this.config.label}分享。`
      );
    }
    if (!input.share.accessToken) {
      fail("SHARE_INVALID", "分享访问令牌缺失。");
    }
    const files = input.files ?? input.share.files;
    if (files.length === 0) {
      fail("SHARE_INVALID", "分享中没有可转存的文件。");
    }
    const payload = await this.request(
      `/share/sharepage/save?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          fid_list: files.map((file) => file.fid),
          fid_token_list: files.map((file) => file.shareFidToken ?? ""),
          to_pdir_fid: input.targetFolderId,
          pwd_id: input.share.shareId,
          stoken: input.share.accessToken,
          pdir_fid: "0",
          scene: "link"
        })
      },
      { shareRequest: true }
    );
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
    return {
      taskId: payload.task_id ?? null,
      savedFolderName: payload.save_as?.to_pdir_name ?? null
    };
  }

  async waitTask(taskId, timeoutMs = 60_000) {
    const started = Date.now();
    let retry = 0;
    while (Date.now() - started < timeoutMs) {
      const payload = await this.request(
        `/task?task_id=${encodeURIComponent(
          taskId
        )}&retry_index=${retry}&${this.config.commonQuery}`,
        { method: "GET" }
      );
      if (payload.status === 2) {
        return;
      }
      if (payload.status === 3) {
        fail("CLOUD_CLIENT_UPSTREAM_ERROR", `${this.config.label}任务执行失败。`);
      }
      retry += 1;
      await sleep(1_000);
    }
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", `${this.config.label}任务轮询超时。`);
  }

  async moveFiles(fileIds, targetFolderId) {
    if (fileIds.length === 0) {
      return;
    }
    const payload = await this.request(
      `/file/move?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          action_type: 1,
          to_pdir_fid: targetFolderId,
          filelist: fileIds,
          exclude_fids: []
        })
      }
    );
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async renameFile(fileId, name) {
    const payload = await this.request(
      `/file/rename?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({ fid: fileId, file_name: name })
      }
    );
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async deleteFiles(fileIds) {
    if (fileIds.length === 0) {
      return;
    }
    const payload = await this.request(
      `/file/delete?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          action_type: 2,
          filelist: fileIds,
          exclude_fids: []
        })
      }
    );
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async getStreamSource(fileId) {
    const payload = await this.request(
      `/file/download?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({ fids: [fileId] })
      }
    );
    const candidates = Array.isArray(payload)
      ? payload
      : recordValue(payload)?.urls ?? recordValue(payload)?.list ?? [];
    const first = Array.isArray(candidates)
      ? recordValue(candidates[0])
      : recordValue(candidates);
    const url = first
      ? pickString(first, ["download_url", "downloadUrl", "url"])
      : recordValue(payload)
        ? pickString(recordValue(payload), ["download_url", "downloadUrl", "url"])
        : null;
    if (!url || !isHttpUrl(url)) {
      fail(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}未返回可播放地址。`
      );
    }
    return {
      url,
      headers: {
        referer: this.config.referer,
        "user-agent": this.config.userAgent
      },
      auth: { mode: "cookie" }
    };
  }

  async getTranscodedStreamSource(fileId) {
    if (this.config.id !== "quark") {
      return null;
    }
    const payload = await this.request(
      `/file/v2/play?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          fid: fileId,
          resolutions: "4k,2k,super,high,low",
          supports: "fmp4"
        })
      }
    );
    const variant = selectQuarkPlayVariant(payload);
    const url = variant?.video_info?.url;
    if (!url || !isHttpUrl(url)) {
      return null;
    }
    const format = variant?.video_info?.format?.toLowerCase();
    return {
      url,
      contentType: format === "mp4" ? "video/mp4" : "video/x-matroska",
      headers: {
        referer: this.config.referer,
        "user-agent": this.config.userAgent
      },
      auth: { mode: "cookie" }
    };
  }

  async getQuota() {
    const payload = await this.request(
      `/member?${this.config.commonQuery}`,
      { method: "GET" }
    );
    const total = pickNumber(payload, [
      "total_capacity",
      "totalCapacity",
      "capacity"
    ]);
    const used = pickNumber(payload, [
      "use_capacity",
      "useCapacity",
      "used_capacity",
      "usedCapacity",
      "used"
    ]);
    return {
      total,
      used,
      free: total !== null && used !== null ? Math.max(0, total - used) : null,
      displayName: pickString(payload, ["nickname", "nick_name", "name"]),
      externalAccountId: pickString(payload, ["member_id", "user_id", "uid"])
    };
  }

  async validate() {
    await this.listFiles("0", 1);
    return this.getQuota();
  }

  async request(path, init, options = {}) {
    let response;
    const maxAttempts = init.method === "GET" ? 3 : 1;
    let attempt = 0;
    while (true) {
      attempt += 1;
      try {
        response = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
          method: init.method,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            referer: this.config.referer,
            "user-agent": this.config.userAgent
          },
          body: init.body
        });
      } catch (error) {
        if (attempt < maxAttempts) {
          await sleep(1_000 * attempt);
          continue;
        }
        fail("CLOUD_CLIENT_UPSTREAM_ERROR", `无法连接${this.config.label}。`);
      }
      if (
        attempt < maxAttempts &&
        (response.status === 429 ||
          response.status >= 500 ||
          (!options.shareRequest && response.status === 403))
      ) {
        await response.body?.cancel().catch(() => undefined);
        await sleep(1_000 * attempt);
        continue;
      }
      break;
    }
    if (response.status === 401) {
      fail(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        `${this.config.label}登录已失效，请重新登录。`
      );
    }
    if (!response.ok) {
      if (
        options.shareRequest &&
        response.status >= 400 &&
        response.status < 500 &&
        !NON_SHARE_CLIENT_ERROR_STATUSES.has(response.status)
      ) {
        fail(
          "SHARE_INVALID",
          `${this.config.label}分享链接不可访问（HTTP ${response.status}）。`
        );
      }
      if (response.status === 429) {
        fail("RATE_LIMITED", `${this.config.label}接口触发限流，请稍后重试。`);
      }
      fail(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}返回 HTTP ${response.status}。`
      );
    }
    let envelope;
    try {
      envelope = await response.json();
    } catch {
      fail(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}返回结构无法解析。`
      );
    }
    if (
      (envelope.status !== undefined && envelope.status !== 200) ||
      (envelope.code !== undefined && envelope.code !== 0)
    ) {
      throw mapDriveError(
        envelope.message ?? `${this.config.label}接口返回错误。`,
        this.config.label
      );
    }
    if (!envelope.data) {
      fail(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}接口未返回数据。`
      );
    }
    return envelope.data;
  }
}

async function qrStart(context) {
  const session = await context.host.call("cloudAccounts.login.start", {
    capabilityId: "uc",
    credentialType: "cookie"
  });
  const sessionId = session.sessionId;
  const requestId = globalThis.crypto.randomUUID();
  const url = new URL(
    "https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin"
  );
  url.searchParams.set("__dt", String(randomInteger(1_000, 100_000)));
  url.searchParams.set("__t", String(Date.now()));
  const result = await loginRequest(context, sessionId, url.toString(), {
    method: "POST",
    headers: {
      accept: "application/json, text/plain, */*",
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": UC_QR_USER_AGENT
    },
    body: new URLSearchParams({
      client_id: "381",
      v: "1.2",
      request_id: requestId
    }).toString()
  });
  const payload = parseJson(result.text);
  const token = payload?.data?.members?.token;
  if (!result.ok || !token) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 未返回登录 token。");
  }
  loginStates.set(sessionId, {
    token,
    requestId,
    createdAt: Date.now()
  });
  return {
    sessionId,
    url:
      "https://su.uc.cn/1_n0ZCv?uc_param_str=" +
      "dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt" +
      `&token=${encodeURIComponent(token)}&client_id=381` +
      "&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix",
    expiresAt: session.expiresAt,
    client: null
  };
}

async function qrPoll(context, sessionId) {
  const state = loginStates.get(sessionId);
  if (!state) {
    return { status: "expired" };
  }
  const url = new URL(
    "https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken"
  );
  url.searchParams.set("__dt", String(randomInteger(1_000, 100_000)));
  url.searchParams.set("__t", String(Date.now()));
  url.searchParams.set("client_id", "381");
  url.searchParams.set("v", "1.2");
  url.searchParams.set("request_id", state.requestId);
  url.searchParams.set("token", state.token);
  const result = await loginRequest(context, sessionId, url.toString(), {
    method: "GET",
    headers: {
      accept: "application/json, text/plain, */*",
      referer: "https://drive.uc.cn/",
      "user-agent": UC_QR_USER_AGENT
    }
  });
  const payload = parseJson(result.text);
  const status = typeof payload?.status === "number" ? payload.status : null;
  if (status === 50004001) {
    return { status: "pending" };
  }
  if (status === 50004002) {
    loginStates.delete(sessionId);
    return { status: "expired" };
  }
  if (status !== 2_000_000) {
    return { status: "pending" };
  }
  const serviceTicket = payload?.data?.members?.service_ticket;
  if (!serviceTicket) {
    fail("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 登录未返回 service ticket。");
  }
  await exchangeUcTicket(context, sessionId, serviceTicket);
  const completed = await verifyLogin(context, sessionId, null);
  loginStates.delete(sessionId);
  return { status: "success", accountId: completed.accountId };
}

async function exchangeUcTicket(context, sessionId, serviceTicket) {
  let target = `https://drive.uc.cn/account/info?st=${encodeURIComponent(
    serviceTicket
  )}`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await loginRequest(context, sessionId, target, {
      method: "GET",
      headers: {
        accept: "application/json, text/plain, */*",
        referer: "https://drive.uc.cn/",
        "user-agent": UC_QR_USER_AGENT
      }
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return;
      }
      target = new URL(location, target).toString();
      continue;
    }
    return;
  }
  fail("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 登录重定向次数过多。");
}

async function verifyLogin(context, sessionId, displayName) {
  const client = new QuarkDriveClient({
    config: CONFIG,
    fetchImpl: hostFetch(context, "login", sessionId)
  });
  const quota = await client.validate();
  const completed = await context.host.call(
    "cloudAccounts.login.complete",
    {
      sessionId,
      capabilityId: "uc",
      displayName: displayName?.trim() || quota.displayName || null,
      quotaTotal: quota.total,
      quotaUsed: quota.used
    }
  );
  return { accountId: completed.accountId };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseShareLink(shareUrl, config) {
  let url;
  try {
    url = new URL(shareUrl);
  } catch {
    fail("SHARE_INVALID", "分享链接格式不正确。");
  }
  const hostname = url.hostname.toLowerCase();
  const allowed = config.shareHosts.some(
    (host) => hostname === host || hostname.endsWith(`.${host}`)
  );
  if (!allowed) {
    fail("SHARE_INVALID", `不是${config.label}分享链接。`);
  }
  const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    fail("SHARE_INVALID", `${config.label}分享链接无效。`);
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

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function selectQuarkPlayVariant(payload) {
  const sourceHeight = payload?.meta?.height ?? 0;
  const candidates = (payload?.video_list ?? []).filter((variant) => {
    const info = variant.video_info;
    if (!info?.url || !isHttpUrl(info.url)) {
      return false;
    }
    if (variant.accessable === false) {
      return false;
    }
    if (
      variant.trans_status &&
      variant.trans_status !== "success" &&
      variant.trans_status !== "raw"
    ) {
      return false;
    }
    const format = info.format?.toLowerCase();
    return format === "mkv" || format === "mp4";
  });
  if (candidates.length === 0) {
    return null;
  }
  const withinSource =
    sourceHeight > 0
      ? candidates.filter(
          (variant) => (variant.video_info?.height ?? 0) <= sourceHeight
        )
      : candidates;
  const pool = withinSource.length > 0 ? withinSource : candidates;
  return (
    pool.sort(
      (left, right) =>
        (right.video_info?.height ?? 0) - (left.video_info?.height ?? 0) ||
        (right.video_info?.width ?? 0) - (left.video_info?.width ?? 0)
    )[0] ?? null
  );
}

function normalizeFile(raw) {
  return {
    fid: String(raw.fid ?? ""),
    name: raw.file_name ?? "未命名",
    isDirectory: raw.dir === true,
    size: Number(raw.size ?? 0),
    parentId: String(raw.pdir_fid ?? "0"),
    updatedAt: Number(raw.updated_at ?? 0)
  };
}

function normalizeShareFile(raw) {
  const file = normalizeFile(raw);
  if (!file.fid || !raw.share_fid_token) {
    return null;
  }
  return { ...file, shareFidToken: raw.share_fid_token };
}

function mapDriveError(message, label) {
  if (/登录|cookie|token|auth|未授权/i.test(message)) {
    return new CloudError(
      "CLOUD_CLIENT_AUTH_EXPIRED",
      `${label}登录已失效，请重新登录。`
    );
  }
  if (/空间|容量|quota|space/i.test(message)) {
    return new CloudError("QUOTA_EXCEEDED", `${label}账号空间不足。`);
  }
  if (/分享|share|失效|不存在|取消|提取码|封禁|受限/i.test(message)) {
    return new CloudError("SHARE_INVALID", "分享链接已失效或不兼容。");
  }
  if (/频繁|限制|rate|风控/i.test(message)) {
    return new CloudError(
      "RATE_LIMITED",
      `${label}接口触发限流，请稍后重试。`
    );
  }
  return new CloudError("CLOUD_CLIENT_UPSTREAM_ERROR", message);
}

function pickNumber(payload, keys) {
  for (const key of keys) {
    const value = payload[key];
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
  }
  return null;
}

function pickString(payload, keys) {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function recordValue(value) {
  return typeof value === "object" && value !== null
    ? value
    : null;
}

function randomInteger(min, max) {
  return Math.floor(Math.random() * (max - min) + min);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleRequest(context, accountId, action, payload) {
  const client = new QuarkDriveClient({
    config: CONFIG,
    fetchImpl: hostFetch(context, "account", accountId)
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
      return client.getTranscodedStreamSource(payload?.fileId);
    case "getQuota":
      return client.getQuota();
    case "validate":
      return client.validate();
    default:
      fail("CLOUD_CLIENT_NOT_SUPPORTED", "UC 插件不支持该操作。");
  }
}

async function guarded(handler) {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof CloudError) {
      throw new PluginSdkError(-32000, error.message, { code: error.code });
    }
    const message =
      error instanceof Error ? error.message : "UC 插件执行失败。";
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
        pluginId: "uc",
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
          title: "UC 网盘",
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
              emptyText: "还没有 UC 网盘账号。"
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
