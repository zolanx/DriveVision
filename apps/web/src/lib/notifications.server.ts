import "server-only";
import { z } from "zod";
import {
  AppError,
  NOTIFICATION_EVENT_DEFINITIONS,
  NOTIFICATION_EVENT_GROUPS,
  decryptSecret as decryptStoredNotificationConfig,
  encryptSecret,
  getNotificationEventDefinition,
  isNotificationEventCode,
  isNotificationSeverity,
  type NotificationChannelField,
  type NotificationEvent,
  type NotificationEventCode,
  type NotificationPayload,
  type NotificationSeverity,
  type PluginConfigField,
  type PluginNotificationChannelCapability
} from "@drivevision/core";
import { getEncryptionKey } from "./env.server";
import { query, queryOne, withTransaction } from "./db.server";
import { errorDetails } from "./logger.server";
import { getAppBaseUrl } from "./settings.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";

const MAX_DELIVERY_ATTEMPTS = 5;
const DELIVERY_RETRY_DELAYS_SECONDS = [60, 300, 900, 3_600];
const NOTIFICATION_CHANNEL_ORDER_KEY = "notificationChannelOrder";

const eventCodeSchema = z
  .string()
  .trim()
  .refine(isNotificationEventCode, "不支持的通知类型。")
  .transform((value) => value as NotificationEventCode);

const eventCodesSchema = z
  .array(eventCodeSchema)
  .max(NOTIFICATION_EVENT_DEFINITIONS.length)
  .transform((values) => [...new Set(values)]);

const configSchema = z.record(z.string(), z.unknown());

export const notificationChannelCreateSchema = z.object({
  kind: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1, "请填写渠道名称。").max(80),
  enabled: z.boolean().optional(),
  eventCodes: eventCodesSchema.optional(),
  config: configSchema
});

export const notificationChannelUpdateSchema = z.object({
  name: z.string().trim().min(1, "请填写渠道名称。").max(80).optional(),
  enabled: z.boolean().optional(),
  eventCodes: eventCodesSchema.optional(),
  config: configSchema.optional()
});

export const notificationChannelOrderSchema = z
  .object({
    channelIds: z.array(z.number().int().positive()).max(100)
  })
  .refine(
    (value) => new Set(value.channelIds).size === value.channelIds.length,
    "通知渠道排序包含重复项。"
  );

export const notificationReadSchema = z
  .object({
    ids: z.array(z.number().int().positive()).max(200).optional(),
    all: z.boolean().optional()
  })
  .refine(
    (value) => value.all === true || (value.ids?.length ?? 0) > 0,
    "请选择要标记的通知。"
  );

