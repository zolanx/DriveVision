import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  AppError,
  applyCredentialAuth,
  applyCredentialBodyAuth,
  decryptSecret,
  encryptSecret,
  isAppError,
  isForbiddenRequestHeader,
  isPrivateHostname,
  isUrlAllowedByPluginPermissions,
  type PluginHttpResponse,
  type PluginPackageManifest,
  type CredentialType
} from "@drivevision/core";
import { z } from "zod";
import { getEncryptionKey } from "./env.server";
import { query, queryOne } from "./db.server";
import { recordPluginAudit } from "./plugin-audit.server";
import { createLogger } from "./logger.server";
import {
  clearPluginKv,
  deletePluginKv,
  deletePluginSecret,
  getPluginKv,
  getPluginKvUsage,
  getPluginSecret,
  listPluginKv,
  listPluginSecretKeys,
  setPluginKv,
  setPluginSecret
} from "./plugin-data.server";
import { createPluginHttpClient } from "./plugin-http.server";
import {
  listPluginCapabilities,
  replacePluginCapabilities
} from "./plugin-capabilities.server";
import {
  createPluginMetadataService,
  createPluginSubscriptionService
} from "./plugin-services.server";
import { emitNotification } from "./notifications.server";
import { getSettings } from "./settings.server";

const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_REQUEST_BODY_BYTES = 1 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_SET_COOKIE_HEADERS = 100;
const LOGIN_SESSION_TTL_MS = 10 * 60_000;
const MAX_LOGIN_SESSIONS = 100;
const MAX_LOGIN_COOKIES = 100;
const MAX_LOGIN_COOKIE_BYTES = 64 * 1024;
const MAX_LOGIN_STATE_BYTES = 64 * 1024;
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HOST_ERROR_CODE = -32000;
const credentialFieldSchema = z
  .object({
    field: z.string().trim().min(1).max(128).optional(),
    fallbackToRaw: z.boolean().optional()
  })
  .strict();

const cloudAuthSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("cookie"),
      name: z.string().trim().min(1).max(128).optional(),
      field: z.string().trim().min(1).max(128).optional(),
      fallbackToRaw: z.boolean().optional()
    })
    .strict(),
  z
    .object({
      mode: z.literal("bearer"),
      field: z.string().trim().min(1).max(128).optional(),
      fallbackToRaw: z.boolean().optional()
    })
    .strict(),
  z
    .object({
      mode: z.literal("header"),
      header: z.string().trim().min(1).max(128),
      prefix: z.string().max(200).optional(),
      field: z.string().trim().min(1).max(128).optional(),
      fallbackToRaw: z.boolean().optional()
    })
    .strict(),
  z
    .object({
      mode: z.literal("custom"),
      bearer: credentialFieldSchema.optional(),
      headers: z
        .record(
          z.string().trim().min(1).max(128),
          credentialFieldSchema.extend({
            prefix: z.string().max(200).optional()
          })
        )
        .optional(),
      cookies: z
        .record(
          z.string().trim().min(1).max(128),
          credentialFieldSchema
        )
        .optional(),
      query: z
        .record(
          z.string().trim().min(1).max(128),
          z.string().trim().min(1).max(128)
        )
        .optional(),
      body: z
        .record(
          z.string().trim().min(1).max(128),
          credentialFieldSchema
        )
        .optional()
    })
    .strict()
]);

const cloudAccountRequestSchema = z
  .object({
    accountId: z.number().int().positive(),
    url: z.string().trim().min(1).max(4_096),
    method: z.enum(["GET", "POST"]).default("GET"),
    headers: z
      .record(
        z.string().trim().min(1).max(128),
        z.string().max(2_000)
      )
      .optional(),
    body: z.string().optional(),
    auth: cloudAuthSchema.optional(),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_TIMEOUT_MS)
      .max(MAX_TIMEOUT_MS)
      .optional(),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_RESPONSE_BYTES)
      .optional(),
    followRedirects: z.boolean().optional()
  })
  .strict();

const cloudCredentialUpdateSchema = z
  .object({
    accountId: z.number().int().positive(),
    credentialType: z.enum(["cookie", "token", "sson"]).optional(),
    credential: z.string().max(MAX_LOGIN_COOKIE_BYTES).optional(),
    fields: z
      .record(
        z.string().trim().min(1).max(128),
        z.union([z.string().max(64 * 1024), z.number(), z.boolean(), z.null()])
      )
      .optional()
  })
  .strict()
  .refine(
    (value) =>
      value.credential !== undefined ||
      (value.fields && Object.keys(value.fields).length > 0),
    "凭据更新必须提供 credential 或 fields。"
  );

const cloudAccountListSchema = z
  .object({
    status: z.enum(["connected", "expired", "disabled"]).optional()
  })
  .strict();

const cloudLoginStartSchema = z
  .object({
    capabilityId: z.string().trim().min(1).max(128).optional(),
    credentialType: z.enum(["cookie", "token", "sson"]).optional()
  })
  .strict();

const cloudLoginRequestSchema = z
  .object({
    sessionId: z.string().uuid(),
    url: z.string().trim().min(1).max(4_096),
    method: z.enum(["GET", "POST"]).default("GET"),
    headers: z
      .record(
        z.string().trim().min(1).max(128),
        z.string().max(2_000)
      )
      .optional(),
    body: z.string().optional(),
    auth: cloudAuthSchema.optional(),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_TIMEOUT_MS)
      .max(MAX_TIMEOUT_MS)
      .optional(),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_RESPONSE_BYTES)
      .optional(),
    followRedirects: z.boolean().optional()
  })
  .strict();

const cloudLoginCompleteSchema = z
  .object({
    sessionId: z.string().uuid(),
    capabilityId: z.string().trim().min(1).max(128).optional(),
    externalAccountId: z.string().trim().min(1).max(255).optional(),
    displayName: z.string().trim().min(1).max(100).nullable().optional(),
    credential: z.string().max(MAX_LOGIN_COOKIE_BYTES).optional(),
    quotaTotal: z.number().int().nonnegative().nullable().optional(),
    quotaUsed: z.number().int().nonnegative().nullable().optional()
  })
  .strict();

const cloudLoginCredentialSetSchema = z
  .object({
    sessionId: z.string().uuid(),
    credential: z.string().trim().min(8).max(MAX_LOGIN_COOKIE_BYTES)
  })
  .strict();

const cloudLoginStateGetSchema = z
  .object({
    sessionId: z.string().uuid()
  })
  .strict();

const cloudLoginStateSetSchema = z
  .object({
    sessionId: z.string().uuid(),
    state: z.unknown().refine(
      (value) => value !== undefined,
      "登录状态不能为空。"
    )
  })
  .strict();

const cloudFilesListSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional()
  })
  .strict();

const notificationDeliveriesListSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional()
  })
  .strict();

const notificationDeliveriesDeleteSchema = z
  .object({
    capabilityId: z.string().trim().min(1).max(128).optional(),
    before: z.string().datetime().optional()
  })
  .strict();

const storageScopeSchema = z
  .object({
    collection: z.string().trim().min(1).max(64),
    key: z.string().trim().min(1).max(256)
  })
  .strict();

const storageListSchema = z
  .object({
    collection: z.string().trim().min(1).max(64),
    limit: z.number().int().min(1).max(5_000).optional()
  })
  .strict();

const storageClearSchema = z
  .object({
    collection: z.string().trim().min(1).max(64).optional()
  })
  .strict();

const secretKeySchema = z
  .object({
    key: z.string().trim().min(1).max(256)
  })
  .strict();

const secretSetSchema = z
  .object({
    key: z.string().trim().min(1).max(256),
    value: z.string().max(64 * 1024)
  })
  .strict();

const loggerWriteSchema = z
  .object({
    level: z.enum(["debug", "info", "warning", "error"]),
    message: z.string().trim().min(1).max(2_000),
    details: z.unknown().optional()
  })
  .strict();

const httpRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(4_096),
    method: z.enum(["GET", "POST"]).default("GET"),
    headers: z
      .record(z.string().trim().min(1).max(128), z.string().max(2_000))
      .optional(),
    body: z.string().optional(),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_TIMEOUT_MS)
      .max(MAX_TIMEOUT_MS)
      .optional(),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_RESPONSE_BYTES)
      .optional()
  })
  .strict();

const metadataSearchSchema = z
  .object({
    source: z.string().trim().min(1).max(64),
    query: z.string().trim().min(1).max(200),
    page: z.number().int().min(1).max(100).optional()
  })
  .strict();

const metadataDetailSchema = z
  .object({
    source: z.string().trim().min(1).max(64),
    mediaType: z.enum(["movie", "tv"]),
    externalId: z.string().trim().min(1).max(200)
  })
  .strict();

