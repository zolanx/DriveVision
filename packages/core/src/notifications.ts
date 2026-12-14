import { z } from "zod";
import { AppError } from "./errors";

export const NOTIFICATION_SEVERITIES = ["info", "warning", "error"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export type NotificationEventGroup = "inspection" | "account" | "task" | "system";

interface NotificationEventDefinitionBase {
  code: string;
  label: string;
  description: string;
  group: NotificationEventGroup;
  defaultSeverity: NotificationSeverity;
  defaultWecom: boolean;
}

export const NOTIFICATION_EVENT_DEFINITIONS = [
  {
    code: "inspection.succeeded",
    label: "巡检完成",
    description: "巡检完成且本次有新入库内容。",
    group: "inspection",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "inspection.partial_failed",
    label: "巡检部分失败",
    description: "巡检完成，但部分订阅任务失败。",
    group: "inspection",
    defaultSeverity: "warning",
    defaultWecom: true
  },
  {
    code: "inspection.failed",
    label: "巡检失败",
    description: "巡检整体失败或异常终止。",
    group: "inspection",
    defaultSeverity: "error",
    defaultWecom: true
  },
  {
    code: "inspection.cancelled",
    label: "巡检已停止",
    description: "用户主动停止巡检。",
    group: "inspection",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "subscription.completed",
    label: "订阅完成",
    description: "电影或剧集订阅已全部入库。",
    group: "inspection",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "account.auth_expired",
    label: "网盘登录失效",
    description: "网盘账号从已连接变为登录失效。",
    group: "account",
    defaultSeverity: "warning",
    defaultWecom: true
  },
  {
    code: "organize.finished",
    label: "整理任务完成",
    description: "手动整理任务成功、部分失败或失败。",
    group: "task",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "reconcile.finished",
    label: "核对任务完成",
    description: "手动核对任务成功、部分失败或失败。",
    group: "task",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "media.maintenance.finished",
    label: "媒体整理任务完成",
    description: "扫描入库、媒体清理、文件去重、重命名或作品整理完成。",
    group: "task",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "plugin.run_finished",
    label: "插件任务完成",
    description: "插件的一次手动或定时任务执行完成。",
    group: "task",
    defaultSeverity: "info",
    defaultWecom: false
  },
  {
    code: "system.scheduler_failed",
    label: "定时巡检失败",
    description: "定时任务调度器执行异常。",
    group: "system",
    defaultSeverity: "error",
    defaultWecom: true
  }
] as const satisfies readonly NotificationEventDefinitionBase[];

export type NotificationEventCode =
  (typeof NOTIFICATION_EVENT_DEFINITIONS)[number]["code"];

export type NotificationEventDefinition =
  (typeof NOTIFICATION_EVENT_DEFINITIONS)[number];

export const NOTIFICATION_EVENT_CODES = NOTIFICATION_EVENT_DEFINITIONS.map(
  (definition) => definition.code
) as readonly NotificationEventCode[];

export const NOTIFICATION_EVENT_GROUPS: ReadonlyArray<{
  id: NotificationEventGroup;
  label: string;
}> = [
  { id: "inspection", label: "巡检与订阅" },
  { id: "account", label: "网盘账号" },
  { id: "task", label: "手动任务" },
  { id: "system", label: "系统" }
];

export function isNotificationEventCode(
  value: unknown
): value is NotificationEventCode {
  return (
    typeof value === "string" &&
    NOTIFICATION_EVENT_CODES.includes(value as NotificationEventCode)
  );
}

export function getNotificationEventDefinition(
  code: NotificationEventCode
): NotificationEventDefinition {
  const definition = NOTIFICATION_EVENT_DEFINITIONS.find(
    (item) => item.code === code
  );
  if (!definition) {
    throw new Error(`Unknown notification event: ${code}`);
  }
  return definition;
}

export function isNotificationSeverity(
  value: unknown
): value is NotificationSeverity {
  return (
    typeof value === "string" &&
    NOTIFICATION_SEVERITIES.includes(value as NotificationSeverity)
  );
}

export interface NotificationEvent {
  code: NotificationEventCode;
  severity?: NotificationSeverity;
  title: string;
  body: string;
  linkPath?: string | null;
  dedupeKey?: string | null;
  metadata?: Record<string, unknown>;
}

export interface NotificationPayload {
  code: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  linkPath?: string | null;
  occurredAt: string;
}

export interface NotificationChannelField {
  key: string;
  label: string;
  type: "text" | "password" | "url";
  required: boolean;
  secret?: boolean;
  placeholder?: string;
  help?: string;
}

export interface NotificationDeliveryContext {
  baseUrl?: string;
  signal?: AbortSignal;
}

export interface NotificationChannelAdapter<TConfig = unknown> {
  kind: string;
  label: string;
  description: string;
  configFields: readonly NotificationChannelField[];
  configSchema: z.ZodType<TConfig>;
  defaultEventCodes: readonly NotificationEventCode[];
  send(
    config: TConfig,
    payload: NotificationPayload,
    context?: NotificationDeliveryContext
  ): Promise<void>;
  test(config: TConfig, context?: NotificationDeliveryContext): Promise<void>;
}

const WECOM_ROBOT_HOST = "qyapi.weixin.qq.com";
const WECOM_ROBOT_PATH = "/cgi-bin/webhook/send";
const MAX_MESSAGE_CHARS = 3800;

export const wecomRobotConfigSchema = z.object({
  webhookUrl: z
    .string()
    .trim()
    .min(1, "请填写企业微信机器人 Webhook。")
    .max(2_000)
    .refine(isValidWeComRobotWebhook, "请填写有效的企业微信群机器人 Webhook。")
});

export type WeComRobotConfig = z.infer<typeof wecomRobotConfigSchema>;

export function isValidWeComRobotWebhook(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === WECOM_ROBOT_HOST &&
      url.pathname === WECOM_ROBOT_PATH &&
      Boolean(url.searchParams.get("key")?.trim())
    );
  } catch {
    return false;
  }
}

