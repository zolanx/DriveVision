import { z } from "zod";
import { AppError } from "./errors";
import type {
  MetadataEpisode,
  MetadataMediaDetail,
  MetadataMediaSummary
} from "./metadata";
import {
  isNotificationEventCode,
  type NotificationEventCode,
  type NotificationSeverity
} from "./notifications";
import type { MediaType } from "./types";
import type {
  CloudClientCredentialType,
  CloudClientLoginMethod
} from "./cloud-clients";

export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
export const PLUGIN_COLLECTION_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
export const PLUGIN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export const PLUGIN_RUNTIMES = ["worker"] as const;
export type PluginRuntime = (typeof PLUGIN_RUNTIMES)[number];

export const PLUGIN_ACTIVATIONS = ["toggle", "always-on", "required"] as const;
export type PluginActivation = (typeof PLUGIN_ACTIVATIONS)[number];

export const PLUGIN_HOST_API_VERSION = "2.0";

export const PLUGIN_INSTALL_STATUSES = ["installed", "uninstalled"] as const;
export type PluginInstallStatus = (typeof PLUGIN_INSTALL_STATUSES)[number];

export const PLUGIN_RUN_STATUSES = [
  "succeeded",
  "partial_failed",
  "failed"
] as const;
export type PluginRunStatus = (typeof PLUGIN_RUN_STATUSES)[number];

export const PLUGIN_KV_LIMITS = {
  maxTotalBytes: 5 * 1024 * 1024,
  maxValueBytes: 256 * 1024,
  maxKeys: 5_000
} as const;

export const PLUGIN_SECRET_LIMITS = {
  maxValueBytes: 64 * 1024,
  maxKeys: 100
} as const;

export const DEFAULT_PLUGIN_DATA_RETENTION_DAYS = 7;

export interface PluginPermissions {
  network: string[];
  storage: "none" | "kv";
  secrets: boolean;
  scheduler: boolean;
  notifications: NotificationEventCode[];
  metadataSources: string[];
  subscriptions: boolean;
  http: boolean;
  cloudClient: boolean;
  metadataProvider: boolean;
  notificationChannel: boolean;
  services: boolean;
  dataActions: boolean;
}

export interface PluginCloudClientCapabilities {
  shareLink: boolean;
  magnet: boolean;
  ed2k: boolean;
  subtitleOffline: boolean;
  strm: boolean;
}

export interface PluginCloudClientQrClient {
  id: string;
  label: string;
  help?: string;
}

export interface PluginCloudClientCredentialHint {
  label?: string;
  placeholder?: string;
  help?: string;
}

export interface PluginCloudClientDescriptor {
  available: boolean;
  loginMethods: CloudClientLoginMethod[];
  credentialTypes: CloudClientCredentialType[];
  shareHosts: string[];
  shareUrlPatterns?: string[];
  qrClients?: PluginCloudClientQrClient[];
  credentialHints?: Partial<
    Record<CloudClientCredentialType, PluginCloudClientCredentialHint>
  >;
  capabilities: PluginCloudClientCapabilities;
  mark?: string;
  accent?: string;
}

export type PluginConfigFieldType =
  | "text"
  | "password"
  | "url"
  | "number"
  | "boolean"
  | "select"
  | "textarea";

export interface PluginConfigOption {
  value: string;
  label: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginConfigFieldType;
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  help?: string;
  defaultValue?: string | number | boolean;
  options?: PluginConfigOption[];
}

export interface PluginUiDescriptor {
  dataView?: string;
}

export interface PluginManifest {
  schemaVersion: 2;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  icon?: string;
  repository?: string;
  readmeUrl?: string;
  apiVersion: string;
  runtime: PluginRuntime;
  activation: PluginActivation;
  defaultEnabled: boolean;
  entry: string;
  permissions: PluginPermissions;
  configFields?: PluginConfigField[];
  dataView?: boolean;
  ui?: PluginUiDescriptor;
}

export type PluginPackageManifest = PluginManifest;

export const PLUGIN_CAPABILITY_TYPES = [
  "cloud-client",
  "metadata-provider",
  "notification-channel",
  "task",
  "service"
] as const;
export type PluginCapabilityType = (typeof PLUGIN_CAPABILITY_TYPES)[number];