export interface NotificationView {
  id: number;
  eventCode: string;
  eventLabel: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResult {
  items: NotificationView[];
  nextCursor: number | null;
  unreadCount: number;
}

export interface NotificationChannelView {
  id: number;
  kind: string;
  kindLabel: string;
  name: string;
  enabled: boolean;
  eventCodes: string[];
  configured: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationChannelDefinitionView {
  kind: string;
  label: string;
  description: string;
  configFields: readonly NotificationChannelField[];
  defaultEventCodes: readonly string[];
}

export interface NotificationSettingsView {
  channels: NotificationChannelView[];
  definitions: NotificationChannelDefinitionView[];
  events: typeof NOTIFICATION_EVENT_DEFINITIONS;
  groups: typeof NOTIFICATION_EVENT_GROUPS;
}

interface NotificationRow {
  id: number;
  event_code: string;
  severity: string;
  title: string;
  body: string;
  link_path: string | null;
  read_at: Date | string | null;
  created_at: Date | string;
}

interface NotificationChannelRow {
  id: number;
  kind: string;
  capability_id: string | null;
  capability_label?: string;
  name: string;
  enabled: boolean;
  config_encrypted: string;
  event_codes: string[];
  created_at: Date | string;
  updated_at: Date | string;
}

interface DeliveryRow {
  id: number;
  notification_id: number;
  channel_id: number;
  attempts: number;
}

interface DeliveryContextRow {
  delivery_id: number;
  attempts: number;
  notification_id: number;
  event_code: string;
  severity: string;
  title: string;
  body: string;
  link_path: string | null;
  created_at: Date | string;
  channel_id: number;
  channel_kind: string;
  channel_capability_id: string | null;
  channel_name: string;
  channel_enabled: boolean;
  config_encrypted: string;
}

interface NotificationCapabilityRow {
  capability_id: string;
  plugin_id: string;
  label: string;
  description: string;
  descriptor: PluginNotificationChannelCapability;
}

interface NotificationRuntimeState {
  driveVisionNotificationDispatchTimer?: ReturnType<typeof setTimeout>;
  driveVisionNotificationDispatchInterval?: ReturnType<typeof setInterval>;
  driveVisionNotificationDispatching?: boolean;
}

const runtime = globalThis as typeof globalThis & NotificationRuntimeState;

export async function getNotificationSettingsView(): Promise<NotificationSettingsView> {
  return {
    channels: await listNotificationChannels(),
    definitions: await listNotificationChannelDefinitions(),
    events: NOTIFICATION_EVENT_DEFINITIONS,
    groups: NOTIFICATION_EVENT_GROUPS
  };
}

export async function listNotificationChannelDefinitions(): Promise<
  NotificationChannelDefinitionView[]
> {
  const rows = await query<NotificationCapabilityRow>(
    `select capability.capability_id, capability.plugin_id,
            capability.label, capability.description, capability.descriptor
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.type = 'notification-channel'
       and capability.status = 'active'
       and installation.status = 'installed'
       and installation.enabled = true
     order by capability.capability_id`
  );
  return rows.rows
    .filter(
      (row) => row.descriptor.type === "notification-channel"
    )
    .map((row) => ({
      kind: row.capability_id,
      label: row.label,
      description: row.description,
      configFields: row.descriptor.configFields.map(toNotificationField),
      defaultEventCodes: row.descriptor.defaultEvents
    }));
}

export async function listNotifications(options: {
  cursor?: number | null;
  limit?: number;
  unread?: boolean;
  severity?: NotificationSeverity | null;
} = {}): Promise<NotificationListResult> {
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 30)));
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.unread) {
    conditions.push("read_at is null");
  }
  if (options.severity) {
    params.push(options.severity);
    conditions.push(`severity = $${params.length}`);
  }
  if (options.cursor) {
    params.push(options.cursor);
    conditions.push(`id < $${params.length}`);
  }
  params.push(limit + 1);
  const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
  const result = await query<NotificationRow>(
    `select id, event_code, severity, title, body, link_path, read_at, created_at
     from notification
     ${where}
     order by id desc
     limit $${params.length}`,
    params
  );
  const hasMore = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);
  return {
    items: rows.map(toNotificationView),
    nextCursor: hasMore ? rows[rows.length - 1]?.id ?? null : null,
    unreadCount: await getUnreadNotificationCount()
  };
}

export async function getUnreadNotificationCount(): Promise<number> {
  const row = await queryOne<{ count: number }>(
    "select count(*)::int as count from notification where read_at is null"
  );
  return row?.count ?? 0;
}

export async function markNotificationsRead(input: {
  ids?: number[];
  all?: boolean;
}): Promise<number> {
  if (input.all) {
    const result = await query(
      "update notification set read_at = now() where read_at is null"
    );
    return result.rowCount ?? 0;
  }
  const ids = [...new Set(input.ids ?? [])];
  if (ids.length === 0) {
    return 0;
  }
  const result = await query(
    `update notification set read_at = now()
     where read_at is null and id = any($1::bigint[])`,
    [ids]
  );
  return result.rowCount ?? 0;
}

export async function clearNotifications(ids?: number[]): Promise<number> {
  const normalized = [...new Set(ids ?? [])];
  const result =
    normalized.length > 0
      ? await query("delete from notification where id = any($1::bigint[])", [
          normalized
        ])
      : await query("delete from notification");
  return result.rowCount ?? 0;
}

