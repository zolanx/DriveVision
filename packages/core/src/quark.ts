import { AppError } from "./errors";
import { Pan115Client } from "./pan115";
import { getCloudClientDefinition } from "./cloud-clients";
import { parseShareLink } from "./share-links";
import type { CloudClientId } from "./types";

export { parseShareLink } from "./share-links";

interface CloudDriveConfig {
  cloudClientId: "quark" | "uc";
  label: string;
  baseUrl: string;
  commonQuery: string;
  userAgent: string;
  referer: string;
}

const QUARK_CONFIG: CloudDriveConfig = {
  cloudClientId: "quark",
  label: "夸克",
  baseUrl: "https://drive.quark.cn/1/clouddrive",
  commonQuery: "pr=ucpro&fr=pc&sys=win32&uc_param_str=",
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
  referer: "https://pan.quark.cn/"
};

const UC_CONFIG: CloudDriveConfig = {
  cloudClientId: "uc",
  label: "UC",
  baseUrl: "https://pc-api.uc.cn/1/clouddrive",
  commonQuery: "pr=UCBrowser&fr=pc&sys=win32&uc_param_str=",
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
  referer: "https://drive.uc.cn/"
};

interface QuarkEnvelope<T> {
  status?: number;
  code?: number;
  message?: string;
  data?: T;
}

interface QuarkPlayVariant {
  resolution?: string;
  trans_status?: string;
  accessable?: boolean;
  video_info?: {
    width?: number;
    height?: number;
    codec?: string;
    format?: string;
    url?: string;
  };
}

interface QuarkPlayData {
  video_list?: QuarkPlayVariant[];
  meta?: {
    width?: number;
    height?: number;
  };
}

const NON_SHARE_CLIENT_ERROR_STATUSES = new Set([401, 407, 408, 425, 429]);

interface QuarkFileRaw {
  fid?: string;
  file_name?: string;
  dir?: boolean;
  size?: number;
  pdir_fid?: string;
  updated_at?: number;
  share_fid_token?: string;
}

export interface CloudFile {
  fid: string;
  name: string;
  isDirectory: boolean;
  size: number;
  parentId: string;
  updatedAt: number;
  path?: string;
}

export interface CloudShareFile extends CloudFile {
  shareFidToken?: string;
}

export interface CloudShareInfo {
  cloudClientId: CloudClientId;
  title: string;
  files: CloudShareFile[];
  shareId: string;
  accessToken: string | null;
  accessCode: string | null;
}

export interface CloudStreamSource {
  url: string;
  headers?: Record<string, string>;
  contentType?: string;
}

export interface CloudQuota {
  total: number | null;
  used: number | null;
  free: number | null;
  displayName: string | null;
  externalAccountId: string | null;
}

export type QuarkFile = CloudFile;
export type QuarkShareFile = CloudShareFile;
export type QuarkShareInfo = CloudShareInfo;
export type QuarkQuota = CloudQuota;

export interface CloudDriveAdapter {
  listFiles(parentId?: string, pageSize?: number): Promise<CloudFile[]>;
  listAllFiles(parentId?: string): Promise<CloudFile[]>;
  resolveFolderPath(path: string): Promise<string | null>;
  ensureFolderPath(path: string): Promise<string>;
  getShareInfo(shareUrl: string, password?: string | null): Promise<CloudShareInfo>;
  saveShare(input: {
    share: CloudShareInfo;
    targetFolderId: string;
    files?: CloudShareFile[];
  }): Promise<{ taskId: string | null; savedFolderName: string | null }>;
  moveFiles(fileIds: string[], targetFolderId: string): Promise<void>;
  renameFile(fileId: string, name: string): Promise<void>;
  deleteFiles(fileIds: string[]): Promise<void>;
  getStreamSource(fileId: string): Promise<CloudStreamSource>;
  getTranscodedStreamSource?(fileId: string): Promise<CloudStreamSource | null>;
  getQuota(): Promise<CloudQuota>;
  validate(): Promise<CloudQuota>;
}

export interface QuarkQrStart {
  token: string;
  url: string;
}

export type QuarkQrPoll =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "success"; cookie: string };

export interface UcQrSession {
  token: string;
  requestId: string;
  cookies: Record<string, string>;
}

export type UcQrPoll =
  | { status: "pending" }
  | { status: "scanned" }
  | { status: "expired" }
  | { status: "success"; cookie: string };