export const PLUGIN_CAPABILITY_ID_PATTERN = /^[a-z][a-z0-9_.-]{0,127}$/;

export interface PluginCapabilityBase {
  id: string;
  type: PluginCapabilityType;
  label: string;
  description: string;
}

export interface PluginCloudClientCapability extends PluginCapabilityBase {
  type: "cloud-client";
  loginMethods: CloudClientLoginMethod[];
  credentialTypes: CloudClientCredentialType[];
  shareHosts: string[];
  shareUrlPatterns?: string[];
  qrClients?: PluginCloudClientQrClient[];
  credentialHints?: Partial<
    Record<CloudClientCredentialType, PluginCloudClientCredentialHint>
  >;
  capabilities: PluginCloudClientCapabilities;
  mark?: string;
  accent?: string;
}

export interface PluginMetadataProviderCapability extends PluginCapabilityBase {
  type: "metadata-provider";
  capabilities: {
    discover: boolean;
    discoverAll: boolean;
    search: boolean;
    detail: boolean;
    season: boolean;
    healthCheck: boolean;
  };
  imageUrlTemplate?: string;
  cacheTtlHours?: number;
}

export interface PluginNotificationChannelCapability
  extends PluginCapabilityBase {
  type: "notification-channel";
  configFields: PluginConfigField[];
  defaultEvents: NotificationEventCode[];
  testable: boolean;
}

export interface PluginTaskSchedule {
  id: string;
  label?: string;
  cronConfigKey: string;
}

export interface PluginTaskCapability extends PluginCapabilityBase {
  type: "task";
  schedules: PluginTaskSchedule[];
  manualRun: boolean;
}

export interface PluginServiceCapability extends PluginCapabilityBase {
  type: "service";
  methods: string[];
}

export type PluginCapabilityDescriptor =
  | PluginCloudClientCapability
  | PluginMetadataProviderCapability
  | PluginNotificationChannelCapability
  | PluginTaskCapability
  | PluginServiceCapability;

const PLUGIN_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const pluginVersionSchema = z
  .string()
  .trim()
  .max(64)
  .regex(PLUGIN_VERSION_PATTERN, "插件版本必须使用语义化版本，如 1.0.0。");

const pluginApiVersionSchema = z
  .string()
  .trim()
  .max(20)
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "插件 API 版本必须使用 MAJOR.MINOR。");

const pluginNetworkPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    isValidPluginNetworkPattern,
    "网络白名单必须是 HTTPS 域名或 https://*.域名。"
  );

const pluginConfigFieldSchema = z
  .object({
    key: z
      .string()
      .trim()
      .regex(PLUGIN_KEY_PATTERN, "设置字段键名不合法。"),
    label: z.string().trim().min(1).max(80),
    type: z.enum([
      "text",
      "password",
      "url",
      "number",
      "boolean",
      "select",
      "textarea"
    ]),
    required: z.boolean().optional(),
    secret: z.boolean().optional(),
    placeholder: z.string().max(200).optional(),
    help: z.string().max(1_000).optional(),
    defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
    options: z
      .array(
        z
          .object({
            value: z.string().trim().min(1).max(200),
            label: z.string().trim().min(1).max(120)
          })
          .strict()
      )
      .max(100)
      .optional()
  })
  .strict()
  .superRefine((field, context) => {
    if (field.type === "select" && !field.options?.length) {
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "选择类型的设置字段必须提供 options。"
      });
    }
  });

const pluginUiDescriptorSchema = z
  .object({
    dataView: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine(
        isValidPluginDataViewPath,
        "数据视图必须是包内相对 .html 路径。"
      )
      .optional()
  })
  .strict();

const pluginCapabilityBaseSchema = {
  id: z
    .string()
    .trim()
    .regex(PLUGIN_CAPABILITY_ID_PATTERN, "能力 ID 不合法。"),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default("")
};