const metadataSeasonSchema = z
  .object({
    source: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    seasonNumber: z.number().int().min(0).max(999)
  })
  .strict();

const subscriptionSubscriberSchema = z
  .object({
    source: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(120).nullable()
  })
  .strict();

const metadataEpisodeSchema = z.object({
  seasonNumber: z.number().int().min(0).max(999),
  episodeNumber: z.number().int().min(0).max(9_999),
  title: z.string().max(1_000),
  overview: z.string().max(20_000),
  airDate: z.string().max(64).nullable(),
  runtime: z.number().int().min(0).nullable(),
  stillPath: z.string().max(2_000).nullable()
});

const subscriptionIdentitySchema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumber: z.number().int().min(0).max(999),
    title: z.string().trim().min(1).max(500),
    year: z.number().int().min(0).max(9_999).nullable()
  })
  .strict();

const subscriptionEnsureMovieSchema = subscriptionIdentitySchema
  .extend({
    subscriber: subscriptionSubscriberSchema
  })
  .strict();

const subscriptionEnsureTvSchema = subscriptionIdentitySchema
  .extend({
    subscriber: subscriptionSubscriberSchema,
    episodes: z.array(metadataEpisodeSchema).max(5_000)
  })
  .strict();

const subscriptionEnsureFromMetadataSchema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumbers: z
      .array(z.number().int().min(0).max(999))
      .min(1)
      .max(200)
      .optional(),
    subscriber: subscriptionSubscriberSchema,
    idempotencyKey: z.string().trim().min(1).max(200)
  })
  .strict();

const notificationEmitSchema = z
  .object({
    severity: z.enum(["info", "warning", "error"]).optional(),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(2_000),
    linkPath: z.string().trim().max(500).nullable().optional(),
    dedupeKey: z.string().trim().min(1).max(200).optional(),
    metadata: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const auditRecordSchema = z
  .object({
    action: z.string().trim().min(1).max(120),
    detail: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

export type CloudAuth = z.infer<typeof cloudAuthSchema>;
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type HostnameResolver = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export interface PluginHostDependencies {
  fetchImpl?: FetchLike;
  resolveHostname?: HostnameResolver;
}

export type PluginHostCallHandler = (
  method: string,
  params: unknown
) => Promise<unknown>;

export interface PluginHostContext {
  pluginId: string;
  pluginVersion: string;
  manifest: PluginPackageManifest;
  dependencies?: PluginHostDependencies;
}

interface CloudAccountRow {
  id: number;
  cloud_client_id: string;
  credential_type: "cookie" | "token" | "sson";
  display_name: string;
  status: "connected" | "expired" | "disabled";
  quota_total: number | null;
  quota_used: number | null;
  last_checked_at: Date | string | null;
  credential_encrypted: string;
}

interface LoginCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expiresAt: number | null;
  createdAt: number;
}

interface PluginLoginSession {
  id: string;
  pluginId: string;
  capabilityId: string;
  credentialType: CredentialType;
  credential: string | null;
  cookies: Map<string, LoginCookie>;
  state: unknown;
  reconnectAccountId: number | null;
  createdAt: number;
  expiresAt: number;
}

export interface PluginLoginSessionHandle {
  sessionId: string;
  capabilityId: string;
  credentialType: CredentialType;
  expiresAt: string;
}

declare global {
  // eslint-disable-next-line no-var
  var driveVisionPluginLoginSessions:
    | Map<string, PluginLoginSession>
    | undefined;
}

export function createPluginHostCallHandler(
  context: PluginHostContext
): PluginHostCallHandler {
  return (method, params) =>
    handlePluginHostCall({
      ...context,
      method,
      params
    });
}

export async function handlePluginHostCall(
  input: PluginHostContext & {
    method: string;
    params: unknown;
  }
): Promise<unknown> {
  switch (input.method) {
    case "capabilities.replaceAll":
      return replaceHostCapabilities(input);
    case "capabilities.list":
      return listHostCapabilities(input);
    case "storage.get":
      return getHostStorage(input);
    case "storage.set":
      return setHostStorage(input);
    case "storage.delete":
      return deleteHostStorage(input);
    case "storage.list":
      return listHostStorage(input);
    case "storage.clear":
      return clearHostStorage(input);
    case "storage.usage":
      return getHostStorageUsage(input);
    case "secrets.get":
      return getHostSecret(input);
    case "secrets.set":
      return setHostSecret(input);
    case "secrets.delete":
      return deleteHostSecret(input);
    case "secrets.list":
      return listHostSecrets(input);
    case "logger.write":
      return writeHostLog(input);
    case "http.request":
      return requestHostHttp(input);
    case "metadata.search":
      return searchHostMetadata(input);
    case "metadata.detail":
      return detailHostMetadata(input);
    case "metadata.season":
      return seasonHostMetadata(input);
    case "subscriptions.find":
      return findHostSubscription(input);
    case "subscriptions.ensureMovie":
      return ensureHostMovieSubscription(input);
    case "subscriptions.ensureTv":
      return ensureHostTvSubscription(input);
    case "subscriptions.ensureFromMetadata":
      return ensureHostSubscriptionFromMetadata(input);
    case "notifications.emit":
      return emitHostNotification(input);
    case "audit.record":
      return recordHostAudit(input);
    case "cloudAccounts.list":
      assertCloudClientPermission(input.manifest);
      return listPluginCloudAccounts(input);
    case "cloudAccounts.request":
      assertCloudClientPermission(input.manifest);
      return requestPluginCloudAccount(input);
    case "cloudAccounts.updateCredential":
      assertCloudClientPermission(input.manifest);
      return updatePluginCloudCredential(input);
    case "cloudAccounts.login.start":
      assertCloudClientPermission(input.manifest);
      return startPluginCloudLogin(input);
    case "cloudAccounts.login.request":
      assertCloudClientPermission(input.manifest);
      return requestPluginCloudLogin(input);
    case "cloudAccounts.login.credential.set":
      assertCloudClientPermission(input.manifest);
      return setPluginCloudLoginCredential(input);
    case "cloudAccounts.login.state.get":
      assertCloudClientPermission(input.manifest);
      return getPluginCloudLoginState(input);
    case "cloudAccounts.login.state.set":
      assertCloudClientPermission(input.manifest);
      return setPluginCloudLoginState(input);
    case "cloudAccounts.login.complete":
      assertCloudClientPermission(input.manifest);
      return completePluginCloudLogin(input);
    case "cloudFiles.list":
      assertCloudClientPermission(input.manifest);
      return listPluginCloudFiles(input);
    case "notificationChannels.list":
      assertNotificationChannelPermission(input.manifest);
      return listPluginNotificationChannels(input);
    case "notificationDeliveries.list":
      assertNotificationChannelPermission(input.manifest);
      return listPluginNotificationDeliveries(input);
    case "notificationDeliveries.deleteBefore":
      assertNotificationChannelPermission(input.manifest);
      return deletePluginNotificationDeliveries(input);
    default:
      throw new AppError(
        "PLUGIN_UNAUTHORIZED",
        `宿主能力未开放：${input.method}`
      );
  }
}

async function replaceHostCapabilities(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(
    z.object({ capabilities: z.unknown() }).strict(),
    input.params
  );
  const capabilities = await replacePluginCapabilities({
    pluginId: input.pluginId,
    pluginVersion: input.pluginVersion,
    manifest: input.manifest,
    capabilities: params.capabilities
  });
  return { capabilities };
}

async function listHostCapabilities(
  input: PluginHostContext
): Promise<unknown> {
  const capabilities = await listPluginCapabilities({
    pluginId: input.pluginId
  });
  return { capabilities };
}

function assertCloudClientPermission(manifest: PluginPackageManifest): void {
  if (!manifest.permissions.cloudClient) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明网盘客户端能力。");
  }
}

function assertStoragePermission(manifest: PluginPackageManifest): void {
  if (manifest.permissions.storage !== "kv") {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明数据存储能力。");
  }
}

function assertNotificationChannelPermission(
  manifest: PluginPackageManifest
): void {
  if (!manifest.permissions.notificationChannel) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明通知渠道能力。");
  }
}

async function getHostStorage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  const params = parseParams(storageScopeSchema, input.params);
  return getPluginKv(input.pluginId, params.collection, params.key);
}

async function setHostStorage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  const params = parseParams(
    storageScopeSchema.extend({ value: z.unknown() }).strict(),
    input.params
  );
  await setPluginKv(
    input.pluginId,
    params.collection,
    params.key,
    params.value
  );
  return { stored: true };
}

async function deleteHostStorage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  const params = parseParams(storageScopeSchema, input.params);
  return {
    deleted: await deletePluginKv(
      input.pluginId,
      params.collection,
      params.key
    )
  };
}