export async function cleanupNotificationDeliveriesByRetention(): Promise<number> {
  const rows = await query<{
    capability_id: string;
    config: unknown;
  }>(
    `select capability.capability_id, installation.config
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.type = 'notification-channel'
       and capability.status = 'active'
       and installation.status = 'installed'`
  );
  let deleted = 0;
  for (const row of rows.rows) {
    const config =
      row.config && typeof row.config === "object"
        ? (row.config as Record<string, unknown>)
        : {};
    if (
      typeof config.notificationRetentionDays !== "number" ||
      !Number.isFinite(config.notificationRetentionDays)
    ) {
      continue;
    }
    const days = Math.max(
      1,
      Math.min(365, Math.trunc(config.notificationRetentionDays))
    );
    const result = await query(
      `delete from notification_delivery delivery
       using notification_channel channel
       where delivery.channel_id = channel.id
         and channel.capability_id = $1
         and delivery.created_at < now() - ($2 || ' days')::interval`,
      [row.capability_id, String(days)]
    );
    deleted += result.rowCount ?? 0;
  }
  return deleted;
}

export async function listNotificationChannels(): Promise<NotificationChannelView[]> {
  const result = await query<NotificationChannelRow>(
    `select channel.id, channel.kind, channel.capability_id,
            coalesce(capability.label, channel.kind) as capability_label,
            channel.name, channel.enabled, channel.config_encrypted,
            channel.event_codes, channel.created_at, channel.updated_at
     from notification_channel channel
     left join plugin_capability capability
       on capability.capability_id =
          coalesce(channel.capability_id, channel.kind)
     order by channel.created_at, channel.id`
  );
  const order = await getNotificationChannelOrder();
  const positions = new Map(order.map((id, index) => [id, index]));
  const rows = [...result.rows].sort((left, right) => {
    const leftPosition = positions.get(left.id);
    const rightPosition = positions.get(right.id);
    if (leftPosition === undefined && rightPosition === undefined) {
      return 0;
    }
    if (leftPosition === undefined) {
      return 1;
    }
    if (rightPosition === undefined) {
      return -1;
    }
    return leftPosition - rightPosition;
  });
  return rows.map(toNotificationChannelView);
}

export async function createNotificationChannel(
  input: unknown
): Promise<NotificationChannelView> {
  const parsed = notificationChannelCreateSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "通知渠道参数不合法。"
    );
  }
  const capability = await requireNotificationCapability(parsed.data.kind);
  const config = parseChannelConfig(
    capability.descriptor.configFields,
    parsed.data.config
  );
  const eventCodes =
    parsed.data.eventCodes ?? capability.descriptor.defaultEvents;
  const result = await query<NotificationChannelRow>(
    `insert into notification_channel (
       kind, capability_id, name, enabled, config_encrypted, event_codes
     )
     values ($1, $1, $2, $3, $4, $5::text[])
     returning id, kind, capability_id, name, enabled, config_encrypted,
               event_codes, created_at, updated_at`,
    [
      capability.capability_id,
      parsed.data.name,
      parsed.data.enabled ?? true,
      encryptSecret(JSON.stringify(config), getEncryptionKey()),
      eventCodes
    ]
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError("INTERNAL_ERROR", "通知渠道创建失败。");
  }
  return toNotificationChannelView({
    ...row,
    capability_label: capability.label
  });
}