const pluginCloudClientCapabilitySchema = z
  .object({
    ...pluginCapabilityBaseSchema,
    type: z.literal("cloud-client"),
    loginMethods: z
      .array(z.enum(["qr", "cookie", "token", "sson"]))
      .min(1)
      .max(4),
    credentialTypes: z
      .array(z.enum(["cookie", "token", "sson"]))
      .min(1)
      .max(3),
    shareHosts: z
      .array(z.string().trim().min(1).max(253))
      .min(1)
      .max(50),
    shareUrlPatterns: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(500)
          .refine(
            (value) => {
              try {
                new RegExp(value);
                return true;
              } catch {
                return false;
              }
            },
            "分享 URL 规则必须是合法正则表达式。"
          )
      )
      .max(20)
      .optional(),
    qrClients: z
      .array(
        z
          .object({
            id: z
              .string()
              .trim()
              .regex(
                /^[a-z0-9][a-z0-9_.-]{0,63}$/,
                "扫码客户端 ID 不合法。"
              ),
            label: z.string().trim().min(1).max(80),
            help: z.string().trim().max(500).optional()
          })
          .strict()
      )
      .max(10)
      .optional(),
    credentialHints: z
      .object({
        cookie: z
          .object({
            label: z.string().trim().min(1).max(80).optional(),
            placeholder: z.string().trim().max(300).optional(),
            help: z.string().trim().max(1_000).optional()
          })
          .strict()
          .optional(),
        token: z
          .object({
            label: z.string().trim().min(1).max(80).optional(),
            placeholder: z.string().trim().max(300).optional(),
            help: z.string().trim().max(1_000).optional()
          })
          .strict()
          .optional(),
        sson: z
          .object({
            label: z.string().trim().min(1).max(80).optional(),
            placeholder: z.string().trim().max(300).optional(),
            help: z.string().trim().max(1_000).optional()
          })
          .strict()
          .optional()
      })
      .strict()
      .optional(),
    capabilities: z
      .object({
        shareLink: z.boolean(),
        magnet: z.boolean(),
        ed2k: z.boolean(),
        subtitleOffline: z.boolean(),
        strm: z.boolean()
      })
      .strict(),
    mark: z.string().trim().min(1).max(8).optional(),
    accent: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, "客户端强调色必须是 #RRGGBB。")
      .optional()
  })
  .strict();

const pluginMetadataProviderCapabilitySchema = z
  .object({
    ...pluginCapabilityBaseSchema,
    type: z.literal("metadata-provider"),
    capabilities: z
      .object({
        discover: z.boolean(),
        discoverAll: z.boolean(),
        search: z.boolean(),
        detail: z.boolean(),
        season: z.boolean(),
        healthCheck: z.boolean()
      })
      .strict(),
    imageUrlTemplate: z.string().trim().min(1).max(2_000).optional(),
    cacheTtlHours: z.number().int().min(0).max(168).optional()
  })
  .strict();

const pluginNotificationChannelCapabilitySchema = z
  .object({
    ...pluginCapabilityBaseSchema,
    type: z.literal("notification-channel"),
    configFields: z.array(pluginConfigFieldSchema).max(30),
    defaultEvents: z.array(z.string().trim().min(1).max(100)).max(50),
    testable: z.boolean().default(true)
  })
  .strict()
  .superRefine((capability, context) => {
    for (const [index, code] of capability.defaultEvents.entries()) {
      if (!isNotificationEventCode(code)) {
        context.addIssue({
          code: "custom",
          path: ["defaultEvents", index],
          message: `未知通知事件：${code}`
        });
      }
    }
  });

const pluginTaskCapabilitySchema = z
  .object({
    ...pluginCapabilityBaseSchema,
    type: z.literal("task"),
    schedules: z
      .array(
        z
          .object({
            id: z
              .string()
              .trim()
              .regex(PLUGIN_CAPABILITY_ID_PATTERN, "调度 ID 不合法。"),
            label: z.string().trim().min(1).max(80).optional(),
            cronConfigKey: z
              .string()
              .trim()
              .regex(PLUGIN_KEY_PATTERN, "cron 配置键名不合法。")
          })
          .strict()
      )
      .max(10),
    manualRun: z.boolean().default(true)
  })
  .strict();

const pluginServiceCapabilitySchema = z
  .object({
    ...pluginCapabilityBaseSchema,
    type: z.literal("service"),
    methods: z
      .array(
        z
          .string()
          .trim()
          .regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/, "服务方法名不合法。")
      )
      .max(50)
  })
  .strict();

export const pluginCapabilityDescriptorSchema = z.discriminatedUnion("type", [
  pluginCloudClientCapabilitySchema,
  pluginMetadataProviderCapabilitySchema,
  pluginNotificationChannelCapabilitySchema,
  pluginTaskCapabilitySchema,
  pluginServiceCapabilitySchema
]);