export interface QuarkClientOptions {
  cookie: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export interface CloudDriveClientOptions extends QuarkClientOptions {
  cloudClientId?: "quark" | "uc";
}

export class CloudDriveClient implements CloudDriveAdapter {
  private cookie: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly config: CloudDriveConfig;

  constructor(options: CloudDriveClientOptions) {
    this.config =
      options.cloudClientId === "uc" ? UC_CONFIG : QUARK_CONFIG;
    this.cookie = options.cookie;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? this.config.baseUrl;
  }

  async listFiles(parentId = "0", pageSize = 100): Promise<QuarkFile[]> {
    const output: QuarkFile[] = [];
    let page = 1;
    while (true) {
      const payload = await this.request<{ list?: QuarkFileRaw[] }>(
        `/file/sort?${this.config.commonQuery}&pdir_fid=${encodeURIComponent(parentId)}&_page=${page}&_size=${pageSize}&_sort=file_type:asc,file_name:asc&_fetch_total=1`,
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

  async listAllFiles(parentId = "0"): Promise<QuarkFile[]> {
    const collected: QuarkFile[] = [];
    const queue: Array<{ id: string; prefix: string }> = [{ id: parentId, prefix: "" }];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }
      const files = await this.listFiles(current.id);
      for (const file of files) {
        const path = current.prefix ? `${current.prefix}/${file.name}` : file.name;
        collected.push({ ...file, path });
      }
      for (const file of files) {
        if (file.isDirectory) {
          queue.push({
            id: file.fid,
            prefix: current.prefix ? `${current.prefix}/${file.name}` : file.name
          });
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
      const existing = children.find((file) => file.isDirectory && file.name === segment);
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
      const existing = children.find((file) => file.isDirectory && file.name === segment);
      if (existing) {
        parentId = existing.fid;
        continue;
      }
      const created = await this.request<{ fid?: string }>(`/file?${this.config.commonQuery}`, {
        method: "POST",
        body: JSON.stringify({
          pdir_fid: parentId,
          file_name: segment,
          dir_path: "",
          dir_init_lock: false
        })
      });
      if (!created.fid) {
        throw new AppError(
          "CLOUD_CLIENT_UPSTREAM_ERROR",
          `${this.config.label}创建目录失败。`
        );
      }
      parentId = created.fid;
    }
    return parentId;
  }

  async getShareInfo(shareUrl: string, password?: string | null): Promise<CloudShareInfo> {
    const { pwdId, passcode } = parseShareLink(this.config.cloudClientId, shareUrl);
    const tokenPayload = await this.request<{ stoken?: string }>(
      `/share/sharepage/token?${this.config.commonQuery}`,
      {
        method: "POST",
        body: JSON.stringify({
          pwd_id: pwdId,
          passcode: password || passcode || "",
          support_visit_limit_private_share: true
        })
      },
      { shareRequest: true }
    );
    if (!tokenPayload.stoken) {
      throw new AppError("SHARE_INVALID", "分享链接无效或提取码错误。");
    }
    const detail = await this.request<{
      title?: string;
      list?: QuarkFileRaw[];
      is_owner?: number;
    }>(
      `/share/sharepage/detail?${this.config.commonQuery}&pwd_id=${encodeURIComponent(pwdId)}&stoken=${encodeURIComponent(tokenPayload.stoken)}&pdir_fid=0&force=0&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc`,
      { method: "GET" },
      { shareRequest: true }
    );
    const files = (detail.list ?? [])
      .map(normalizeShareFile)
      .filter((file): file is QuarkShareFile => Boolean(file));
    return {
      cloudClientId: this.config.cloudClientId,
      title: detail.title ?? "",
      files,
      shareId: pwdId,
      accessToken: tokenPayload.stoken,
      accessCode: password || passcode || null
    };
  }

  async saveShare(input: {
    share: CloudShareInfo;
    targetFolderId: string;
    files?: CloudShareFile[];
  }): Promise<{ taskId: string | null; savedFolderName: string | null }> {
    if (input.share.cloudClientId !== this.config.cloudClientId) {
      throw new AppError(
        "SHARE_INVALID",
        `${this.config.label}账号只能转存${this.config.label}分享。`
      );
    }
    if (!input.share.accessToken) {
      throw new AppError("SHARE_INVALID", "分享访问令牌缺失。");
    }
    const files = input.files ?? input.share.files;
    if (files.length === 0) {
      throw new AppError("SHARE_INVALID", "分享中没有可转存的文件。");
    }
    const payload = await this.request<{
      task_id?: string;
      save_as?: { to_pdir_name?: string };
      finish?: boolean;
    }>(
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

  async waitTask(taskId: string, timeoutMs = 60_000): Promise<void> {
    const started = Date.now();
    let retry = 0;
    while (Date.now() - started < timeoutMs) {
      const payload = await this.request<{ status?: number }>(
        `/task?task_id=${encodeURIComponent(taskId)}&retry_index=${retry}&${this.config.commonQuery}`,
        { method: "GET" }
      );
      if (payload.status === 2) {
        return;
      }
      if (payload.status === 3) {
        throw new AppError(
          "CLOUD_CLIENT_UPSTREAM_ERROR",
          `${this.config.label}任务执行失败。`
        );
      }
      retry += 1;
      await sleep(1_000);
    }
    throw new AppError(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `${this.config.label}任务轮询超时。`
    );
  }

  async moveFiles(fileIds: string[], targetFolderId: string): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }
    const payload = await this.request<{ task_id?: string }>(`/file/move?${this.config.commonQuery}`, {
      method: "POST",
      body: JSON.stringify({
        action_type: 1,
        to_pdir_fid: targetFolderId,
        filelist: fileIds,
        exclude_fids: []
      })
    });
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async renameFile(fileId: string, name: string): Promise<void> {
    const payload = await this.request<{ task_id?: string }>(`/file/rename?${this.config.commonQuery}`, {
      method: "POST",
      body: JSON.stringify({
        fid: fileId,
        file_name: name
      })
    });
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async deleteFiles(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }
    const payload = await this.request<{ task_id?: string }>(`/file/delete?${this.config.commonQuery}`, {
      method: "POST",
      body: JSON.stringify({
        action_type: 2,
        filelist: fileIds,
        exclude_fids: []
      })
    });
    if (payload.task_id) {
      await this.waitTask(payload.task_id);
    }
  }

  async getStreamSource(fileId: string): Promise<CloudStreamSource> {
    const payload = await this.request<unknown>(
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
        ? pickString(recordValue(payload)!, ["download_url", "downloadUrl", "url"])
        : null;
    if (!url || !isHttpUrl(url)) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}未返回可播放地址。`
      );
    }
    return {
      url,
      headers: {
        cookie: this.cookie,
        referer: this.config.referer,
        "user-agent": this.config.userAgent
      }
    };
  }

  async getTranscodedStreamSource(
    fileId: string
  ): Promise<CloudStreamSource | null> {
    if (this.config.cloudClientId !== "quark") {
      return null;
    }
    const payload = await this.request<QuarkPlayData>(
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
      contentType:
        format === "mp4" ? "video/mp4" : "video/x-matroska",
      headers: {
        cookie: this.cookie,
        referer: this.config.referer,
        "user-agent": this.config.userAgent
      }
    };
  }

  async getQuota(): Promise<QuarkQuota> {
    const payload = await this.request<Record<string, unknown>>(`/member?${this.config.commonQuery}`, {
      method: "GET"
    });
    const total = pickNumber(payload, ["total_capacity", "totalCapacity", "capacity"]);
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

  async validate(): Promise<QuarkQuota> {
    await this.listFiles("0", 1);
    return this.getQuota();
  }

  private async request<T>(
    path: string,
    init: { method: "GET" | "POST"; body?: string },
    options: { shareRequest?: boolean } = {}
  ): Promise<T> {
    let response: Response;
    const maxAttempts = init.method === "GET" ? 3 : 1;
    let attempt = 0;
    while (true) {
      attempt += 1;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method: init.method,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            cookie: this.cookie,
            referer: this.config.referer,
            "user-agent": this.config.userAgent
          },
          body: init.body,
          signal: AbortSignal.timeout(25_000)
        });
        this.cookie = mergeCookieHeader(this.cookie, response);
      } catch (error) {
        if (attempt < maxAttempts) {
          await sleep(1_000 * attempt);
          continue;
        }
        throw new AppError(
          "CLOUD_CLIENT_UPSTREAM_ERROR",
          `无法连接${this.config.label}。`,
          { cause: error, details: { scope: "upstream" } }
        );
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
      throw new AppError(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        `${this.config.label}登录已失效，请重新登录。`,
        { details: { status: response.status, scope: "account" } }
      );
    }
    if (!response.ok) {
      if (
        options.shareRequest &&
        response.status >= 400 &&
        response.status < 500 &&
        !NON_SHARE_CLIENT_ERROR_STATUSES.has(response.status)
      ) {
        throw new AppError(
          "SHARE_INVALID",
          `${this.config.label}分享链接不可访问（HTTP ${response.status}）。`,
          { details: { status: response.status, scope: "share" } }
        );
      }
      if (response.status === 429) {
        throw new AppError(
          "RATE_LIMITED",
          `${this.config.label}接口触发限流，请稍后重试。`,
          { details: { status: response.status, scope: "upstream" } }
        );
      }
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}返回 HTTP ${response.status}。`,
        { details: { status: response.status, scope: "upstream" } }
      );
    }
    let envelope: QuarkEnvelope<T>;
    try {
      envelope = (await response.json()) as QuarkEnvelope<T>;
    } catch (error) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}返回结构无法解析。`,
        { cause: error, details: { scope: "upstream" } }
      );
    }
    if ((envelope.status !== undefined && envelope.status !== 200) || (envelope.code !== undefined && envelope.code !== 0)) {
      throw mapDriveError(
        envelope.message ?? `${this.config.label}接口返回错误。`,
        this.config.label
      );
    }
    if (!envelope.data) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        `${this.config.label}接口未返回数据。`,
        { details: { scope: "upstream" } }
      );
    }
    return envelope.data;
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function selectQuarkPlayVariant(
  payload: QuarkPlayData
): QuarkPlayVariant | null {
  const sourceHeight = payload.meta?.height ?? 0;
  const candidates = (payload.video_list ?? []).filter((variant) => {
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
  return pool.sort(
    (left, right) =>
      (right.video_info?.height ?? 0) - (left.video_info?.height ?? 0) ||
      (right.video_info?.width ?? 0) - (left.video_info?.width ?? 0)
  )[0] ?? null;
}

export class QuarkClient extends CloudDriveClient {
  constructor(options: QuarkClientOptions) {
    super({ ...options, cloudClientId: "quark" });
  }
}

export class UcClient extends CloudDriveClient {
  constructor(options: QuarkClientOptions) {
    super({ ...options, cloudClientId: "uc" });
  }
}

export interface CloudDriveClientFactoryInput {
  cloudClientId: CloudClientId;
  cookie: string;
  fetchImpl?: typeof fetch;
}

export type CloudDriveAdapterFactory = (
  input: CloudDriveClientFactoryInput
) => CloudDriveAdapter;

export class CloudDriveAdapterRegistry {
  private readonly factories = new Map<CloudClientId, CloudDriveAdapterFactory>();

  register(cloudClientId: CloudClientId, factory: CloudDriveAdapterFactory): void {
    if (this.factories.has(cloudClientId)) {
      throw new Error(`Cloud drive adapter already registered: ${cloudClientId}`);
    }
    this.factories.set(cloudClientId, factory);
  }

  get(cloudClientId: CloudClientId): CloudDriveAdapterFactory | null {
    return this.factories.get(cloudClientId) ?? null;
  }

  list(): CloudClientId[] {
    return [...this.factories.keys()];
  }

  create(input: CloudDriveClientFactoryInput): CloudDriveAdapter {
    const factory = this.get(input.cloudClientId);
    if (factory) {
      return factory(input);
    }
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      `${getCloudClientDefinition(input.cloudClientId).name}适配器尚未接入。`
    );
  }
}

export const cloudDriveAdapterRegistry = new CloudDriveAdapterRegistry();

cloudDriveAdapterRegistry.register("quark", (input) => {
  return new QuarkClient({
    cookie: input.cookie,
    fetchImpl: input.fetchImpl
  });
});

cloudDriveAdapterRegistry.register("uc", (input) => {
  return new UcClient({
    cookie: input.cookie,
    fetchImpl: input.fetchImpl
  });
});

cloudDriveAdapterRegistry.register("pan115", (input) => {
  return new Pan115Client({
    cookie: input.cookie,
    fetchImpl: input.fetchImpl
  });
});

export function createCloudDriveClient(
  input: CloudDriveClientFactoryInput
): CloudDriveAdapter {
  return cloudDriveAdapterRegistry.create(input);
}

export class QuarkQrLogin {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async start(): Promise<QuarkQrStart> {
    const requestId = crypto.randomUUID();
    const url = new URL("https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin");
    url.search = new URLSearchParams({
      pr: "ucpro",
      fr: "pc",
      sys: "win32",
      client_id: "386",
      v: "1.2",
      uc_param_str: "utprfr",
      request_id: requestId
    }).toString();
    let response: Response;
    try {
      response = await this.fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法获取夸克登录二维码。", { cause: error });
    }
    const payload = (await response.json()) as {
      status?: number;
      data?: { members?: { token?: string } };
    };
    const token = payload.data?.members?.token;
    if (!token) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "夸克未返回登录 token。");
    }
    return {
      token,
      url: `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(token)}&client_id=386&sch=pckk@other_ch&sve=3.24.0&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0`
    };
  }

  async poll(token: string): Promise<QuarkQrPoll> {
    const url = new URL("https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken");
    url.search = new URLSearchParams({
      pr: "ucpro",
      fr: "pc",
      sys: "win32",
      client_id: "386",
      v: "1.2",
      uc_param_str: "utprfr",
      token
    }).toString();
    let response: Response;
    try {
      response = await this.fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "夸克扫码状态轮询失败。", { cause: error });
    }
    const payload = (await response.json()) as {
      status?: number;
      data?: { members?: { service_ticket?: string } };
    };
    if (payload.status === 50004001) {
      return { status: "pending" };
    }
    if (payload.status === 50004002) {
      return { status: "expired" };
    }
    if (payload.status !== 2000000) {
      return { status: "pending" };
    }
    const ticket = payload.data?.members?.service_ticket;
    if (!ticket) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "夸克登录未返回 service ticket。");
    }
    const cookie = await this.exchangeTicket(ticket);
    return { status: "success", cookie };
  }

  private async exchangeTicket(ticket: string): Promise<string> {
    const response = await this.fetchImpl(
      `https://pan.quark.cn/account/info?st=${encodeURIComponent(ticket)}`,
      {
        redirect: "manual",
        headers: {
          "user-agent": QUARK_CONFIG.userAgent,
          referer: "https://pan.quark.cn/"
        },
        signal: AbortSignal.timeout(15_000)
      }
    );
    const setCookies = response.headers.getSetCookie();
    if (setCookies.length === 0) {
      throw new AppError("CLOUD_CLIENT_AUTH_EXPIRED", "夸克登录确认失败，请重新扫码。");
    }
    const cookies = new Map<string, string>();
    for (const header of setCookies) {
      const pair = header.split(";")[0];
      if (!pair) {
        continue;
      }
      const separator = pair.indexOf("=");
      if (separator <= 0) {
        continue;
      }
      cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
    }
    if (!cookies.has("__pus") && !cookies.has("__puus")) {
      throw new AppError("CLOUD_CLIENT_AUTH_EXPIRED", "夸克登录未返回有效凭据，请重新扫码。");
    }
    return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

const UC_QR_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 8.0.0; SM-G955U Build/R16NW) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36";

export class UcQrLogin {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async start(): Promise<{ url: string; session: UcQrSession }> {
    const requestId = crypto.randomUUID();
    const url = new URL(
      "https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin"
    );
    url.searchParams.set("__dt", String(randomInteger(1_000, 100_000)));
    url.searchParams.set("__t", String(Date.now()));
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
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
        }).toString(),
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法获取 UC 登录二维码。", {
        cause: error
      });
    }
    const cookies = readCookies(response);
    const payload = await readUcJson(response, "UC 登录二维码获取失败。");
    const members = recordValue(recordValue(payload.data)?.members);
    const token = pickString(members ?? {}, ["token"]);
    if (!token) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 未返回登录 token。");
    }
    return {
      url:
        "https://su.uc.cn/1_n0ZCv?uc_param_str=" +
        "dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt" +
        `&token=${encodeURIComponent(token)}&client_id=381` +
        "&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix",
      session: { token, requestId, cookies }
    };
  }

  async poll(session: UcQrSession): Promise<UcQrPoll> {
    const url = new URL(
      "https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken"
    );
    url.searchParams.set("__dt", String(randomInteger(1_000, 100_000)));
    url.searchParams.set("__t", String(Date.now()));
    url.searchParams.set("client_id", "381");
    url.searchParams.set("v", "1.2");
    url.searchParams.set("request_id", session.requestId);
    url.searchParams.set("token", session.token);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json, text/plain, */*",
          cookie: cookieHeader(session.cookies),
          referer: "https://drive.uc.cn/",
          "user-agent": UC_QR_USER_AGENT
        },
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 扫码状态查询失败。", {
        cause: error
      });
    }
    mergeCookies(session.cookies, readCookies(response));
    const payload = await readUcJson(response, "UC 扫码状态查询失败。");
    const status = typeof payload.status === "number" ? payload.status : null;
    if (status === 50004001) {
      return { status: "pending" };
    }
    if (status === 50004002) {
      return { status: "expired" };
    }
    if (status !== 2_000_000) {
      return { status: "pending" };
    }
    const members = recordValue(recordValue(payload.data)?.members);
    const serviceTicket = pickString(members ?? {}, ["service_ticket"]);
    if (!serviceTicket) {
      throw new AppError(
        "CLOUD_CLIENT_UPSTREAM_ERROR",
        "UC 登录未返回 service ticket。"
      );
    }
    return {
      status: "success",
      cookie: await this.exchangeTicket(serviceTicket, session.cookies)
    };
  }

  private async exchangeTicket(
    serviceTicket: string,
    cookies: Record<string, string>
  ): Promise<string> {
    let target = `https://drive.uc.cn/account/info?st=${encodeURIComponent(serviceTicket)}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(target, {
          redirect: "manual",
          headers: {
            accept: "application/json, text/plain, */*",
            cookie: cookieHeader(cookies),
            referer: "https://drive.uc.cn/",
            "user-agent": UC_QR_USER_AGENT
          },
          signal: AbortSignal.timeout(15_000)
        });
      } catch (error) {
        throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "UC 登录确认失败。", {
          cause: error
        });
      }
      mergeCookies(cookies, readCookies(response));
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          break;
        }
        target = new URL(location, target).toString();
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      await response.body?.cancel().catch(() => undefined);
      break;
    }
    if (!cookies.__pus && !cookies.__puus) {
      throw new AppError(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        "UC 登录未返回有效凭据，请重新扫码。"
      );
    }
    return cookieHeader(cookies);
  }
}