export function buildWeComRobotMarkdown(
  payload: NotificationPayload,
  baseUrl?: string
): string {
  const severityLabel =
    payload.severity === "error"
      ? "错误"
      : payload.severity === "warning"
        ? "警告"
        : "信息";
  const occurredAt = formatNotificationTime(payload.occurredAt);
  const lines = [
    `### 盘影 · ${escapeWeComMarkdown(payload.title)}`,
    "",
    `> 级别：${severityLabel}`,
    `> 时间：${occurredAt}`,
    "",
    escapeWeComMarkdown(payload.body).replace(/\n{3,}/g, "\n\n")
  ];
  const link = absoluteNotificationLink(baseUrl, payload.linkPath);
  if (link) {
    lines.push("", `[查看详情](${link})`);
  }
  return truncateMessage(lines.join("\n"), MAX_MESSAGE_CHARS);
}

function createWeComRobotAdapter(): NotificationChannelAdapter<WeComRobotConfig> {
  return {
    kind: "wecom_robot",
    label: "企业微信群机器人",
    description: "通过企业微信群机器人 Webhook 发送 Markdown 通知。",
    configFields: [
      {
        key: "webhookUrl",
        label: "Webhook 地址",
        type: "password",
        required: true,
        secret: true,
        placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
        help: "只允许企业微信官方机器人地址，Webhook 会加密保存且不会回传浏览器。"
      }
    ],
    configSchema: wecomRobotConfigSchema,
    defaultEventCodes: NOTIFICATION_EVENT_DEFINITIONS.filter(
      (definition) => definition.defaultWecom
    ).map((definition) => definition.code),
    async send(config, payload, context) {
      await postWeComRobot(
        config.webhookUrl,
        buildWeComRobotMarkdown(payload, context?.baseUrl),
        context?.signal
      );
    },
    async test(config, context) {
      await postWeComRobot(
        config.webhookUrl,
        buildWeComRobotMarkdown(
          {
            code: "notification.test",
            severity: "info",
            title: "通知测试",
            body: "企业微信通知渠道配置成功，后续通知会发送到这里。",
            occurredAt: new Date().toISOString()
          },
          context?.baseUrl
        ),
        context?.signal
      );
    }
  };
}