export const RESERVED_BUILTIN_CAPABILITY_IDS = [
  "pan115",
  "quark",
  "uc",
  "guangya",
  "tianyi",
  "pan123",
  "tmdb",
  "douban",
  "wecom_robot",
  "douban-wish.sync"
] as const;

export const pluginPackageManifestSchema = z
  .object({
    schemaVersion: z.literal(2),
    id: z
      .string()
      .trim()
      .regex(PLUGIN_ID_PATTERN, "插件 ID 不合法。"),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500),
    version: pluginVersionSchema,
    author: z.string().trim().min(1).max(120).optional(),
    icon: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine(isValidPluginAssetPath, "插件图标必须是安全的相对图片路径。")
      .optional(),
    repository: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine(isValidPluginRepositoryUrl, "插件仓库必须是 GitHub HTTPS 地址。")
      .optional(),
    readmeUrl: z.string().trim().min(1).max(500).optional(),
    apiVersion: pluginApiVersionSchema,
    runtime: z.literal("worker"),
    activation: z.enum(PLUGIN_ACTIVATIONS),
    defaultEnabled: z.boolean(),
    entry: z.string().trim().min(1).max(255),
    permissions: z
      .object({
        network: z.array(pluginNetworkPatternSchema).max(50).default([]),
        storage: z.enum(["none", "kv"]).default("none"),
        secrets: z.boolean().default(false),
        scheduler: z.boolean().default(false),
        notifications: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
        metadataSources: z
          .array(z.string().trim().min(1).max(64))
          .max(32)
          .default([]),
        subscriptions: z.boolean().default(false),
        http: z.boolean().default(false),
        cloudClient: z.boolean().default(false),
        metadataProvider: z.boolean().default(false),
        notificationChannel: z.boolean().default(false),
        services: z.boolean().default(false),
        dataActions: z.boolean().default(false)
      })
      .strict(),
    configFields: z.array(pluginConfigFieldSchema).max(50).optional(),
    dataView: z.boolean().optional(),
    ui: pluginUiDescriptorSchema.optional()
  })
  .strict()
  .superRefine((manifest, context) => {
    if (manifest.activation !== "toggle" && manifest.defaultEnabled === false) {
      context.addIssue({
        code: "custom",
        path: ["defaultEnabled"],
        message: "always-on 和 required 插件必须默认启用。"
      });
    }
    if (!isValidPluginEntryPath(manifest.entry)) {
      context.addIssue({
        code: "custom",
        path: ["entry"],
        message: "插件入口必须是包内相对路径，并以 .js 或 .mjs 结尾。"
      });
    }
    if (
      manifest.configFields &&
      new Set(manifest.configFields.map((field) => field.key)).size !==
        manifest.configFields.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["configFields"],
        message: "插件设置字段键名不能重复。"
      });
    }
    if (manifest.dataView && !manifest.ui?.dataView) {
      context.addIssue({
        code: "custom",
        path: ["ui", "dataView"],
        message: "声明 dataView 时必须提供 ui.dataView。"
      });
    }
    for (const [index, code] of manifest.permissions.notifications.entries()) {
      if (!isNotificationEventCode(code)) {
        context.addIssue({
          code: "custom",
          path: ["permissions", "notifications", index],
          message: `未知通知事件：${code}`
        });
      }
    }
  });

export function parsePluginPackageManifest(value: unknown): PluginPackageManifest {
  const parsed = pluginPackageManifestSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      parsed.error.issues[0]?.message ?? "插件清单不合法。",
      { details: parsed.error.flatten() }
    );
  }
  return parsed.data as PluginPackageManifest;
}