async function listHostStorage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  const params = parseParams(storageListSchema, input.params);
  return listPluginKv(input.pluginId, params.collection, {
    limit: params.limit
  });
}

async function clearHostStorage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  const params = parseParams(storageClearSchema, input.params);
  return {
    deleted: await clearPluginKv(input.pluginId, params.collection)
  };
}

async function getHostStorageUsage(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertStoragePermission(input.manifest);
  parseParams(z.object({}).strict(), input.params);
  return getPluginKvUsage(input.pluginId);
}

function assertSecretsPermission(manifest: PluginPackageManifest): void {
  if (!manifest.permissions.secrets) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明密钥存储能力。");
  }
}

async function getHostSecret(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSecretsPermission(input.manifest);
  const params = parseParams(secretKeySchema, input.params);
  return { value: await getPluginSecret(input.pluginId, params.key) };
}

async function setHostSecret(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSecretsPermission(input.manifest);
  const params = parseParams(secretSetSchema, input.params);
  await setPluginSecret(input.pluginId, params.key, params.value);
  return { stored: true };
}

async function deleteHostSecret(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSecretsPermission(input.manifest);
  const params = parseParams(secretKeySchema, input.params);
  return {
    deleted: await deletePluginSecret(input.pluginId, params.key)
  };
}

async function listHostSecrets(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSecretsPermission(input.manifest);
  parseParams(z.object({}).strict(), input.params);
  return { keys: await listPluginSecretKeys(input.pluginId) };
}

async function writeHostLog(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(loggerWriteSchema, input.params);
  const logger = createLogger(input.pluginId);
  await logger[params.level](params.message, params.details);
  return null;
}

async function requestHostHttp(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  if (!input.manifest.permissions.http) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明网络请求能力。");
  }
  const params = parseParams(httpRequestSchema, input.params);
  return createPluginHttpClient(input.manifest.permissions.network).request(
    params
  );
}

function assertMetadataPermission(
  manifest: PluginPackageManifest,
  source: string
): void {
  if (!manifest.permissions.metadataSources.includes(source)) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      `插件未声明元数据来源 ${source}。`
    );
  }
}

async function searchHostMetadata(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(metadataSearchSchema, input.params);
  assertMetadataPermission(input.manifest, params.source);
  const service = createPluginMetadataService(await getSettings());
  return service.search(params.source, params.query, params.page);
}

async function detailHostMetadata(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(metadataDetailSchema, input.params);
  assertMetadataPermission(input.manifest, params.source);
  const service = createPluginMetadataService(await getSettings());
  return service.detail(params.source, params.mediaType, params.externalId);
}

async function seasonHostMetadata(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(metadataSeasonSchema, input.params);
  assertMetadataPermission(input.manifest, params.source);
  const service = createPluginMetadataService(await getSettings());
  return service.season(params.source, params.externalId, params.seasonNumber);
}

function assertSubscriptionsPermission(manifest: PluginPackageManifest): void {
  if (!manifest.permissions.subscriptions) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明订阅创建能力。");
  }
}

function assertSubscriptionSource(
  manifest: PluginPackageManifest,
  source: string
): void {
  if (!manifest.permissions.metadataSources.includes(source)) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      `插件未声明订阅来源 ${source}。`
    );
  }
}

async function findHostSubscription(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSubscriptionsPermission(input.manifest);
  const params = parseParams(subscriptionIdentitySchema, input.params);
  assertSubscriptionSource(input.manifest, params.metadataSource);
  return {
    subscriptionId: await createPluginSubscriptionService().find(params)
  };
}

async function ensureHostMovieSubscription(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSubscriptionsPermission(input.manifest);
  const params = parseParams(subscriptionEnsureMovieSchema, input.params);
  assertSubscriptionSource(input.manifest, params.metadataSource);
  return createPluginSubscriptionService().ensureMovie(params);
}

async function ensureHostTvSubscription(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSubscriptionsPermission(input.manifest);
  const params = parseParams(subscriptionEnsureTvSchema, input.params);
  assertSubscriptionSource(input.manifest, params.metadataSource);
  return createPluginSubscriptionService().ensureTv(params);
}

async function ensureHostSubscriptionFromMetadata(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  assertSubscriptionsPermission(input.manifest);
  const params = parseParams(subscriptionEnsureFromMetadataSchema, input.params);
  assertSubscriptionSource(input.manifest, params.metadataSource);
  const result =
    await createPluginSubscriptionService().ensureFromMetadata(params);
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "subscription.ensure_from_metadata",
    actor: "plugin",
    detail: {
      metadataSource: params.metadataSource,
      externalId: params.externalId,
      mediaType: params.mediaType,
      seasonNumbers: params.seasonNumbers ?? null,
      idempotencyKey: params.idempotencyKey,
      status: result.status,
      canonical: result.canonical,
      subscriptions: result.subscriptions
    }
  });
  return result;
}

async function emitHostNotification(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  if (
    !input.manifest.permissions.notifications.includes("plugin.run_finished")
  ) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "插件未声明通知能力。");
  }
  const params = parseParams(notificationEmitSchema, input.params);
  const notificationId = await emitNotification({
    code: "plugin.run_finished",
    title: params.title,
    body: params.body,
    severity: params.severity,
    linkPath: params.linkPath,
    dedupeKey: params.dedupeKey,
    metadata: {
      pluginId: input.pluginId,
      ...(params.metadata ?? {})
    }
  });
  return { notificationId };
}

async function recordHostAudit(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(auditRecordSchema, input.params);
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: params.action,
    actor: "plugin",
    detail: params.detail
  });
  return { recorded: true };
}

async function activeCapabilityIds(
  pluginId: string,
  type: "cloud-client" | "notification-channel"
): Promise<string[]> {
  const result = await query<{ capability_id: string }>(
    `select capability_id
     from plugin_capability
     where plugin_id = $1 and type = $2 and status = 'active'
     order by capability_id`,
    [pluginId, type]
  );
  return result.rows.map((row) => row.capability_id);
}

async function listPluginCloudAccounts(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(cloudAccountListSchema, input.params);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "cloud-client"
  );
  if (capabilityIds.length === 0) {
    return { accounts: [] };
  }
  const result = await query<
    Omit<CloudAccountRow, "credential_encrypted">
  >(
    `select id, cloud_client_id, credential_type, display_name, status,
            quota_total, quota_used, last_checked_at
     from cloud_account
     where cloud_client_id = any($1::text[])
       and ($2::text is null or status = $2)
     order by created_at, id`,
    [capabilityIds, params.status ?? null]
  );
  return {
    accounts: result.rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      credentialType: row.credential_type,
      status: row.status,
      quotaTotal: row.quota_total,
      quotaUsed: row.quota_used,
      lastCheckedAt: row.last_checked_at
        ? new Date(row.last_checked_at).toISOString()
        : null
    }))
  };
}

async function listPluginCloudFiles(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(cloudFilesListSchema, input.params);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "cloud-client"
  );
  if (capabilityIds.length === 0) {
    return { files: [] };
  }
  const result = await query<{
    id: number;
    remote_path: string;
    media_title: string;
    media_type: string;
    season_number: number;
    episode_number: number;
    size: string | null;
    state: string;
    updated_at: Date;
  }>(
    `select cf.id, cf.remote_path, mi.title as media_title,
            mi.media_type, cf.season_number, cf.episode_number,
            cf.size::text as size, cf.state, cf.updated_at
     from cloud_file cf
     join media_item mi on mi.id = cf.media_item_id
     join cloud_account ca on ca.id = cf.cloud_account_id
     where ca.cloud_client_id = any($1::text[])
     order by cf.updated_at desc, cf.id desc
     limit $2`,
    [capabilityIds, params.limit ?? 50]
  );
  return {
    files: result.rows.map((row) => ({
      id: row.id,
      remotePath: row.remote_path,
      mediaTitle: row.media_title,
      mediaType: row.media_type,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      size: row.size,
      state: row.state,
      updatedAt: row.updated_at.toISOString()
    }))
  };
}

async function listPluginNotificationChannels(
  input: PluginHostContext
): Promise<unknown> {
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "notification-channel"
  );
  if (capabilityIds.length === 0) {
    return { channels: [] };
  }
  const result = await query<{
    id: number;
    capability_id: string;
    name: string;
    enabled: boolean;
    event_codes: string[];
    updated_at: Date;
  }>(
    `select id, capability_id, name, enabled, event_codes, updated_at
     from notification_channel
     where capability_id = any($1::text[])
     order by created_at, id`,
    [capabilityIds]
  );
  return {
    channels: result.rows.map((row) => ({
      id: row.id,
      capabilityId: row.capability_id,
      name: row.name,
      enabled: row.enabled,
      eventCodes: row.event_codes,
      updatedAt: row.updated_at.toISOString()
    }))
  };
}