export async function updateNotificationChannel(
  channelId: number,
  input: unknown
): Promise<NotificationChannelView> {
  const parsed = notificationChannelUpdateSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "通知渠道参数不合法。"
    );
  }
  const current = await queryOne<NotificationChannelRow>(
    `select id, kind, capability_id, name, enabled, config_encrypted,
            event_codes, created_at, updated_at
     from notification_channel where id = $1`,
    [channelId]
  );
  if (!current) {
    throw new AppError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。");
  }
  const capabilityId = current.capability_id ?? current.kind;
  const capability = await getNotificationCapability(capabilityId);
  if (!capability) {
    throw new AppError(
      "NOTIFICATION_CHANNEL_INVALID",
      `通知渠道能力不可用：${capabilityId}`
    );
  }
  const config = parsed.data.config
    ? parseChannelConfig(
        capability.descriptor.configFields,
        {
          ...decryptChannelConfig(current.config_encrypted),
          ...parsed.data.config
        }
      )
    : null;
  const eventCodes = parsed.data.eventCodes ?? current.event_codes;
  const result = await query<NotificationChannelRow>(
    `update notification_channel
     set name = $2, enabled = $3, event_codes = $4::text[],
         config_encrypted = coalesce($5, config_encrypted)
     where id = $1
     returning id, kind, capability_id, name, enabled, config_encrypted,
               event_codes, created_at, updated_at`,
    [
      channelId,
      parsed.data.name ?? current.name,
      parsed.data.enabled ?? current.enabled,
      eventCodes,
      config ? encryptSecret(JSON.stringify(config), getEncryptionKey()) : null
    ]
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。");
  }
  return toNotificationChannelView({
    ...row,
    capability_label: capability.label
  });
}

export async function deleteNotificationChannel(
  channelId: number
): Promise<void> {
  const result = await query(
    "delete from notification_channel where id = $1",
    [channelId]
  );
  if (!result.rowCount) {
    throw new AppError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。");
  }
}

export async function reorderNotificationChannels(input: unknown): Promise<void> {
  const parsed = notificationChannelOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "通知渠道排序参数不合法。"
    );
  }
  const current = await query<{ id: number }>(
    "select id from notification_channel order by id"
  );
  const currentIds = current.rows
    .map((row) => row.id)
    .sort((left, right) => left - right);
  const requestedIds = [...parsed.data.channelIds].sort(
    (left, right) => left - right
  );
  if (
    currentIds.length !== requestedIds.length ||
    currentIds.some((id, index) => id !== requestedIds[index])
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      "通知渠道列表已变化，请刷新页面后重试。"
    );
  }
  await query(
    `insert into app_setting (key, value_json) values ($1, $2::jsonb)
     on conflict (key) do update set value_json = excluded.value_json`,
    [NOTIFICATION_CHANNEL_ORDER_KEY, JSON.stringify(parsed.data.channelIds)]
  );
}

export async function testNotificationChannel(
  channelId: number
): Promise<{ latencyMs: number }> {
  const row = await queryOne<NotificationChannelRow>(
    `select id, kind, capability_id, name, enabled, config_encrypted,
            event_codes, created_at, updated_at
     from notification_channel where id = $1`,
    [channelId]
  );
  if (!row) {
    throw new AppError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。");
  }
  const capabilityId = row.capability_id ?? row.kind;
  const capability = await requireNotificationCapability(capabilityId);
  const config = parseChannelConfig(
    capability.descriptor.configFields,
    decryptChannelConfig(row.config_encrypted)
  );
  const startedAt = Date.now();
  await callNotificationCapability(
    capability,
    "notificationChannel.test",
    {
      capabilityId,
      config,
      context: { baseUrl: await getAppBaseUrl() }
    }
  );
  return { latencyMs: Date.now() - startedAt };
}

export async function emitNotification(
  event: NotificationEvent
): Promise<number | null> {
  try {
    const normalized = normalizeNotificationEvent(event);
    const notificationId = await withTransaction(async (client) => {
      const inserted = await client.query<{ id: number }>(
        `insert into notification
           (event_code, severity, title, body, link_path, metadata, dedupe_key)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7)
         on conflict (dedupe_key) where dedupe_key is not null do nothing
         returning id`,
        [
          normalized.code,
          normalized.severity,
          normalized.title,
          normalized.body,
          normalized.linkPath,
          JSON.stringify(normalized.metadata),
          normalized.dedupeKey
        ]
      );
      const id = inserted.rows[0]?.id;
      if (!id) {
        return null;
      }
      const channels = await client.query<{ id: number }>(
        `select id from notification_channel
         where enabled = true and $1 = any(event_codes)`,
        [normalized.code]
      );
      for (const channel of channels.rows) {
        await client.query(
          `insert into notification_delivery (notification_id, channel_id)
           values ($1, $2)
           on conflict (notification_id, channel_id) do nothing`,
          [id, channel.id]
        );
      }
      return id;
    });
    if (notificationId) {
      scheduleNotificationDispatch();
    }
    return notificationId;
  } catch (error) {
    console.error("Notification emit failed", errorDetails(error));
    return null;
  }
}