interface UcQrEnvelope {
  status?: number;
  message?: string;
  data?: unknown;
}

async function readUcJson(
  response: Response,
  fallbackMessage: string
): Promise<UcQrEnvelope> {
  if (!response.ok) {
    throw new AppError(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      `UC 登录服务返回 HTTP ${response.status}。`
    );
  }
  try {
    return (await response.json()) as UcQrEnvelope;
  } catch (error) {
    throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", fallbackMessage, {
      cause: error
    });
  }
}

function readCookies(response: Response): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";")[0];
    if (!pair) {
      continue;
    }
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (key) {
      cookies[key] = value;
    }
  }
  return cookies;
}

function mergeCookieHeader(cookie: string, response: Response): string {
  const cookies: Record<string, string> = {};
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key) {
      cookies[key] = value;
    }
  }
  mergeCookies(cookies, readCookies(response));
  return cookieHeader(cookies);
}

function mergeCookies(
  target: Record<string, string>,
  source: Record<string, string>
): void {
  for (const [key, value] of Object.entries(source)) {
    if (value) {
      target[key] = value;
    } else {
      delete target[key];
    }
  }
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");
}

function randomInteger(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min) + min);
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeFile(raw: QuarkFileRaw): QuarkFile {
  return {
    fid: String(raw.fid ?? ""),
    name: raw.file_name ?? "未命名",
    isDirectory: raw.dir === true,
    size: Number(raw.size ?? 0),
    parentId: String(raw.pdir_fid ?? "0"),
    updatedAt: Number(raw.updated_at ?? 0)
  };
}