async function listPluginNotificationDeliveries(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(notificationDeliveriesListSchema, input.params);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "notification-channel"
  );
  if (capabilityIds.length === 0) {
    return { deliveries: [] };
  }
  const result = await query<{
    id: number;
    notification_title: string;
    channel_name: string;
    status: string;
    attempts: number;
    error_message: string | null;
    sent_at: Date | null;
    created_at: Date;
  }>(
    `select d.id, n.title as notification_title, c.name as channel_name,
            d.status, d.attempts, d.error_message, d.sent_at, d.created_at
     from notification_delivery d
     join notification n on n.id = d.notification_id
     join notification_channel c on c.id = d.channel_id
     where c.capability_id = any($1::text[])
     order by d.created_at desc, d.id desc
     limit $2`,
    [capabilityIds, params.limit ?? 50]
  );
  return {
    deliveries: result.rows.map((row) => ({
      id: row.id,
      notificationTitle: row.notification_title,
      channelName: row.channel_name,
      status: row.status,
      attempts: row.attempts,
      errorMessage: row.error_message,
      sentAt: row.sent_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString()
    }))
  };
}

async function deletePluginNotificationDeliveries(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(notificationDeliveriesDeleteSchema, input.params);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "notification-channel"
  );
  const capabilityId =
    params.capabilityId ??
    (capabilityIds.length === 1 ? capabilityIds[0] : null);
  if (!capabilityId || !capabilityIds.includes(capabilityId)) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未注册该通知渠道能力。"
    );
  }
  const before = params.before
    ? new Date(params.before)
    : new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000);
  const result = await query(
    `delete from notification_delivery delivery
     using notification_channel channel
     where delivery.channel_id = channel.id
       and channel.capability_id = $1
       and delivery.created_at < $2`,
    [capabilityId, before]
  );
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "notification_delivery.delete_before",
    actor: "plugin",
    detail: {
      capabilityId,
      before: before.toISOString(),
      deleted: result.rowCount ?? 0
    }
  });
  return { deleted: result.rowCount ?? 0 };
}

async function fetchWithRedirectPolicy(input: {
  url: URL;
  method: "GET" | "POST";
  timeoutMs: number;
  followRedirects: boolean;
  networkPermissions: readonly string[];
  fetchImpl?: FetchLike;
  resolveHostname?: HostnameResolver;
  maxBodyBytes: number;
  buildHeaders: (url: URL, sameOrigin: boolean) => Headers;
  buildBody: (sameOrigin: boolean) => string | undefined;
  onResponse?: (
    response: Response,
    url: URL
  ) => Promise<void> | void;
}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  let currentUrl = input.url;
  let method = input.method;
  let sameOrigin = true;
  try {
    for (let hop = 0; ; hop += 1) {
      await assertPublicResolution(currentUrl, input.resolveHostname);
      const body = method === "POST" ? input.buildBody(sameOrigin) : undefined;
      if (
        body &&
        Buffer.byteLength(body, "utf8") > input.maxBodyBytes
      ) {
        throw new AppError("PLUGIN_INVALID_REQUEST", "插件请求体过大。");
      }
      let response: Response;
      try {
        response = await (input.fetchImpl ?? fetch)(currentUrl, {
          method,
          headers: input.buildHeaders(currentUrl, sameOrigin),
          body,
          cache: "no-store",
          redirect: "manual",
          signal: controller.signal
        });
      } catch (error) {
        const timedOut =
          error instanceof DOMException &&
          (error.name === "AbortError" || error.name === "TimeoutError");
        throw new AppError(
          "PLUGIN_UPSTREAM_ERROR",
          timedOut ? "插件网络请求超时。" : "插件网络请求失败。",
          { cause: error, retryable: true }
        );
      }
      await input.onResponse?.(response, currentUrl);
      if (
        !input.followRedirects ||
        !REDIRECT_STATUSES.has(response.status)
      ) {
        return response;
      }
      const location = response.headers.get("location");
      if (!location) {
        return response;
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError(
          "PLUGIN_HTTP_BLOCKED",
          "插件请求重定向次数超过 5 次。"
        );
      }
      const nextUrl = validateRequestUrl(
        new URL(location, currentUrl).toString(),
        input.networkPermissions
      );
      if (nextUrl.origin !== input.url.origin) {
        sameOrigin = false;
      }
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) &&
          method === "POST")
      ) {
        method = "GET";
      }
      await response.body?.cancel().catch(() => undefined);
      currentUrl = nextUrl;
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function requestPluginCloudAccount(
  input: PluginHostContext & { params: unknown }
): Promise<PluginHttpResponse> {
  let params: z.infer<typeof cloudAccountRequestSchema> | null = null;
  let url: URL | null = null;
  let status: number | null = null;
  let errorCode: string | null = null;
  let setCookieUpdated = false;
  try {
    const requestParams = parseParams(
      cloudAccountRequestSchema,
      input.params
    );
    params = requestParams;
    const requestUrl = validateRequestUrl(
      requestParams.url,
      input.manifest.permissions.network
    );
    url = requestUrl;
    const capabilityIds = await activeCapabilityIds(
      input.pluginId,
      "cloud-client"
    );
    const account = await queryOne<CloudAccountRow>(
      `select id, cloud_client_id, credential_type, display_name, status,
              quota_total, quota_used, last_checked_at, credential_encrypted
       from cloud_account
       where id = $1 and cloud_client_id = any($2::text[])`,
      [requestParams.accountId, capabilityIds]
    );
    if (!account) {
      throw new AppError("PLUGIN_UNAUTHORIZED", "网盘账号不属于当前插件。");
    }
    if (account.status !== "connected") {
      throw new AppError(
        "CLOUD_CLIENT_AUTH_EXPIRED",
        "网盘账号需要重新登录。"
      );
    }
    await assertPublicResolution(
      requestUrl,
      input.dependencies?.resolveHostname
    );
    const auth = requestParams.auth ?? { mode: "cookie" as const };
    let credential = decryptCloudCredential(account.credential_encrypted);
    const requestBody = requestParams.body ?? undefined;
    const timeoutMs = requestParams.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = requestParams.maxBytes ?? MAX_RESPONSE_BYTES;
    const response = await fetchWithRedirectPolicy({
      url: requestUrl,
      method: requestParams.method,
      timeoutMs,
      followRedirects: requestParams.followRedirects ?? false,
      networkPermissions: input.manifest.permissions.network,
      fetchImpl: input.dependencies?.fetchImpl,
      resolveHostname: input.dependencies?.resolveHostname,
      maxBodyBytes: MAX_REQUEST_BODY_BYTES,
      buildHeaders: (nextUrl, sameOrigin) =>
        buildRequestHeaders(
          nextUrl,
          requestParams.headers,
          auth,
          account.credential_type,
          credential,
          sameOrigin
        ),
      buildBody: (sameOrigin) => {
        if (!requestBody) {
          return undefined;
        }
        if (sameOrigin && auth.mode === "custom" && auth.body) {
          return applyCredentialBodyAuth({
            body: requestBody,
            auth,
            credential
          });
        }
        return requestBody;
      },
      onResponse: async (redirectResponse) => {
        const setCookies = readSetCookieHeaders(redirectResponse.headers);
        if (
          setCookies.length === 0 ||
          account.credential_type !== "cookie"
        ) {
          return;
        }
        const merged = mergeSetCookies(credential, setCookies);
        if (merged === credential) {
          return;
        }
        credential = merged;
        await query(
          `update cloud_account
           set credential_encrypted = $2, updated_at = now()
           where id = $1`,
          [account.id, encryptSecret(merged, getEncryptionKey())]
        );
        setCookieUpdated = true;
      }
    });
    status = response.status;
    const responseBody = await readLimitedBody(response, maxBytes);
    return {
      status: response.status,
      headers: responseHeaders(response.headers),
      body: responseBody
    };
  } catch (error) {
    const normalized = isAppError(error)
      ? error
      : new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络请求失败。", {
          cause: error,
          retryable: true
        });
    errorCode = normalized.code;
    throw normalized;
  } finally {
    await recordPluginAudit({
      pluginId: input.pluginId,
      action: "cloud_account.request",
      actor: "plugin",
      detail: {
        accountId: params?.accountId ?? null,
        method: params?.method ?? null,
        origin: url?.origin ?? null,
        status,
        errorCode,
        setCookieUpdated
      }
    });
  }
}

