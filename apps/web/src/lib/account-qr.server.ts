import "server-only";
import QRCode from "qrcode";
import {
  AppError,
  type CloudClientId
} from "@drivevision/core";
import {
  assertCloudClientEnabled,
  listCloudAccounts,
  type CloudAccountSummary
} from "./cloud-accounts.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import {
  pluginCloudLoginPoll,
  pluginCloudLoginStart
} from "./plugin-cloud-drive.server";

type CloudAccountQrSession = {
  cloudClientId: CloudClientId;
  createdAt: number;
};

export type CloudAccountQrPollResult =
  | { status: "pending" | "scanned" | "expired" }
  | { status: "success"; account: CloudAccountSummary };

declare global {
  // eslint-disable-next-line no-var
  var driveVisionCloudAccountQrSessions:
    | Map<string, CloudAccountQrSession>
    | undefined;
}

const SESSION_TTL_MS = 9 * 60 * 1000;

function sessions(): Map<string, CloudAccountQrSession> {
  globalThis.driveVisionCloudAccountQrSessions ??= new Map();
  return globalThis.driveVisionCloudAccountQrSessions;
}

export async function startCloudAccountQrLogin(input: {
  cloudClientId: CloudClientId;
  client?: string;
}): Promise<{
  sessionId: string;
  svg: string;
  expiresAt: string;
  cloudClientId: CloudClientId;
  client: string | null;
}> {
  const definitions = await loadCloudClientDefinitions();
  const definition = definitions.find(
    (item) => item.id === input.cloudClientId
  );
  if (!definition || !definition.loginMethods.includes("qr")) {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      "该网盘暂不支持扫码登录。"
    );
  }
  await assertCloudClientEnabled(input.cloudClientId);
  const started = await pluginCloudLoginStart(
    input.cloudClientId,
    input.client
  );
  if (!started.sessionId || !started.url) {
    throw new AppError(
      "CLOUD_CLIENT_UPSTREAM_ERROR",
      "网盘插件未返回登录会话或二维码地址。"
    );
  }
  sessions().set(started.sessionId, {
    cloudClientId: input.cloudClientId,
    createdAt: Date.now()
  });
  cleanup();
  let svg: string;
  try {
    svg = await QRCode.toString(started.url, {
      type: "svg",
      margin: 1,
      width: 260,
      color: { dark: "#111111", light: "#ffffff" }
    });
  } catch (error) {
    sessions().delete(started.sessionId);
    throw new AppError("INTERNAL_ERROR", "登录二维码生成失败。", {
      cause: error
    });
  }
  return {
    sessionId: started.sessionId,
    svg,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    cloudClientId: input.cloudClientId,
    client: started.client ?? input.client ?? null
  };
}

export async function pollCloudAccountQrLogin(
  sessionId: string
): Promise<CloudAccountQrPollResult> {
  const session = sessions().get(sessionId);
  if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions().delete(sessionId);
    return { status: "expired" };
  }
  const result = await pluginCloudLoginPoll(
    session.cloudClientId,
    sessionId
  );
  if (result.status === "expired") {
    sessions().delete(sessionId);
    return { status: "expired" };
  }
  if (result.status !== "success") {
    return { status: result.status };
  }
  const accounts = await listCloudAccounts();
  const account = accounts.find((item) => item.id === result.accountId);
  if (!account) {
    throw new AppError(
      "INTERNAL_ERROR",
      "扫码登录成功但账号读取失败。"
    );
  }
  sessions().delete(sessionId);
  return { status: "success", account };
}

function cleanup(): void {
  const now = Date.now();
  for (const [id, session] of sessions()) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      sessions().delete(id);
    }
  }
}