export function parsePluginCapabilityDescriptors(
  value: unknown
): PluginCapabilityDescriptor[] {
  if (!Array.isArray(value) || value.length > 50) {
    throw new AppError("PLUGIN_CAPABILITY_INVALID", "能力列表不合法。");
  }
  const parsed = z.array(pluginCapabilityDescriptorSchema).safeParse(value);
  if (!parsed.success) {
    throw new AppError(
      "PLUGIN_CAPABILITY_INVALID",
      parsed.error.issues[0]?.message ?? "能力描述不合法。",
      { details: parsed.error.flatten() }
    );
  }
  const ids = new Set<string>();
  let taskCount = 0;
  for (const capability of parsed.data) {
    if (ids.has(capability.id)) {
      throw new AppError(
        "PLUGIN_CAPABILITY_INVALID",
        `能力 ID 重复：${capability.id}`
      );
    }
    ids.add(capability.id);
    if (capability.type === "task") {
      taskCount += 1;
    }
  }
  if (taskCount > 1) {
    throw new AppError(
      "PLUGIN_CAPABILITY_INVALID",
      "一个插件最多注册一个 task 能力。"
    );
  }
  return parsed.data as PluginCapabilityDescriptor[];
}

export function isPluginApiVersionCompatible(
  apiVersion: string,
  hostApiVersion = PLUGIN_HOST_API_VERSION
): boolean {
  const pluginMatch = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(apiVersion.trim());
  const hostMatch = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(hostApiVersion.trim());
  if (!pluginMatch || !hostMatch) {
    return false;
  }
  return (
    pluginMatch[1] === hostMatch[1] &&
    Number(pluginMatch[2]) <= Number(hostMatch[2])
  );
}

export function isValidPluginAssetPath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\\") || value.includes("\u0000")) {
    return false;
  }
  if (!/\.(?:svg|png|webp|jpe?g)$/i.test(value)) {
    return false;
  }
  return value
    .split("/")
    .every((segment) => segment && segment !== "." && segment !== "..");
}

export function isValidPluginDataViewPath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\\") || value.includes("\u0000")) {
    return false;
  }
  if (!/\.html$/i.test(value)) {
    return false;
  }
  return value
    .split("/")
    .every((segment) => segment && segment !== "." && segment !== "..");
}

export function isValidPluginRepositoryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const segments = url.pathname.split("/").filter(Boolean);
    return (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      segments.length === 2 &&
      segments.every((segment) => /^[A-Za-z0-9_.-]+$/.test(segment))
    );
  } catch {
    return false;
  }
}

export function isValidPluginNetworkPattern(value: string): boolean {
  const pattern = value.trim();
  if (!pattern) {
    return false;
  }
  const wildcard = pattern.match(/^https:\/\/\*\.([a-z0-9.-]+)$/i);
  if (wildcard?.[1]) {
    return isValidPluginHostname(wildcard[1]);
  }
  try {
    const url = new URL(pattern);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.pathname === "/" || url.pathname === "") &&
      !url.search &&
      !url.hash &&
      isValidPluginHostname(url.hostname)
    );
  } catch {
    return false;
  }
}

export function isValidPluginEntryPath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\\") || value.includes("\u0000")) {
    return false;
  }
  if (!/\.(?:mjs|js)$/i.test(value)) {
    return false;
  }
  return value.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}

export function comparePluginVersions(left: string, right: string): number {
  return compareVersionParts(parsePluginVersion(left), parsePluginVersion(right));
}

function isValidPluginHostname(value: string): boolean {
  const hostname = value.trim().toLowerCase();
  return (
    hostname.length > 0 &&
    hostname.length <= 253 &&
    hostname.includes(".") &&
    !hostname.startsWith(".") &&
    !hostname.endsWith(".") &&
    /^[a-z0-9.-]+$/.test(hostname) &&
    !hostname.split(".").some((label) => !label || label.startsWith("-") || label.endsWith("-"))
  );
}

interface ParsedPluginVersion {
  numbers: [number, number, number];
  prerelease: string[];
}

function parsePluginVersion(value: string): ParsedPluginVersion {
  if (!PLUGIN_VERSION_PATTERN.test(value)) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件版本不合法。");
  }
  const withoutBuild = value.split("+")[0]!;
  const [core = "", prerelease = ""] = withoutBuild.split("-", 2);
  const numbers = core.split(".").map(Number) as [number, number, number];
  return {
    numbers,
    prerelease: prerelease ? prerelease.split(".") : []
  };
}

function compareVersionParts(
  left: ParsedPluginVersion,
  right: ParsedPluginVersion
): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left.numbers[index]! - right.numbers[index]!;
    if (difference !== 0) {
      return difference < 0 ? -1 : 1;
    }
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) {
    return 0;
  }
  if (left.prerelease.length === 0) {
    return 1;
  }
  if (right.prerelease.length === 0) {
    return -1;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) {
      return -1;
    }
    if (rightPart === undefined) {
      return 1;
    }
    if (leftPart === rightPart) {
      continue;
    }
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null) {
      return leftNumber < rightNumber ? -1 : 1;
    }
    if (leftNumber !== null) {
      return -1;
    }
    if (rightNumber !== null) {
      return 1;
    }
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