async function updatePluginCloudCredential(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(cloudCredentialUpdateSchema, input.params);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "cloud-client"
  );
  const account = await queryOne<CloudAccountRow>(
    `select id, cloud_client_id, credential_type, display_name, status,
            quota_total, quota_used, last_checked_at, credential_encrypted
     from cloud_account
     where id = $1 and cloud_client_id = any($2::text[])`,
    [params.accountId, capabilityIds]
  );
  if (!account) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "网盘账号不属于当前插件。");
  }
  if (account.status !== "connected") {
    throw new AppError(
      "CLOUD_CLIENT_AUTH_EXPIRED",
      "网盘账号需要重新登录。"
    );
  }
  const credentialType = params.credentialType ?? account.credential_type;
  if (credentialType !== account.credential_type) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件不能通过凭据更新改变账号凭据类型。"
    );
  }
  await assertCredentialTypeAllowed(
    input.pluginId,
    account.cloud_client_id,
    credentialType
  );
  const current = decryptCloudCredential(account.credential_encrypted);
  let next = params.credential?.trim() || current;
  if (params.fields) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(current);
    } catch (error) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "当前凭据不是可合并的 JSON 对象。",
        { cause: error }
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "当前凭据不是可合并的 JSON 对象。"
      );
    }
    const fields = { ...(parsed as Record<string, unknown>) };
    for (const [key, value] of Object.entries(params.fields)) {
      if (value === null) {
        delete fields[key];
      } else {
        fields[key] = value;
      }
    }
    next = JSON.stringify(fields);
  }
  if (next.length < 8) {
    throw new AppError("PLUGIN_INVALID_REQUEST", "新的网盘凭据不完整。");
  }
  await query(
    `update cloud_account
     set credential_encrypted = $2, credential_type = $3, updated_at = now()
     where id = $1`,
    [account.id, encryptSecret(next, getEncryptionKey()), credentialType]
  );
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "cloud_account.credential_update",
    actor: "plugin",
    detail: {
      accountId: account.id,
      capabilityId: account.cloud_client_id,
      credentialType,
      mode: params.fields ? "merge" : "replace"
    }
  });
  return { updated: true };
}

async function startPluginCloudLogin(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(cloudLoginStartSchema, input.params);
  await assertPluginAvailableForLogin(input.pluginId);
  const options = await loadCloudClientCapabilityOptions(input.pluginId);
  const capability =
    options.find((item) => item.id === params.capabilityId) ??
    (options.length === 1 ? options[0] : null);
  if (!capability) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未注册该网盘客户端能力。"
    );
  }
  const allowedTypes = capability.credentialTypes;
  const credentialType =
    params.credentialType ?? allowedTypes[0];
  if (
    !credentialType ||
    !allowedTypes.includes(credentialType)
  ) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未声明该登录凭据类型。"
    );
  }
  const session = createLoginSession({
    pluginId: input.pluginId,
    capabilityId: capability.id,
    credentialType
  });
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "cloud_account.login_start",
    actor: "plugin",
    detail: {
      capabilityId: capability.id,
      credentialType
    }
  });
  return loginSessionHandle(session);
}

export async function beginPluginCloudLoginSession(input: {
  pluginId: string;
  capabilityId: string;
  credentialType: CredentialType;
  credential: string;
  reconnectAccountId?: number;
}): Promise<PluginLoginSessionHandle> {
  await assertPluginAvailableForLogin(input.pluginId);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "cloud-client"
  );
  if (!capabilityIds.includes(input.capabilityId)) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未注册该网盘客户端能力。"
    );
  }
  const session = createLoginSession(input);
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "cloud_account.login_session_start",
    actor: "host",
    detail: {
      capabilityId: session.capabilityId,
      credentialType: session.credentialType
    }
  });
  return loginSessionHandle(session);
}

export function readPluginCloudLoginCredential(input: {
  pluginId: string;
  sessionId: string;
}): string {
  const session = requireLoginSession(input.sessionId, input.pluginId);
  return loginCredential(session, undefined);
}

export async function finishPluginCloudLoginSession(input: {
  pluginId: string;
  sessionId: string;
}): Promise<void> {
  const session = requireLoginSession(input.sessionId, input.pluginId);
  loginSessions().delete(session.id);
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "cloud_account.login_session_finish",
    actor: "host",
    detail: {
      capabilityId: session.capabilityId,
      credentialType: session.credentialType
    }
  });
}

function createLoginSession(input: {
  pluginId: string;
  capabilityId: string;
  credentialType: CredentialType;
  credential?: string;
  reconnectAccountId?: number;
}): PluginLoginSession {
  cleanupLoginSessions();
  while (loginSessions().size >= MAX_LOGIN_SESSIONS) {
    const oldest = [...loginSessions().values()].sort(
      (left, right) => left.createdAt - right.createdAt
    )[0];
    if (!oldest) {
      break;
    }
    loginSessions().delete(oldest.id);
  }
  const now = Date.now();
  const session: PluginLoginSession = {
    id: randomUUID(),
    pluginId: input.pluginId,
    capabilityId: input.capabilityId,
    credentialType: input.credentialType,
    credential: input.credential?.trim() || null,
    cookies: new Map(),
    state: null,
    reconnectAccountId: input.reconnectAccountId ?? null,
    createdAt: now,
    expiresAt: now + LOGIN_SESSION_TTL_MS
  };
  loginSessions().set(session.id, session);
  return session;
}

export function bindPluginCloudLoginReconnectAccount(input: {
  sessionId: string;
  capabilityId: string;
  reconnectAccountId: number;
}): void {
  cleanupLoginSessions();
  const session = loginSessions().get(input.sessionId);
  if (!session) {
    throw new AppError(
      "PLUGIN_LOGIN_SESSION_EXPIRED",
      "登录会话已过期。"
    );
  }
  if (session.capabilityId !== input.capabilityId) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "登录会话与网盘客户端不一致。"
    );
  }
  session.reconnectAccountId = input.reconnectAccountId;
}

function loginSessionHandle(
  session: PluginLoginSession
): PluginLoginSessionHandle {
  return {
    sessionId: session.id,
    capabilityId: session.capabilityId,
    credentialType: session.credentialType,
    expiresAt: new Date(session.expiresAt).toISOString()
  };
}

async function loadCloudClientCapabilityOptions(
  pluginId: string
): Promise<Array<{ id: string; credentialTypes: CredentialType[] }>> {
  const rows = await query<{ capability_id: string; descriptor: unknown }>(
    `select capability_id, descriptor
     from plugin_capability
     where plugin_id = $1
       and type = 'cloud-client'
       and status = 'active'`,
    [pluginId]
  );
  const options: Array<{ id: string; credentialTypes: CredentialType[] }> = [];
  for (const row of rows.rows) {
    const descriptor =
      row.descriptor && typeof row.descriptor === "object"
        ? (row.descriptor as Record<string, unknown>)
        : {};
    const types: CredentialType[] = [];
    const values = Array.isArray(descriptor.credentialTypes)
      ? descriptor.credentialTypes
      : [];
    for (const value of values) {
      if (value === "cookie" || value === "token" || value === "sson") {
        types.push(value);
      }
    }
    options.push({ id: row.capability_id, credentialTypes: types });
  }
  return options;
}

async function assertCredentialTypeAllowed(
  pluginId: string,
  capabilityId: string,
  credentialType: CredentialType
): Promise<void> {
  const options = await loadCloudClientCapabilityOptions(pluginId);
  const option = options.find((item) => item.id === capabilityId);
  if (!option || !option.credentialTypes.includes(credentialType)) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未声明该网盘客户端的凭据类型。"
    );
  }
}

