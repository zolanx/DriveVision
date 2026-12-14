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
  moveFiles(fileIds: string[], targetFolderId: string): Promise<void>;
  renameFile(fileId: string, name: string): Promise<void>;
  deleteFiles(fileIds: string[]): Promise<void>;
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

export function resolveCredentialValue(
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
  throw new Error(`凭据缺少字段 ${spec.field}。`);
}

export function applyCloudRequestAuth(input: {
  url: URL;
  headers: Headers;
  auth: CloudRequestAuth;
  credential: string;
  credentialType: CredentialType;
}): { bodyFields: Array<[string, string]> } {
  const { auth, headers, credential, credentialType, url } = input;
  const fields = parseCredentialFields(credential);
  const value = (spec: CloudCredentialFieldSpec) =>
    resolveCredentialValue(credential, spec, fields);
  if (auth.mode === "cookie") {
    if (
      credentialType !== "cookie" &&
      !auth.field &&
      !auth.fallback
    ) {
      throw new Error("该网盘账号不是 Cookie 凭据。");
    }
    const cookie = value(auth);
    headers.set("cookie", auth.name ? `${auth.name}=${cookie}` : cookie);
    return { bodyFields: [] };
  }
  if (auth.mode === "bearer") {
    if (
      credentialType === "cookie" &&
      !auth.field &&
      !auth.fallback
    ) {
      throw new Error("该网盘账号不是 Token 凭据。");
    }
    headers.set("authorization", `Bearer ${value(auth)}`);
    return { bodyFields: [] };
  }
  if (auth.mode === "header") {
    const header = auth.header.trim().toLowerCase();
    if (!header) {
      throw new Error("认证请求头不合法。");
    }
    const prefix = auth.prefix?.trim();
    headers.set(
      header,
      prefix ? `${prefix} ${value(auth)}` : value(auth)
    );
    return { bodyFields: [] };
  }
  if (auth.bearer) {
    headers.set("authorization", `Bearer ${value(auth.bearer)}`);
  }
  for (const [name, spec] of Object.entries(auth.headers ?? {})) {
    const header = name.trim().toLowerCase();
    if (!header) {
      throw new Error("认证请求头不合法。");
    }
    const prefix = spec.prefix?.trim();
    headers.set(
      header,
      prefix ? `${prefix} ${value(spec)}` : value(spec)
    );
  }
  for (const [name, spec] of Object.entries(auth.cookies ?? {})) {
    const cookieValue = value(spec);
    const current = headers.get("cookie");
    headers.set(
      "cookie",
      current
        ? `${current}; ${name}=${cookieValue}`
        : `${name}=${cookieValue}`
    );
  }
  for (const [name, field] of Object.entries(auth.query ?? {})) {
    url.searchParams.set(name, value({ field }));
  }
  return {
    bodyFields: Object.entries(auth.body ?? {}).map(
      ([name, spec]) => [name, value(spec)] as [string, string]
    )
  };
}
