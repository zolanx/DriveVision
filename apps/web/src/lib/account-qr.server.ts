import "server-only";
import { randomUUID } from "node:crypto";
import QRCode from "qrcode";
import {
  AppError,
  PAN115_QR_CLIENTS,
  Pan115QrLogin,
  QuarkQrLogin,
  UcQrLogin,
  getCloudClientDefinition,
  type Pan115QrClient,
  type Pan115QrSession,
  type CloudClientId,
  type UcQrSession
} from "@drivevision/core";
import {
  assertCloudClientEnabled,
  saveCloudAccount,
  type CloudAccountSummary
} from "./cloud-accounts.server";

export type CloudAccountQrClient = "pan115" | "quark" | "uc";

type CloudAccountQrSession = {
  cloudClientId: CloudAccountQrClient;
  createdAt: number;
  completing: boolean;
  login:
    | { kind: "pan115"; session: Pan115QrSession }
    | { kind: "quark"; token: string }
    | { kind: "uc"; session: UcQrSession };
};

export type CloudAccountQrPollResult =
  | { status: "pending" | "scanned" | "expired" }
  | { status: "success"; account: CloudAccountSummary };

declare global {
  // eslint-disable-next-line no-var
  var driveVisionCloudAccountQrSessions: Map<string, CloudAccountQrSession> | undefined;
}

const SESSION_TTL_MS = 6 * 60 * 1000;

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
  cloudClientId: CloudAccountQrClient;
  client: Pan115QrClient | null;
}> {
  const cloudClientId = requireQrClient(input.cloudClientId);
  await assertCloudClientEnabled(cloudClientId);
  const client = cloudClientId === "pan115" ? requirePan115Client(input.client) : null;
  let login: CloudAccountQrSession["login"];
  let qrUrl: string;
  if (cloudClientId === "pan115") {
    const started = await new Pan115QrLogin().start(client ?? "alipaymini");
    login = { kind: "pan115", session: started.session };
    qrUrl = started.url;
  } else if (cloudClientId === "quark") {
    const started = await new QuarkQrLogin().start();
    login = { kind: "quark", token: started.token };
    qrUrl = started.url;
  } else {
    const started = await new UcQrLogin().start();
    login = { kind: "uc", session: started.session };
    qrUrl = started.url;
  }
  const sessionId = randomUUID();
  sessions().set(sessionId, {
    cloudClientId,
    createdAt: Date.now(),
    completing: false,
    login
  });
  cleanup();
  let svg: string;
  try {
    svg = await QRCode.toString(qrUrl, {
      type: "svg",
      margin: 1,
      width: 260,
      color: { dark: "#111111", light: "#ffffff" }
    });
  } catch (error) {
    sessions().delete(sessionId);
    throw new AppError("INTERNAL_ERROR", "登录二维码生成失败。", {
      cause: error
    });
  }
  return {
    sessionId,
    svg,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    cloudClientId,
    client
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
  if (session.completing) {
    return { status: "pending" };
  }
  let result:
    | { status: "pending" | "scanned" | "expired" }
    | { status: "success"; cookie: string };
  if (session.login.kind === "pan115") {
    result = await new Pan115QrLogin().poll(session.login.session);
  } else if (session.login.kind === "quark") {
    result = await new QuarkQrLogin().poll(session.login.token);
  } else {
    result = await new UcQrLogin().poll(session.login.session);
  }
  if (result.status === "expired") {
    sessions().delete(sessionId);
    return { status: "expired" };
  }
  if (result.status !== "success") {
    return { status: result.status };
  }
  session.completing = true;
  try {
    const account = await saveCloudAccount({
      cloudClientId: session.cloudClientId,
      credential: result.cookie,
      credentialType: "cookie"
    });
    sessions().delete(sessionId);
    return { status: "success", account };
  } catch (error) {
    session.completing = false;
    throw error;
  }
}

function requireQrClient(cloudClientId: CloudClientId): CloudAccountQrClient {
  if (cloudClientId === "pan115" || cloudClientId === "quark" || cloudClientId === "uc") {
    const definition = getCloudClientDefinition(cloudClientId);
    if (!definition.available) {
      throw new AppError(
        "CLOUD_CLIENT_NOT_SUPPORTED",
        `${definition.name}适配器尚未接入。`
      );
    }
    return cloudClientId;
  }
  throw new AppError("CLOUD_CLIENT_NOT_SUPPORTED", "该网盘暂不支持扫码登录。");
}

function requirePan115Client(value: string | undefined): Pan115QrClient {
  if (!value) {
    return "alipaymini";
  }
  const found = PAN115_QR_CLIENTS.find((client) => client.id === value);
  if (!found) {
    throw new AppError("VALIDATION_ERROR", "不支持的 115 扫码客户端。");
  }
  return found.id;
}

function cleanup(): void {
  const now = Date.now();
  for (const [id, session] of sessions()) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      sessions().delete(id);
    }
  }
}