async function requestPluginCloudLogin(
  input: PluginHostContext & { params: unknown }
): Promise<PluginHttpResponse> {
  let params: z.infer<typeof cloudLoginRequestSchema> | null = null;
  let session: PluginLoginSession | null = null;
  let url: URL | null = null;
  let status: number | null = null;
  let errorCode: string | null = null;
  try {
    const requestParams = parseParams(
      cloudLoginRequestSchema,
      input.params
    );
    params = requestParams;
    const activeSession = requireLoginSession(
      requestParams.sessionId,
      input.pluginId
    );
    session = activeSession;
    const requestUrl = validateRequestUrl(
      requestParams.url,
      input.manifest.permissions.network
    );
    url = requestUrl;
    await assertPublicResolution(
      requestUrl,
      input.dependencies?.resolveHostname
    );
    const auth = requestParams.auth ?? defaultLoginAuth(activeSession);
    const requestBody = requestParams.body ?? undefined;
    const timeoutMs = requestParams.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = requestParams.maxBytes ?? MAX_RESPONSE_BYTES;
    const response = await fetchWithRedirectPolicy({
      url: requestUrl,
      method: requestParams.method,
      timeoutMs,
      followRedirects: requestParams.followRedirects ?? false,
      networkPermissions: input.manifest.permissions.network,
      fetchImpl: input.dependencies?.fetchImpl,
      resolveHostname: input.dependencies?.resolveHostname,
      maxBodyBytes: MAX_REQUEST_BODY_BYTES,
      buildHeaders: (nextUrl, sameOrigin) => {
        const headers = buildCallerHeaders(requestParams.headers);
        const cookieHeader = loginCookieHeader(activeSession, nextUrl);
        if (!sameOrigin) {
          if (cookieHeader) {
            headers.set("cookie", cookieHeader);
          }
          return headers;
        }
        if (auth.mode === "cookie") {
          const mergedCookie = mergeCookieHeaders(
            activeSession.credential ?? "",
            cookieHeader
          );
          if (mergedCookie) {
            headers.set("cookie", mergedCookie);
          }
          return headers;
        }
        if (cookieHeader) {
          headers.set("cookie", cookieHeader);
        }
        const credential = activeSession.credential?.trim() ?? "";
        if (!credential && requestParams.auth) {
          throw new AppError(
            "PLUGIN_INVALID_REQUEST",
            "登录会话还没有可用凭据。"
          );
        }
        if (credential) {
          applyCredentialAuth({
            url: nextUrl,
            headers,
            auth,
            credential,
            credentialType: activeSession.credentialType
          });
        }
        return headers;
      },
      buildBody: (sameOrigin) => {
        if (!requestBody) {
          return undefined;
        }
        if (
          sameOrigin &&
          requestParams.auth?.mode === "custom" &&
          requestParams.auth.body
        ) {
          const credential = activeSession.credential?.trim() ?? "";
          if (!credential) {
            throw new AppError(
              "PLUGIN_INVALID_REQUEST",
              "登录会话还没有可用凭据。"
            );
          }
          return applyCredentialBodyAuth({
            body: requestBody,
            auth: requestParams.auth,
            credential
          });
        }
        return requestBody;
      },
      onResponse: async (redirectResponse, responseUrl) => {
        const setCookies = readSetCookieHeaders(
          redirectResponse.headers
        );
        if (setCookies.length > 0) {
          activeSession.cookies = updateLoginCookieJar(
            activeSession,
            responseUrl,
            setCookies
          );
        }
      }
    });
    status = response.status;
    const responseBody = await readLimitedBody(response, maxBytes);
    return {
      status: response.status,
      headers: responseHeaders(response.headers),
      body: responseBody
    };
  } catch (error) {
    const normalized = isAppError(error)
      ? error
      : new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络请求失败。", {
          cause: error,
          retryable: true
        });
    errorCode = normalized.code;
    throw normalized;
  } finally {
    await recordPluginAudit({
      pluginId: input.pluginId,
      action: "cloud_account.login_request",
      actor: "plugin",
      detail: {
        method: params?.method ?? null,
        origin: url?.origin ?? null,
        status,
        errorCode,
        cookieCount: session?.cookies.size ?? 0
      }
    });
  }
}

function getPluginCloudLoginState(
  input: PluginHostContext & { params: unknown }
): unknown {
  const params = parseParams(cloudLoginStateGetSchema, input.params);
  const session = requireLoginSession(
    params.sessionId,
    input.pluginId
  );
  return { state: session.state };
}

function setPluginCloudLoginCredential(
  input: PluginHostContext & { params: unknown }
): unknown {
  const params = parseParams(cloudLoginCredentialSetSchema, input.params);
  const session = requireLoginSession(
    params.sessionId,
    input.pluginId
  );
  session.credential = params.credential;
  return { ok: true };
}

function setPluginCloudLoginState(
  input: PluginHostContext & { params: unknown }
): unknown {
  const params = parseParams(cloudLoginStateSetSchema, input.params);
  const session = requireLoginSession(
    params.sessionId,
    input.pluginId
  );
  session.state = cloneLoginState(params.state);
  return { ok: true };
}

function cloneLoginState(value: unknown): unknown {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "登录状态必须是可序列化的 JSON。",
      { cause: error }
    );
  }
  if (serialized === undefined) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "登录状态必须是可序列化的 JSON。"
    );
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_LOGIN_STATE_BYTES) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      "登录状态超过 64 KB 上限。"
    );
  }
  return JSON.parse(serialized);
}

async function completePluginCloudLogin(
  input: PluginHostContext & { params: unknown }
): Promise<unknown> {
  const params = parseParams(cloudLoginCompleteSchema, input.params);
  const session = requireLoginSession(
    params.sessionId,
    input.pluginId
  );
  await assertPluginAvailableForLogin(input.pluginId);
  const capabilityIds = await activeCapabilityIds(
    input.pluginId,
    "cloud-client"
  );
  const capabilityId = params.capabilityId ?? session.capabilityId;
  if (!capabilityIds.includes(capabilityId)) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "插件未注册该网盘客户端能力。"
    );
  }
  const credential = loginCredential(session, params.credential);
  const requestedExternalAccountId =
    params.externalAccountId?.trim() || null;
  const requestedName = params.displayName?.trim() || null;
  const fallbackName = `${input.manifest.name}账号 ${new Date().toLocaleString(
    "zh-CN",
    {
      hour12: false,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    }
  )}`;
  const encrypted = encryptSecret(credential, getEncryptionKey());
  let accountId: number;
  let displayName: string;
  if (session.reconnectAccountId !== null) {
    let updated: { id: number; display_name: string };
    try {
      updated = await completeReconnectPluginCloudLogin({
        reconnectAccountId: session.reconnectAccountId,
        capabilityId,
        credential,
        credentialType: session.credentialType,
        encrypted,
        requestedExternalAccountId,
        quotaTotal: params.quotaTotal ?? null,
        quotaUsed: params.quotaUsed ?? null
      });
    } catch (error) {
      if (
        isAppError(error) &&
        (error.code === "CLOUD_CLIENT_ACCOUNT_MISMATCH" ||
          error.code === "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE" ||
          error.code === "VALIDATION_ERROR" ||
          error.code === "PLUGIN_UNAUTHORIZED")
      ) {
        loginSessions().delete(session.id);
      }
      throw error;
    }
    accountId = updated.id;
    displayName = updated.display_name;
  } else {
    const fingerprintExternalAccountId = credentialFingerprint(credential);
    let externalAccountId =
      requestedExternalAccountId ?? fingerprintExternalAccountId;
    let existing = await findCloudAccountByExternalId(
      capabilityId,
      externalAccountId
    );
    if (
      !existing &&
      requestedExternalAccountId !== null &&
      externalAccountId !== fingerprintExternalAccountId
    ) {
      existing = await findCloudAccountByExternalId(
        capabilityId,
        fingerprintExternalAccountId
      );
      if (existing) {
        externalAccountId = requestedExternalAccountId;
      }
    }
    if (existing) {
      const updated = await queryOne<{
        id: number;
        display_name: string;
      }>(
        `update cloud_account set
           external_account_id = $2,
           display_name = coalesce($3, display_name),
           credential_type = $4,
           credential_encrypted = $5,
           status = 'connected',
           quota_total = coalesce($6, quota_total),
           quota_used = coalesce($7, quota_used),
           last_checked_at = now(),
           updated_at = now()
         where id = $1
         returning id, display_name`,
        [
          existing.id,
          externalAccountId,
          requestedName,
          session.credentialType,
          encrypted,
          params.quotaTotal ?? null,
          params.quotaUsed ?? null
        ]
      );
      if (!updated) {
        throw new AppError("INTERNAL_ERROR", "网盘账号保存失败。");
      }
      accountId = updated.id;
      displayName = updated.display_name;
    } else {
      const inserted = await queryOne<{
        id: number;
        display_name: string;
      }>(
        `insert into cloud_account (
           cloud_client_id, external_account_id, display_name, credential_type,
           credential_encrypted, status, quota_total, quota_used, last_checked_at
         ) values ($1, $2, $3, $4, $5, 'connected', $6, $7, now())
         returning id, display_name`,
        [
          capabilityId,
          externalAccountId,
          requestedName ?? fallbackName,
          session.credentialType,
          encrypted,
          params.quotaTotal ?? null,
          params.quotaUsed ?? null
        ]
      );
      if (!inserted) {
        throw new AppError("INTERNAL_ERROR", "网盘账号保存失败。");
      }
      accountId = inserted.id;
      displayName = inserted.display_name;
    }
  }
  loginSessions().delete(session.id);
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "cloud_account.login_complete",
    actor: "plugin",
    detail: {
      accountId,
      capabilityId,
      credentialType: session.credentialType,
      cookieCount: session.cookies.size,
      reconnectAccountId: session.reconnectAccountId
    }
  });
  return {
    accountId,
    displayName,
    cloudClientId: capabilityId,
    credentialType: session.credentialType
  };
}

