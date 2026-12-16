import "server-only";
import {
  AppError,
  isAppError,
  type CloudDriveAdapter,
  type CloudFile,
  type CloudQuota,
  type CloudShareFile,
  type CloudShareInfo,
  type CloudStreamSource,
  type CredentialType
} from "@drivevision/core";
import { queryOne } from "./db.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";
import {
  beginPluginCloudLoginSession,
  bindPluginCloudLoginReconnectAccount,
  finishPluginCloudLoginSession
} from "./plugin-host-proxy.server";

const REQUEST_TIMEOUT_MS = 120_000;
const LOGIN_TIMEOUT_MS = 45_000;

interface PluginCloudDriveOptions {
  capabilityId: string;
  accountId: number;
}

export interface PluginLoginStartResult {
  sessionId: string;
  url: string;
  expiresAt?: string;
  client?: string | null;
}

export type PluginLoginPollResult =
  | { status: "pending" | "scanned" | "expired"; state?: unknown }
  | { status: "success"; accountId: number };

export interface PluginLoginVerifyInput {
  capabilityId: string;
  credential: string;
  credentialType: CredentialType;
  displayName?: string | null;
  reconnectAccountId?: number;
}

export async function pluginCloudLoginStart(
  capabilityId: string,
  client?: string,
  options: { reconnectAccountId?: number } = {}
): Promise<PluginLoginStartResult> {
  const result = await callPlugin<PluginLoginStartResult>(
    capabilityId,
    "cloudClient.login.start",
    { capabilityId, client: client ?? null },
    LOGIN_TIMEOUT_MS
  );
  if (options.reconnectAccountId !== undefined) {
    bindPluginCloudLoginReconnectAccount({
      sessionId: result.sessionId,
      capabilityId,
      reconnectAccountId: options.reconnectAccountId
    });
  }
  return result;
}

export async function pluginCloudLoginPoll(
  capabilityId: string,
  sessionId: string
): Promise<PluginLoginPollResult> {
  return callPlugin<PluginLoginPollResult>(
    capabilityId,
    "cloudClient.login.poll",
    { capabilityId, sessionId },
    LOGIN_TIMEOUT_MS
  );
}

export async function pluginCloudLoginVerify(
  input: PluginLoginVerifyInput
): Promise<{ accountId: number }> {
  const runtime = await loadCloudClientRuntime(input.capabilityId);
  const session = await beginPluginCloudLoginSession({
    pluginId: runtime.pluginId,
    capabilityId: input.capabilityId,
    credentialType: input.credentialType,
    credential: input.credential,
    reconnectAccountId: input.reconnectAccountId
  });
  try {
    return await callRuntimePlugin<{ accountId: number }>(
      runtime,
      "cloudClient.login.verify",
      {
        capabilityId: input.capabilityId,
        sessionId: session.sessionId,
        displayName: input.displayName ?? null
      },
      REQUEST_TIMEOUT_MS
    );
  } finally {
    await finishPluginCloudLoginSession({
      pluginId: runtime.pluginId,
      sessionId: session.sessionId
    }).catch(() => undefined);
  }
}

export function createWebCloudDriveClient(
  options: PluginCloudDriveOptions
): CloudDriveAdapter {
  return new PluginCloudDriveAdapter(options);
}

class PluginCloudDriveAdapter implements CloudDriveAdapter {
  constructor(private readonly options: PluginCloudDriveOptions) {}

  listFiles(parentId?: string, pageSize?: number): Promise<CloudFile[]> {
    return this.request<CloudFile[]>("listFiles", { parentId, pageSize });
  }

  listAllFiles(parentId?: string): Promise<CloudFile[]> {
    return this.request<CloudFile[]>("listAllFiles", { parentId });
  }

  resolveFolderPath(path: string): Promise<string | null> {
    return this.request<string | null>("resolveFolderPath", { path });
  }

  ensureFolderPath(path: string): Promise<string> {
    return this.request<string>("ensureFolderPath", { path });
  }

  getShareInfo(
    shareUrl: string,
    passcode?: string | null
  ): Promise<CloudShareInfo> {
    return this.request<CloudShareInfo>("getShareInfo", {
      shareUrl,
      passcode
    });
  }

  saveShare(input: {
    share: CloudShareInfo;
    targetFolderId: string;
    files?: CloudShareFile[];
  }): Promise<{ taskId: string | null; savedFolderName: string | null }> {
    return this.request("saveShare", input);
  }

  moveFiles(
    fileIds: string[],
    targetFolderId: string,
    isFolderByFileId?: Record<string, boolean>
  ): Promise<void> {
    return this.request<void>("moveFiles", {
      fileIds,
      targetFolderId,
      isFolderByFileId
    });
  }

  renameFile(fileId: string, name: string): Promise<void> {
    return this.request<void>("renameFile", { fileId, name });
  }

  deleteFiles(
    fileIds: string[],
    isFolderByFileId?: Record<string, boolean>
  ): Promise<void> {
    return this.request<void>("deleteFiles", { fileIds, isFolderByFileId });
  }

  getStreamSource(fileId: string): Promise<CloudStreamSource> {
    return this.request<CloudStreamSource>("getStreamSource", { fileId });
  }

  getTranscodedStreamSource(
    fileId: string
  ): Promise<CloudStreamSource | null> {
    return this.request<CloudStreamSource | null>(
      "getTranscodedStreamSource",
      { fileId }
    );
  }

  getQuota(): Promise<CloudQuota> {
    return this.request<CloudQuota>("getQuota", {});
  }

  validate(): Promise<CloudQuota> {
    return this.request<CloudQuota>("validate", {});
  }

  private request<T>(
    action: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    return callPlugin<T>(
      this.options.capabilityId,
      "cloudClient.request",
      {
        capabilityId: this.options.capabilityId,
        accountId: this.options.accountId,
        action,
        payload
      },
      REQUEST_TIMEOUT_MS
    );
  }
}

async function callPlugin<T>(
  capabilityId: string,
  method: string,
  params: unknown,
  timeoutMs: number
): Promise<T> {
  try {
    const runtime = await loadCloudClientRuntime(capabilityId);
    return await callRuntimePlugin<T>(runtime, method, params, timeoutMs);
  } catch (error) {
    throw mapPluginError(error);
  }
}

async function loadCloudClientRuntime(capabilityId: string) {
  const capability = await queryOne<{ plugin_id: string }>(
    `select capability.plugin_id
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.capability_id = $1
       and capability.type = 'cloud-client'
       and capability.status = 'active'
       and installation.status = 'installed'`,
    [capabilityId]
  );
  if (!capability) {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      "网盘客户端插件尚未安装或能力未注册。"
    );
  }
  return loadRuntimePluginPackage(capability.plugin_id, {
    requireEnabled: true
  });
}

function mapPluginError(error: unknown): AppError {
  if (!isAppError(error)) {
    return new AppError(
      "PLUGIN_WORKER_ERROR",
      error instanceof Error ? error.message : "网盘插件执行失败。",
      { cause: error }
    );
  }
  const details = isRecord(error.details) ? error.details : {};
  const data = isRecord(details.data) ? details.data : {};
  const code = data.code ?? details.code;
  if (typeof code === "string" && code.startsWith("CLOUD_CLIENT_")) {
    return new AppError(code, error.message, { details });
  }
  if (
    code === "SHARE_INVALID" ||
    code === "RATE_LIMITED" ||
    code === "QUOTA_EXCEEDED"
  ) {
    return new AppError(code, error.message, { details });
  }
  return error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