export interface PluginStorageItem<T = unknown> {
  key: string;
  value: T;
  createdAt: string;
  updatedAt: string;
}

export interface PluginStorageUsage {
  keys: number;
  bytes: number;
}

export interface PluginStorage {
  get<T = unknown>(
    collection: string,
    key: string
  ): Promise<PluginStorageItem<T> | null>;
  set<T = unknown>(collection: string, key: string, value: T): Promise<void>;
  delete(collection: string, key: string): Promise<boolean>;
  list<T = unknown>(
    collection: string,
    options?: { limit?: number }
  ): Promise<PluginStorageItem<T>[]>;
  clear(collection?: string): Promise<number>;
  usage(): Promise<PluginStorageUsage>;
}

export interface PluginSecrets {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(): Promise<string[]>;
}

export interface PluginLogger {
  debug(message: string, details?: unknown): Promise<void>;
  info(message: string, details?: unknown): Promise<void>;
  warning(message: string, details?: unknown): Promise<void>;
  error(message: string, details?: unknown): Promise<void>;
}

export interface PluginHttpRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface PluginHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface PluginHttpClient {
  request(input: PluginHttpRequest): Promise<PluginHttpResponse>;
}

export interface PluginMetadataService {
  search(
    source: string,
    query: string,
    page?: number
  ): Promise<MetadataMediaSummary[]>;
  detail(
    source: string,
    mediaType: MediaType,
    externalId: string
  ): Promise<MetadataMediaDetail>;
  season(
    source: string,
    externalId: string,
    seasonNumber: number
  ): Promise<MetadataEpisode[]>;
}

export interface PluginSubscriptionSubscriber {
  source: string;
  name: string | null;
}

export interface PluginSubscriptionIdentity {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber: number;
  title: string;
  year: number | null;
}

export interface PluginSubscriptionResult {
  status: "subscribed" | "existing";
  subscriptionId: number;
}

export interface PluginSubscriptionFromMetadataInput {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumbers?: number[];
  subscriber: PluginSubscriptionSubscriber;
  idempotencyKey: string;
}

export interface PluginSubscriptionCanonicalIdentity {
  source: string;
  externalId: string;
  mediaType: MediaType;
}

export interface PluginSubscriptionSeasonReference {
  seasonNumber: number;
  subscriptionId: number;
}

export interface PluginSubscriptionFromMetadataResult {
  status: "subscribed" | "existing";
  canonical: PluginSubscriptionCanonicalIdentity;
  subscriptions: PluginSubscriptionSeasonReference[];
  title: string;
  year: number | null;
}

export interface PluginSubscriptionService {
  find(input: PluginSubscriptionIdentity): Promise<number | null>;
  ensureMovie(
    input: PluginSubscriptionIdentity & {
      subscriber: PluginSubscriptionSubscriber;
    }
  ): Promise<PluginSubscriptionResult>;
  ensureTv(
    input: PluginSubscriptionIdentity & {
      subscriber: PluginSubscriptionSubscriber;
      episodes: MetadataEpisode[];
    }
  ): Promise<PluginSubscriptionResult>;
  ensureFromMetadata(
    input: PluginSubscriptionFromMetadataInput
  ): Promise<PluginSubscriptionFromMetadataResult>;
}

export interface PluginNotification {
  severity?: NotificationSeverity;
  title: string;
  body: string;
  linkPath?: string | null;
  dedupeKey?: string | null;
  metadata?: Record<string, unknown>;
}

export interface PluginNotifications {
  emit(input: PluginNotification): Promise<number | null>;
}

export interface PluginCronJob {
  id: string;
  getCron(): Promise<string | null>;
  run(): Promise<void>;
}

export interface PluginScheduler {
  registerCron(job: PluginCronJob): () => void;
}

export interface PluginAudit {
  record(action: string, detail?: Record<string, unknown>): Promise<void>;
}