async function findCloudAccountByExternalId(
  capabilityId: string,
  externalAccountId: string
): Promise<{ id: number } | null> {
  return queryOne<{ id: number }>(
    `select id from cloud_account
     where cloud_client_id = $1 and external_account_id = $2
     order by updated_at desc
     limit 1`,
    [capabilityId, externalAccountId]
  );
}

async function completeReconnectPluginCloudLogin(input: {
  reconnectAccountId: number;
  capabilityId: string;
  credential: string;
  credentialType: CredentialType;
  encrypted: string;
  requestedExternalAccountId: string | null;
  quotaTotal: number | null;
  quotaUsed: number | null;
}): Promise<{ id: number; display_name: string }> {
  const target = await queryOne<{
    id: number;
    cloud_client_id: string;
    external_account_id: string | null;
    display_name: string;
    status: string;
  }>(
    `select id, cloud_client_id, external_account_id, display_name, status
     from cloud_account
     where id = $1`,
    [input.reconnectAccountId]
  );
  if (!target) {
    throw new AppError("VALIDATION_ERROR", "目标入库账号不存在。");
  }
  if (target.cloud_client_id !== input.capabilityId) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      "目标入库账号不属于当前网盘客户端。"
    );
  }
  if (target.status !== "expired") {
    throw new AppError(
      "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE",
      "该网盘账号当前无需重新登录。"
    );
  }
  const targetExternalAccountId =
    target.external_account_id?.trim() || null;
  const hasStableTargetIdentity =
    targetExternalAccountId !== null &&
    !targetExternalAccountId.startsWith("credential:");
  if (
    hasStableTargetIdentity &&
    input.requestedExternalAccountId !== null &&
    input.requestedExternalAccountId !== targetExternalAccountId
  ) {
    throw new AppError(
      "CLOUD_CLIENT_ACCOUNT_MISMATCH",
      "登录账号与当前账号不一致，请使用原网盘账号重新登录。"
    );
  }
  let nextExternalAccountId = targetExternalAccountId;
  if (
    input.requestedExternalAccountId !== null &&
    !hasStableTargetIdentity
  ) {
    const duplicate = await queryOne<{ id: number }>(
      `select id from cloud_account
       where cloud_client_id = $1
         and external_account_id = $2
         and id <> $3
       limit 1`,
      [
        input.capabilityId,
        input.requestedExternalAccountId,
        input.reconnectAccountId
      ]
    );
    if (duplicate) {
      throw new AppError(
        "CLOUD_CLIENT_ACCOUNT_MISMATCH",
        "登录账号与当前账号不一致，请使用原网盘账号重新登录。"
      );
    }
    nextExternalAccountId = input.requestedExternalAccountId;
  }
  nextExternalAccountId ??= credentialFingerprint(input.credential);
  const updated = await queryOne<{
    id: number;
    display_name: string;
  }>(
    `update cloud_account set
       external_account_id = $2,
       credential_type = $3,
       credential_encrypted = $4,
       status = 'connected',
       quota_total = coalesce($5, quota_total),
       quota_used = coalesce($6, quota_used),
       last_checked_at = now(),
       updated_at = now()
     where id = $1
     returning id, display_name`,
    [
      input.reconnectAccountId,
      nextExternalAccountId,
      input.credentialType,
      input.encrypted,
      input.quotaTotal,
      input.quotaUsed
    ]
  );
  if (!updated) {
    throw new AppError("INTERNAL_ERROR", "网盘账号保存失败。");
  }
  return updated;
}

export function pluginHostErrorData(error: unknown): {
  code: number;
  message: string;
  data: { code: string; source: "host" };
} {
  const normalized = isAppError(error)
    ? error
    : new AppError("PLUGIN_UPSTREAM_ERROR", "宿主能力调用失败。", {
        cause: error,
        retryable: true
      });
  return {
    code: HOST_ERROR_CODE,
    message: normalized.message,
    data: {
      code: normalized.code,
      source: "host"
    }
  };
}

function loginSessions(): Map<string, PluginLoginSession> {
  globalThis.driveVisionPluginLoginSessions ??= new Map();
  return globalThis.driveVisionPluginLoginSessions;
}

function cleanupLoginSessions(): void {
  const now = Date.now();
  for (const [id, session] of loginSessions()) {
    if (session.expiresAt <= now) {
      loginSessions().delete(id);
    }
  }
}

function requireLoginSession(
  sessionId: string,
  pluginId: string
): PluginLoginSession {
  cleanupLoginSessions();
  const session = loginSessions().get(sessionId);
  if (!session) {
    throw new AppError(
      "PLUGIN_LOGIN_SESSION_EXPIRED",
      "登录会话已过期。"
    );
  }
  if (session.pluginId !== pluginId) {
    throw new AppError("PLUGIN_UNAUTHORIZED", "登录会话不属于当前插件。");
  }
  return session;
}

async function assertPluginAvailableForLogin(pluginId: string): Promise<void> {
  const installation = await queryOne<{
    enabled: boolean;
    status: string;
  }>(
    `select enabled, status from plugin_installation where plugin_id = $1`,
    [pluginId]
  );
  if (!installation || installation.status !== "installed") {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  if (!installation.enabled) {
    throw new AppError("PLUGIN_DISABLED", "插件已禁用。");
  }
}

function loginCredential(
  session: PluginLoginSession,
  providedCredential: string | undefined
): string {
  if (session.credentialType === "cookie") {
    const fromJar = serializeLoginCookies(session);
    const credential = mergeCookieHeaders(
      session.credential ?? "",
      fromJar || providedCredential?.trim() || ""
    );
    if (credential.length < 20) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        "登录完成参数缺少有效 Cookie。"
      );
    }
    return credential;
  }
  const credential =
    session.credential?.trim() || providedCredential?.trim() || "";
  if (credential.length < 8) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "登录完成参数缺少有效凭据。"
    );
  }
  return credential;
}

function credentialFingerprint(credential: string): string {
  return `credential:${createHash("sha256")
    .update(credential)
    .digest("hex")
    .slice(0, 32)}`;
}

function defaultLoginAuth(session: PluginLoginSession): CloudAuth {
  return session.credentialType === "cookie"
    ? { mode: "cookie" }
    : { mode: "bearer" };
}

function updateLoginCookieJar(
  session: PluginLoginSession,
  url: URL,
  setCookies: string[]
): Map<string, LoginCookie> {
  const next = new Map(session.cookies);
  const now = Date.now();
  for (const raw of setCookies.slice(0, MAX_SET_COOKIE_HEADERS)) {
    const cookie = parseLoginCookie(raw, url, now);
    if (!cookie) {
      continue;
    }
    const key = loginCookieKey(cookie);
    if (cookie.expiresAt !== null && cookie.expiresAt <= now) {
      next.delete(key);
    } else {
      const existing = next.get(key);
      next.set(
        key,
        existing
          ? { ...cookie, createdAt: existing.createdAt }
          : cookie
      );
    }
  }
  if (next.size > MAX_LOGIN_COOKIES) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      "登录会话 Cookie 数量超过上限。"
    );
  }
  const totalBytes = [...next.values()].reduce(
    (total, cookie) =>
      total +
      Buffer.byteLength(
        `${cookie.name}=${cookie.value}; Domain=${cookie.domain}; Path=${cookie.path}`,
        "utf8"
      ),
    0
  );
  if (totalBytes > MAX_LOGIN_COOKIE_BYTES) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      "登录会话 Cookie 总量超过上限。"
    );
  }
  return next;
}

