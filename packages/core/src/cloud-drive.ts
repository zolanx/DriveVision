import { AppError } from "./errors";
import type { CloudClientId, CredentialType } from "./types";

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
  md5?: string;
  etag?: string;
}

export interface CloudShareInfo {
  cloudClientId: CloudClientId;
  title: string;
  files: CloudShareFile[];
  shareId: string;
  accessToken: string | null;
  accessCode: string | null;
}

export interface CloudQuota {
  total: number | null;
  used: number | null;
  free: number | null;
  displayName: string | null;
  externalAccountId: string | null;
}

export interface CloudCredentialFieldSpec {
  field?: string;
  fallback?: boolean;
}

export type CloudRequestAuth =
  | {
      mode: "cookie";
      name?: string;
      field?: string;
      fallback?: boolean;
    }
  | {
      mode: "bearer";
      field?: string;
      fallback?: boolean;
    }
  | {
      mode: "header";
      header: string;
      prefix?: string;
      field?: string;
      fallback?: boolean;
    }
  | {
      mode: "custom";
      bearer?: CloudCredentialFieldSpec;
      headers?: Record<
        string,
        CloudCredentialFieldSpec & { prefix?: string }
      >;
      cookies?: Record<string, CloudCredentialFieldSpec>;
      query?: Record<string, string>;
      body?: Record<string, CloudCredentialFieldSpec>;
    };

export interface CloudStreamSource {
  url: string;
  headers?: Record<string, string>;
  contentType?: string;
  auth?: CloudRequestAuth;
}

export interface CloudDriveAdapter {
  listFiles(parentId?: string, pageSize?: number): Promise<CloudFile[]>;
  listAllFiles(parentId?: string): Promise<CloudFile[]>;
  resolveFolderPath(path: string): Promise<string | null>;
  ensureFolderPath(path: string): Promise<string>;
  getShareInfo(
    shareUrl: string,
    passcode?: string | null
  ): Promise<CloudShareInfo>;
  saveShare(input: {
    share: CloudShareInfo;
    targetFolderId: string;
    files?: CloudShareFile[];
  }): Promise<{ taskId: string | null; savedFolderName: string | null }>;
  moveFiles(
    fileIds: string[],
    targetFolderId: string,
    isFolderByFileId?: Record<string, boolean>
  ): Promise<void>;
  renameFile(fileId: string, name: string): Promise<void>;
  deleteFiles(
    fileIds: string[],
    isFolderByFileId?: Record<string, boolean>
  ): Promise<void>;
  getStreamSource(fileId: string): Promise<CloudStreamSource>;
  getTranscodedStreamSource?(
    fileId: string
  ): Promise<CloudStreamSource | null>;
  getQuota(): Promise<CloudQuota>;
  validate(): Promise<CloudQuota>;
}

export function parseCredentialFields(
  credential: string
): Record<string, unknown> {
  if (!credential.trim().startsWith("{")) {
    return {};
  }
  try {
    const parsed = JSON.parse(credential);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const FORBIDDEN_CREDENTIAL_HEADERS = new Set([
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "proxy-authorization",
  "proxy-connection",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

function isHeaderToken(value: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value);
}

export function isForbiddenRequestHeader(name: string): boolean {
  return FORBIDDEN_CREDENTIAL_HEADERS.has(name);
}

function credentialFieldValue(
  credential: string,
  spec: CloudCredentialFieldSpec,
  fields = parseCredentialFields(credential)
): string {
  if (!spec.field) {
    return credential;
  }
  const value = fields[spec.field];
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (spec.fallback) {
    return credential;
  }
  throw new AppError(
    "PLUGIN_INVALID_REQUEST",
    `网盘凭据缺少字段 ${spec.field}。`
  );
}

function appendCookie(headers: Headers, name: string, value: string): void {
  const normalized = name.trim();
  if (
    !normalized ||
    /[\r\n;]/.test(normalized) ||
    /[\r\n]/.test(value)
  ) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "Cookie 认证参数不合法。"
    );
  }
  const current = headers.get("cookie");
  headers.set(
    "cookie",
    current ? `${current}; ${normalized}=${value}` : `${normalized}=${value}`
  );
}

export function applyCredentialAuth(input: {
  url: URL;
  headers: Headers;
  auth: CloudRequestAuth;
  credential: string;
  credentialType: CredentialType;
}): void {
  const { auth, headers, credentialType, credential } = input;
  if (auth.mode === "cookie") {
    if (
      credentialType !== "cookie" &&
      !auth.field &&
      !auth.fallback
    ) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "该网盘账号不是 Cookie 凭据。"
      );
    }
    const value = credentialFieldValue(credential, auth);
    headers.set("cookie", auth.name ? `${auth.name}=${value}` : value);
    return;
  }
  if (auth.mode === "bearer") {
    if (
      credentialType === "cookie" &&
      !auth.field &&
      !auth.fallback
    ) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "该网盘账号不是 Token 凭据。"
      );
    }
    const value = credentialFieldValue(credential, auth);
    headers.set("authorization", `Bearer ${value}`);
    return;
  }
  if (auth.mode === "header") {
    const header = auth.header.trim().toLowerCase();
    if (!isHeaderToken(header) || isForbiddenRequestHeader(header)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "插件认证请求头不合法。"
      );
    }
    const value = credentialFieldValue(credential, auth);
    const prefix = auth.prefix?.trim();
    headers.set(header, prefix ? `${prefix} ${value}` : value);
    return;
  }

  const fields = parseCredentialFields(credential);
  if (auth.bearer) {
    headers.set(
      "authorization",
      `Bearer ${credentialFieldValue(credential, auth.bearer, fields)}`
    );
  }
  for (const [name, spec] of Object.entries(auth.headers ?? {})) {
    const header = name.trim().toLowerCase();
    if (!isHeaderToken(header) || isForbiddenRequestHeader(header)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "插件认证请求头不合法。"
      );
    }
    const value = credentialFieldValue(credential, spec, fields);
    const prefix = spec.prefix?.trim();
    headers.set(header, prefix ? `${prefix} ${value}` : value);
  }
  for (const [name, spec] of Object.entries(auth.cookies ?? {})) {
    const value = credentialFieldValue(credential, spec, fields);
    appendCookie(headers, name, value);
  }
  for (const [name, field] of Object.entries(auth.query ?? {})) {
    const value = credentialFieldValue(credential, { field }, fields);
    input.url.searchParams.set(name, value);
  }
}

export function applyCredentialBodyAuth(input: {
  body: string;
  auth: Extract<CloudRequestAuth, { mode: "custom" }>;
  credential: string;
}): string {
  const specs = Object.entries(input.auth.body ?? {});
  if (specs.length === 0) {
    return input.body;
  }
  const fields = parseCredentialFields(input.credential);
  const values = specs.map(
    ([key, spec]) =>
      [
        key,
        credentialFieldValue(input.credential, spec, fields)
      ] as const
  );
  const trimmed = input.body.trim();
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "插件认证请求体不是合法 JSON。",
        { cause: error }
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "插件认证请求体必须是 JSON 对象。"
      );
    }
    const body = { ...(parsed as Record<string, unknown>) };
    for (const [key, value] of values) {
      body[key] = value;
    }
    return JSON.stringify(body);
  }
  const params = new URLSearchParams(input.body);
  for (const [key, value] of values) {
    params.set(key, value);
  }
  return params.toString();
}