export interface PluginContext<TConfig = unknown> {
  manifest: PluginManifest;
  config: TConfig;
  storage: PluginStorage;
  secrets: PluginSecrets;
  logger: PluginLogger;
  http: PluginHttpClient;
  metadata: PluginMetadataService;
  subscriptions: PluginSubscriptionService;
  notifications: PluginNotifications;
  scheduler: PluginScheduler;
  audit: PluginAudit;
}

export function assertPluginId(value: unknown): string {
  if (typeof value !== "string" || !PLUGIN_ID_PATTERN.test(value)) {
    throw new AppError("PLUGIN_NOT_FOUND", "插件 ID 不合法。");
  }
  return value;
}

export function assertPluginCollection(value: unknown): string {
  if (typeof value !== "string" || !PLUGIN_COLLECTION_PATTERN.test(value)) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件数据集合名不合法。");
  }
  return value;
}

export function assertPluginKey(value: unknown): string {
  if (typeof value !== "string" || !PLUGIN_KEY_PATTERN.test(value)) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件数据键不合法。");
  }
  return value;
}

export function measurePluginValueBytes(value: unknown): number {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件数据必须可序列化为 JSON。", {
      cause: error
    });
  }
  if (serialized === undefined) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件数据必须是可保存的 JSON 值。");
  }
  return Buffer.byteLength(serialized, "utf8");
}

export function isUrlAllowedByPluginPermissions(
  value: string,
  patterns: readonly string[]
): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    return false;
  }
  if (isPrivateHostname(url.hostname)) {
    return false;
  }
  return patterns.some((pattern) => {
    const normalized = pattern.trim();
    if (!normalized) {
      return false;
    }
    if (normalized === url.origin) {
      return true;
    }
    const wildcard = normalized.match(/^https:\/\/\*\.([a-z0-9.-]+)$/i);
    if (!wildcard?.[1]) {
      return false;
    }
    const suffix = wildcard[1].toLowerCase();
    const hostname = url.hostname.toLowerCase();
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  });
}

export function isPrivateHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (
    !normalized ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  ) {
    return true;
  }
  if (normalized.includes(":")) {
    const groups = parseIpv6Groups(normalized);
    if (!groups) {
      return true;
    }
    if (
      groups.every((group) => group === 0) ||
      (groups.slice(0, 7).every((group) => group === 0) &&
        groups[7] === 1)
    ) {
      return true;
    }
    const first = groups[0]!;
    if (
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xff00) === 0xff00 ||
      (first === 0x2001 && groups[1] === 0xdb8)
    ) {
      return true;
    }
    const last32 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
    const mappedIpv4 =
      groups.slice(0, 5).every((group) => group === 0) &&
      (groups[5] === 0xffff || groups[5] === 0);
    const nat64Ipv4 =
      groups[0] === 0x64 &&
      groups[1] === 0xff9b &&
      groups.slice(2, 6).every((group) => group === 0);
    if (mappedIpv4 || nat64Ipv4) {
      return isPrivateHostname(last32);
    }
    return false;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) {
    const octets = normalized.split(".").map(Number);
    if (octets.some((octet) => octet > 255)) {
      return true;
    }
    const [first, second, third] = octets;
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 169 && second === 254) ||
      (first === 172 && second !== undefined && second >= 16 && second <= 31) ||
      (first === 100 &&
        second !== undefined &&
        second >= 64 &&
        second <= 127) ||
      (first === 192 && second === 0 && third === 0) ||
      (first === 192 && second === 0 && third === 2) ||
      (first === 192 && second === 168) ||
      (first === 198 &&
        second !== undefined &&
        (second === 18 || second === 19)) ||
      (first === 198 && second === 51 && third === 100) ||
      (first === 203 && second === 0 && third === 113) ||
      (first !== undefined && first >= 224)
    );
  }
  return false;
}

function parseIpv6Groups(value: string): number[] | null {
  let normalized = value;
  const ipv4Tail = normalized.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (ipv4Tail?.[1]) {
    const octets = ipv4Tail[1].split(".").map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) {
      return null;
    }
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, -ipv4Tail[1].length)}${high}:${low}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) {
    return null;
  }
  const groups = [
    ...head,
    ...Array.from({ length: missing }, () => "0"),
    ...tail
  ];
  if (groups.length !== 8) {
    return null;
  }
  const parsed: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    parsed.push(Number.parseInt(group, 16));
  }
  return parsed;
}