function parseLoginCookie(
  raw: string,
  url: URL,
  now: number
): LoginCookie | null {
  const parts = raw.split(";").map((part) => part.trim());
  const first = parts[0] ?? "";
  const separator = first.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = first.slice(0, separator).trim();
  const value = first.slice(separator + 1).trim();
  if (
    !isHeaderToken(name) ||
    Buffer.byteLength(name, "utf8") + Buffer.byteLength(value, "utf8") >
      4_096
  ) {
    return null;
  }
  const requestHost = unbracketHostname(url.hostname).toLowerCase();
  let domain = requestHost;
  let hostOnly = true;
  let cookiePath = defaultCookiePath(url.pathname);
  let secure = false;
  let expiresAt: number | null = null;
  let maxAge: number | null = null;
  for (const attribute of parts.slice(1)) {
    const index = attribute.indexOf("=");
    const attributeName = (
      index < 0 ? attribute : attribute.slice(0, index)
    )
      .trim()
      .toLowerCase();
    const attributeValue =
      index < 0 ? "" : attribute.slice(index + 1).trim();
    if (attributeName === "domain" && attributeValue) {
      const candidate = attributeValue
        .replace(/^\./, "")
        .toLowerCase();
      if (!domainMatches(requestHost, candidate)) {
        return null;
      }
      domain = candidate;
      hostOnly = false;
    } else if (
      attributeName === "path" &&
      attributeValue.startsWith("/")
    ) {
      cookiePath = attributeValue;
    } else if (attributeName === "secure") {
      secure = true;
    } else if (attributeName === "max-age") {
      const seconds = Number(attributeValue);
      if (Number.isFinite(seconds)) {
        maxAge = Math.trunc(seconds);
      }
    } else if (attributeName === "expires") {
      const parsed = Date.parse(attributeValue);
      if (Number.isFinite(parsed)) {
        expiresAt = parsed;
      }
    }
  }
  if (maxAge !== null) {
    expiresAt = maxAge <= 0 ? now - 1 : now + maxAge * 1_000;
  }
  return {
    name,
    value,
    domain,
    hostOnly,
    path: cookiePath,
    secure,
    expiresAt,
    createdAt: now
  };
}

function loginCookieHeader(
  session: PluginLoginSession,
  url: URL
): string {
  const now = Date.now();
  const host = unbracketHostname(url.hostname).toLowerCase();
  return [...session.cookies.values()]
    .filter(
      (cookie) =>
        (cookie.expiresAt === null || cookie.expiresAt > now) &&
        (!cookie.secure || url.protocol === "https:") &&
        (cookie.hostOnly
          ? host === cookie.domain
          : domainMatches(host, cookie.domain)) &&
        pathMatches(url.pathname, cookie.path)
    )
    .sort(
      (left, right) =>
        right.path.length - left.path.length ||
        left.createdAt - right.createdAt
    )
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

function serializeLoginCookies(session: PluginLoginSession): string {
  const now = Date.now();
  const byName = new Map<string, string>();
  for (const cookie of [...session.cookies.values()].sort(
    (left, right) => left.createdAt - right.createdAt
  )) {
    if (cookie.expiresAt !== null && cookie.expiresAt <= now) {
      continue;
    }
    byName.set(cookie.name, cookie.value);
  }
  return [...byName.entries()]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function loginCookieKey(cookie: LoginCookie): string {
  return `${cookie.domain}\n${cookie.path}\n${cookie.name}`;
}

function domainMatches(hostname: string, domain: string): boolean {
  return (
    hostname === domain ||
    (hostname.endsWith(`.${domain}`) && isIP(domain) === 0)
  );
}

function defaultCookiePath(pathname: string): string {
  if (!pathname.startsWith("/") || pathname === "/") {
    return "/";
  }
  const lastSlash = pathname.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : pathname.slice(0, lastSlash);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) {
    return true;
  }
  if (!requestPath.startsWith(cookiePath)) {
    return false;
  }
  return (
    cookiePath.endsWith("/") ||
    requestPath[cookiePath.length] === "/"
  );
}

function parseParams<T>(
  schema: z.ZodType<T>,
  value: unknown
): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      parsed.error.issues[0]?.message ?? "插件宿主调用参数不合法。"
    );
  }
  return parsed.data;
}

function validateRequestUrl(
  value: string,
  networkPermissions: readonly string[]
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("PLUGIN_HTTP_BLOCKED", "插件请求地址不合法。");
  }
  if (url.protocol !== "https:") {
    throw new AppError("PLUGIN_HTTP_BLOCKED", "插件只能请求 HTTPS 地址。");
  }
  if (url.username || url.password) {
    throw new AppError("PLUGIN_HTTP_BLOCKED", "插件请求地址不能包含登录凭据。");
  }
  if (isPrivateHostname(unbracketHostname(url.hostname))) {
    throw new AppError("PLUGIN_HTTP_BLOCKED", "插件不能请求私网地址。");
  }
  if (!isUrlAllowedByPluginPermissions(value, networkPermissions)) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      "插件请求的地址未在清单中声明。"
    );
  }
  return url;
}

async function assertPublicResolution(
  url: URL,
  resolver: HostnameResolver | undefined
): Promise<void> {
  const hostname = unbracketHostname(url.hostname);
  if (isIP(hostname) !== 0) {
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = resolver
      ? await resolver(hostname)
      : await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new AppError("PLUGIN_UPSTREAM_ERROR", "插件请求域名解析失败。", {
      cause: error,
      retryable: true
    });
  }
  if (
    addresses.length === 0 ||
    addresses.some((item) => isPrivateHostname(item.address))
  ) {
    throw new AppError("PLUGIN_HTTP_BLOCKED", "插件不能请求私网地址。");
  }
}

function decryptCloudCredential(encrypted: string): string {
  try {
    return decryptSecret(encrypted, getEncryptionKey());
  } catch (error) {
    throw new AppError("INTERNAL_ERROR", "网盘凭据无法解密。", {
      cause: error
    });
  }
}

function buildRequestHeaders(
  url: URL,
  input: Record<string, string> | undefined,
  auth: CloudAuth,
  credentialType: CloudAccountRow["credential_type"],
  credential: string,
  includeAuth = true
): Headers {
  const headers = buildCallerHeaders(input);
  if (includeAuth) {
    applyCredentialAuth({
      url,
      headers,
      auth,
      credential,
      credentialType
    });
  }
  return headers;
}

function buildCallerHeaders(
  input: Record<string, string> | undefined
): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(input ?? {})) {
    const normalized = name.trim().toLowerCase();
    if (!isAllowedRequestHeader(normalized)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        `插件不允许设置请求头 ${normalized}。`
      );
    }
    if (/[\r\n]/.test(value)) {
      throw new AppError("PLUGIN_INVALID_REQUEST", "插件请求头包含非法字符。");
    }
    headers.set(normalized, value);
  }
  return headers;
}

function isAllowedRequestHeader(name: string): boolean {
  if (isForbiddenRequestHeader(name)) {
    return false;
  }
  return isHeaderToken(name) && !name.startsWith("x-forwarded-");
}

function isHeaderToken(value: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value);
}

function readSetCookieHeaders(headers: Headers): string[] {
  const extended = headers as Headers & {
    getSetCookie?: () => string[];
  };
  if (typeof extended.getSetCookie === "function") {
    return extended.getSetCookie().slice(0, MAX_SET_COOKIE_HEADERS);
  }
  const combined = headers.get("set-cookie");
  return combined ? [combined] : [];
}

function mergeSetCookies(cookieHeader: string, setCookies: string[]): string {
  const cookies = new Map<string, string>();
  for (const part of cookieHeader.split(";")) {
    const pair = part.trim();
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    cookies.set(
      pair.slice(0, separator).trim(),
      pair.slice(separator + 1).trim()
    );
  }
  for (const raw of setCookies) {
    const parts = raw.split(";").map((part) => part.trim());
    const first = parts[0] ?? "";
    const separator = first.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = first.slice(0, separator).trim();
    if (!name) {
      continue;
    }
    const value = first.slice(separator + 1).trim();
    if (isDeletedCookie(parts.slice(1))) {
      cookies.delete(name);
    } else {
      cookies.set(name, value);
    }
  }
  return [...cookies.entries()]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function mergeCookieHeaders(...values: string[]): string {
  const cookies = new Map<string, string>();
  for (const value of values) {
    for (const part of value.split(";")) {
      const pair = part.trim();
      const separator = pair.indexOf("=");
      if (separator <= 0) {
        continue;
      }
      cookies.set(
        pair.slice(0, separator).trim(),
        pair.slice(separator + 1).trim()
      );
    }
  }
  return [...cookies.entries()]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function isDeletedCookie(attributes: string[]): boolean {
  for (const attribute of attributes) {
    const separator = attribute.indexOf("=");
    const name = (
      separator < 0 ? attribute : attribute.slice(0, separator)
    ).trim().toLowerCase();
    const value = separator < 0 ? "" : attribute.slice(separator + 1).trim();
    if (name === "max-age") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds <= 0) {
        return true;
      }
    }
    if (name === "expires") {
      const expiresAt = Date.parse(value);
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        return true;
      }
    }
  }
  return false;
}

async function readLimitedBody(
  response: Response,
  maxBytes: number
): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络响应过大。");
  }
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络响应过大。");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
    "utf8"
  );
}

function responseHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of headers.entries()) {
    const normalized = name.toLowerCase();
    if (
      normalized === "set-cookie" ||
      normalized === "content-encoding" ||
      normalized === "content-length"
    ) {
      continue;
    }
    result[normalized] = value;
  }
  return result;
}

function unbracketHostname(value: string): string {
  return value.replace(/^\[|\]$/g, "");
}