export function startNotificationDispatcher(): void {
  if (runtime.driveVisionNotificationDispatchInterval) {
    return;
  }
  runtime.driveVisionNotificationDispatchInterval = setInterval(() => {
    void dispatchNotificationDeliveries();
  }, 30_000);
  void dispatchNotificationDeliveries();
}

export async function dispatchNotificationDeliveries(
  limit = 20
): Promise<number> {
  if (runtime.driveVisionNotificationDispatching) {
    return 0;
  }
  runtime.driveVisionNotificationDispatching = true;
  let processed = 0;
  try {
    await query(
      `update notification_delivery
       set status = 'failed', next_attempt_at = now(),
           error_code = 'DELIVERY_STALE',
           error_message = '通知投递超时，已重新排队。'
       where status = 'sending' and updated_at < now() - interval '10 minutes'`
    );
    const baseUrl = await getAppBaseUrl();
    for (let index = 0; index < limit; index += 1) {
      const delivery = await claimDelivery();
      if (!delivery) {
        break;
      }
      await processDelivery(delivery, baseUrl);
      processed += 1;
    }
  } catch (error) {
    console.error("Notification dispatch failed", errorDetails(error));
  } finally {
    runtime.driveVisionNotificationDispatching = false;
  }
  return processed;
}

function scheduleNotificationDispatch(): void {
  if (runtime.driveVisionNotificationDispatchTimer) {
    return;
  }
  runtime.driveVisionNotificationDispatchTimer = setTimeout(() => {
    runtime.driveVisionNotificationDispatchTimer = undefined;
    void dispatchNotificationDeliveries();
  }, 800);
}

async function claimDelivery(): Promise<DeliveryRow | null> {
  return queryOne<DeliveryRow>(
    `with candidate as (
       select id
       from notification_delivery
       where status = 'pending'
          or (
            status = 'failed'
            and next_attempt_at is not null
            and next_attempt_at <= now()
          )
       order by id
       for update skip locked
       limit 1
     )
     update notification_delivery delivery
     set status = 'sending', attempts = delivery.attempts + 1, updated_at = now()
     from candidate
     where delivery.id = candidate.id
     returning delivery.id, delivery.notification_id, delivery.channel_id, delivery.attempts`
  );
}

async function processDelivery(
  delivery: DeliveryRow,
  baseUrl: string
): Promise<void> {
  const row = await queryOne<DeliveryContextRow>(
    `select d.id as delivery_id, d.attempts,
            n.id as notification_id, n.event_code, n.severity, n.title, n.body,
            n.link_path, n.created_at,
            c.id as channel_id, c.kind as channel_kind, c.name as channel_name,
            c.capability_id as channel_capability_id,
            c.enabled as channel_enabled, c.config_encrypted
     from notification_delivery d
     join notification n on n.id = d.notification_id
     join notification_channel c on c.id = d.channel_id
     where d.id = $1`,
    [delivery.id]
  );
  if (!row) {
    return;
  }
  if (!row.channel_enabled) {
    await markDeliverySkipped(delivery.id, "渠道已停用。");
    return;
  }
  const capabilityId = row.channel_capability_id ?? row.channel_kind;
  const capability = await getNotificationCapability(capabilityId);
  if (!capability) {
    await markDeliveryFailure(
      delivery,
      new AppError(
        "NOTIFICATION_CHANNEL_INVALID",
        `不支持的通知渠道：${capabilityId}`
      )
    );
    return;
  }
  try {
    const config = parseChannelConfig(
      capability.descriptor.configFields,
      decryptChannelConfig(row.config_encrypted)
    );
    const payload: NotificationPayload = {
      code: row.event_code,
      severity: isNotificationSeverity(row.severity) ? row.severity : "info",
      title: row.title,
      body: row.body,
      linkPath: row.link_path,
      occurredAt: toIso(row.created_at)
    };
    await callNotificationCapability(
      capability,
      "notificationChannel.send",
      {
        capabilityId,
        config,
        payload,
        context: { baseUrl }
      }
    );
    await query(
      `update notification_delivery
       set status = 'succeeded', sent_at = now(), next_attempt_at = null,
           error_code = null, error_message = null
       where id = $1`,
      [delivery.id]
    );
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "PLUGIN_DISABLED" ||
        error.code === "PLUGIN_NOT_INSTALLED")
    ) {
      await markDeliverySkipped(delivery.id, "插件已停用。");
      return;
    }
    await markDeliveryFailure(delivery, error);
  }
}