function normalizeShareFile(raw: QuarkFileRaw): QuarkShareFile | null {
  const file = normalizeFile(raw);
  if (!file.fid || !raw.share_fid_token) {
    return null;
  }
  return { ...file, shareFidToken: raw.share_fid_token };
}

function mapDriveError(message: string, label: string): AppError {
  if (/登录|cookie|token|auth|未授权/i.test(message)) {
    return new AppError("CLOUD_CLIENT_AUTH_EXPIRED", `${label}登录已失效，请重新登录。`, {
      details: { scope: "account" }
    });
  }
  if (/空间|容量|quota|space/i.test(message)) {
    return new AppError("QUOTA_EXCEEDED", `${label}账号空间不足。`, {
      details: { scope: "account" }
    });
  }
  if (/分享|share|失效|不存在|取消|提取码|封禁|受限/i.test(message)) {
    return new AppError("SHARE_INVALID", "分享链接已失效或不兼容。", {
      details: { scope: "share" }
    });
  }
  if (/频繁|限制|rate|风控/i.test(message)) {
    return new AppError("RATE_LIMITED", `${label}接口触发限流，请稍后重试。`, {
      details: { scope: "upstream" }
    });
  }
  return new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", message, {
    details: { scope: "upstream" }
  });
}

function pickNumber(payload: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function pickString(payload: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