export const wecomRobotAdapter = createWeComRobotAdapter();

export class NotificationChannelRegistry {
  private readonly adapters = new Map<
    string,
    NotificationChannelAdapter<unknown>
  >();

  constructor(adapters: readonly NotificationChannelAdapter<unknown>[] = []) {
    for (const adapter of adapters) {
      this.register(adapter);
    }
  }

  register<TConfig>(adapter: NotificationChannelAdapter<TConfig>): void {
    if (!adapter.kind.trim()) {
      throw new Error("Notification channel adapter requires a kind.");
    }
    if (this.adapters.has(adapter.kind)) {
      throw new Error(
        `Notification channel adapter already registered: ${adapter.kind}`
      );
    }
    this.adapters.set(
      adapter.kind,
      adapter as unknown as NotificationChannelAdapter<unknown>
    );
  }

  get(kind: string): NotificationChannelAdapter<unknown> | null {
    return this.adapters.get(kind) ?? null;
  }

  require(kind: string): NotificationChannelAdapter<unknown> {
    const adapter = this.get(kind);
    if (!adapter) {
      throw new Error(`Unknown notification channel adapter: ${kind}`);
    }
    return adapter;
  }

  list(): readonly NotificationChannelAdapter<unknown>[] {
    return [...this.adapters.values()];
  }
}

export const notificationChannelRegistry = new NotificationChannelRegistry([
  wecomRobotAdapter as unknown as NotificationChannelAdapter<unknown>
]);

export function getNotificationChannelAdapter(
  kind: string
): NotificationChannelAdapter<unknown> | null {
  return notificationChannelRegistry.get(kind);
}

export function listNotificationChannelAdapters(): readonly NotificationChannelAdapter<unknown>[] {
  return notificationChannelRegistry.list();
}

async function postWeComRobot(
  webhookUrl: string,
  content: string,
  signal?: AbortSignal
): Promise<void> {
  const timeout = AbortSignal.timeout(10_000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeout])
    : timeout;
  let response: Response;
  try {
    response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: { content }
      }),
      signal: combinedSignal
    });
  } catch (error) {
    throw new AppError("NOTIFICATION_SEND_FAILED", "企业微信请求失败。", {
      retryable: true,
      cause: error
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AppError("NOTIFICATION_SEND_FAILED", "企业微信返回内容无法解析。", {
      retryable: true
    });
  }

  const result = payload as { errcode?: unknown; errmsg?: unknown };
  const errcode =
    typeof result.errcode === "number" ? result.errcode : Number.NaN;
  if (response.ok && errcode === 0) {
    return;
  }
  if (Number.isNaN(errcode)) {
    throw new AppError("NOTIFICATION_SEND_FAILED", "企业微信返回结构异常。", {
      retryable: true
    });
  }

  const message =
    typeof result.errmsg === "string" && result.errmsg.trim()
      ? result.errmsg.trim()
      : `错误码 ${errcode}`;
  const permanentErrors = new Set([40001, 40013, 40058, 41001, 42001, 93000]);
  const rateLimitErrors = new Set([45009, 45047]);
  if (rateLimitErrors.has(errcode)) {
    throw new AppError("NOTIFICATION_RATE_LIMITED", "企业微信发送频率受限。", {
      retryable: true,
      details: { errcode }
    });
  }
  throw new AppError(
    "NOTIFICATION_SEND_FAILED",
    `企业微信发送失败：${message}`,
    {
      retryable: !permanentErrors.has(errcode),
      details: { errcode }
    }
  );
}

function escapeWeComMarkdown(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/([#>*_`~[\]()])/g, "\\$1")
    .trim();
}

function absoluteNotificationLink(
  baseUrl: string | undefined,
  linkPath: string | null | undefined
): string | null {
  if (!baseUrl || !linkPath || !linkPath.startsWith("/") || linkPath.startsWith("//")) {
    return null;
  }
  return `${baseUrl.replace(/\/+$/, "")}${linkPath}`;
}

function formatNotificationTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

function truncateMessage(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}