async function markDeliverySkipped(
  deliveryId: number,
  message: string
): Promise<void> {
  await query(
    `update notification_delivery
     set status = 'skipped', next_attempt_at = null,
         error_code = 'CHANNEL_DISABLED', error_message = $2
     where id = $1`,
    [deliveryId, message]
  );
}

async function markDeliveryFailure(
  delivery: DeliveryRow,
  error: unknown
): Promise<void> {
  const appError =
    error instanceof AppError
      ? error
      : new AppError("NOTIFICATION_SEND_FAILED", "通知发送失败。", {
          retryable: true,
          cause: error
        });
  const exhausted = delivery.attempts >= MAX_DELIVERY_ATTEMPTS;
  const retryable = appError.retryable && !exhausted;
  const retryDelay =
    DELIVERY_RETRY_DELAYS_SECONDS[
      Math.min(delivery.attempts - 1, DELIVERY_RETRY_DELAYS_SECONDS.length - 1)
    ] ?? 3_600;
  await query(
    `update notification_delivery
     set status = 'failed',
         next_attempt_at = case when $2 then now() + make_interval(secs => $3) else null end,
         error_code = $4, error_message = $5
     where id = $1`,
    [delivery.id, retryable, retryDelay, appError.code, appError.message]
  );
}

function normalizeNotificationEvent(event: NotificationEvent): NotificationEvent {
  const definition = getNotificationEventDefinition(event.code);
  const severity = event.severity ?? definition.defaultSeverity;
  if (!isNotificationSeverity(severity)) {
    throw new AppError("VALIDATION_ERROR", "通知级别不合法。");
  }
  const title = event.title.trim().slice(0, 200);
  const body = event.body.trim().slice(0, 4_000);
  if (!title || !body) {
    throw new AppError("VALIDATION_ERROR", "通知标题和内容不能为空。");
  }
  const linkPath = normalizeLinkPath(event.linkPath);
  const dedupeKey = event.dedupeKey?.trim().slice(0, 200) || null;
  return {
    ...event,
    severity,
    title,
    body,
    linkPath,
    dedupeKey,
    metadata: event.metadata ?? {}
  };
}

function normalizeLinkPath(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  return trimmed.slice(0, 1_000);
}

async function getNotificationCapability(
  capabilityId: string
): Promise<NotificationCapabilityRow | null> {
  const row = await queryOne<NotificationCapabilityRow>(
    `select capability.capability_id, capability.plugin_id, capability.label,
            capability.description, capability.descriptor
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.capability_id = $1
       and capability.type = 'notification-channel'
       and capability.status = 'active'
       and installation.status = 'installed'`,
    [capabilityId]
  );
  return row?.descriptor.type === "notification-channel" ? row : null;
}

async function requireNotificationCapability(
  capabilityId: string
): Promise<NotificationCapabilityRow> {
  const capability = await getNotificationCapability(capabilityId);
  if (!capability) {
    throw new AppError(
      "NOTIFICATION_CHANNEL_INVALID",
      `不支持的通知渠道：${capabilityId}`
    );
  }
  return capability;
}

