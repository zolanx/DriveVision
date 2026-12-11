import "server-only";
import {
  AppError,
  JyingClient,
  PanSouClient,
} from "@drivevision/core";

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new AppError("INTERNAL_ERROR", `缺少环境变量 ${name}。`);
  }
  return value;
}

export function getEncryptionKey(): string {
  return requireEnv("CREDENTIAL_ENCRYPTION_KEY");
}

let panSouClient: PanSouClient | null = null;
let panSouBaseUrl = "";

export function getPanSouClient(baseUrl: string): PanSouClient {
  const normalizedBaseUrl = baseUrl.trim() || "https://pansou.app";
  if (!panSouClient || panSouBaseUrl !== normalizedBaseUrl) {
    panSouClient = new PanSouClient({ baseUrl: normalizedBaseUrl });
    panSouBaseUrl = normalizedBaseUrl;
  }
  return panSouClient;
}

let jyingClient: JyingClient | null = null;
let jyingApiKey = "";

export function getJyingClient(apiKey: string): JyingClient {
  const normalizedApiKey = apiKey.trim();
  if (!normalizedApiKey) {
    throw new AppError(
      "SEARCH_UPSTREAM_ERROR",
      "尚未配置聚影 API Key，请在设置中填写。"
    );
  }
  if (!jyingClient || jyingApiKey !== normalizedApiKey) {
    jyingClient = new JyingClient({ apiKey: normalizedApiKey });
    jyingApiKey = normalizedApiKey;
  }
  return jyingClient;
}

export function getRuntimeEnvStatus(): Array<{ name: string; configured: boolean }> {
  return [
    "DATABASE_URL",
    "ADMIN_USERNAME",
    "ADMIN_PASSWORD",
    "CREDENTIAL_ENCRYPTION_KEY"
  ].map((name) => ({ name, configured: Boolean(process.env[name]?.trim()) }));
}