function parseChannelConfig(
  fields: readonly PluginConfigField[],
  input: unknown
): Record<string, unknown> {
  const raw =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    const value = raw[field.key];
    if (value === undefined || value === null || value === "") {
      if (field.required) {
        throw new AppError(
          "VALIDATION_ERROR",
          `请填写${field.label}。`
        );
      }
      if (field.defaultValue !== undefined) {
        config[field.key] = field.defaultValue;
      }
      continue;
    }
    if (field.type === "number") {
      const number = Number(value);
      if (!Number.isFinite(number)) {
        throw new AppError(
          "VALIDATION_ERROR",
          `${field.label}必须是数字。`
        );
      }
      config[field.key] = number;
      continue;
    }
    if (field.type === "boolean") {
      config[field.key] = value === true || value === "true";
      continue;
    }
    if (field.type === "select") {
      const selected = String(value).trim();
      if (
        field.options &&
        !field.options.some((option) => option.value === selected)
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          `${field.label}的选项不合法。`
        );
      }
      config[field.key] = selected;
      continue;
    }
    const text = String(value).trim();
    if (!text && field.required) {
      throw new AppError(
        "VALIDATION_ERROR",
        `请填写${field.label}。`
      );
    }
    if (text) {
      config[field.key] = text;
    }
  }
  return config;
}

function decryptChannelConfig(encrypted: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(
      decryptStoredNotificationConfig(encrypted, getEncryptionKey())
    );
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  } catch (error) {
    throw new AppError(
      "NOTIFICATION_CHANNEL_INVALID",
      "通知渠道配置无法读取，请重新填写。",
      { cause: error }
    );
  }
}

async function callNotificationCapability<T = unknown>(
  capability: NotificationCapabilityRow,
  method: string,
  params: unknown
): Promise<T> {
  const runtime = await loadRuntimePluginPackage(capability.plugin_id, {
    requireEnabled: true
  });
  return callRuntimePlugin<T>(runtime, method, params, 30_000);
}

function toNotificationField(field: PluginConfigField): NotificationChannelField {
  const type: NotificationChannelField["type"] =
    field.type === "url"
      ? "url"
      : field.type === "password" || field.secret
        ? "password"
        : "text";
  return {
    key: field.key,
    label: field.label,
    type,
    required: field.required === true,
    secret: field.secret,
    placeholder: field.placeholder,
    help: field.help
  };
}

function toNotificationView(row: NotificationRow): NotificationView {
  const definition = isNotificationEventCode(row.event_code)
    ? getNotificationEventDefinition(row.event_code)
    : null;
  return {
    id: row.id,
    eventCode: row.event_code,
    eventLabel: definition?.label ?? row.event_code,
    severity: isNotificationSeverity(row.severity) ? row.severity : "info",
    title: row.title,
    body: row.body,
    linkPath: row.link_path,
    readAt: row.read_at ? toIso(row.read_at) : null,
    createdAt: toIso(row.created_at)
  };
}

function toNotificationChannelView(
  row: NotificationChannelRow
): NotificationChannelView {
  const capabilityId = row.capability_id ?? row.kind;
  return {
    id: row.id,
    kind: capabilityId,
    kindLabel: row.capability_label ?? capabilityId,
    name: row.name,
    enabled: row.enabled,
    eventCodes: row.event_codes,
    configured: Boolean(row.config_encrypted),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

async function getNotificationChannelOrder(): Promise<number[]> {
  const row = await queryOne<{ value_json: unknown }>(
    "select value_json from app_setting where key = $1",
    [NOTIFICATION_CHANNEL_ORDER_KEY]
  );
  if (!Array.isArray(row?.value_json)) {
    return [];
  }
  return row.value_json.filter(
    (value): value is number =>
      typeof value === "number" && Number.isInteger(value) && value > 0
  );
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
