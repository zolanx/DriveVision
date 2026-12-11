import "server-only";
import {
  AppError,
  PLUGIN_KV_LIMITS,
  PLUGIN_SECRET_LIMITS,
  assertPluginCollection,
  assertPluginId,
  assertPluginKey,
  decryptSecret,
  encryptSecret,
  measurePluginValueBytes,
  type PluginStorageItem,
  type PluginStorageUsage
} from "@drivevision/core";
import { getEncryptionKey } from "./env.server";
import { query, queryOne, withTransaction } from "./db.server";

interface PluginKvRow {
  key: string;
  value: unknown;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PluginKvUsageRow {
  bytes: number;
  keys: number;
}

interface PluginSecretUsageRow {
  keys: number;
}

export async function getPluginKv<T = unknown>(
  pluginId: string,
  collection: string,
  key: string
): Promise<PluginStorageItem<T> | null> {
  normalizeScope(pluginId, collection, key);
  const row = await queryOne<PluginKvRow>(
    `select key, value, created_at, updated_at
     from plugin_kv
     where plugin_id = $1 and collection = $2 and key = $3`,
    [pluginId, collection, key]
  );
  return row ? toStorageItem<T>(row) : null;
}

export async function setPluginKv<T = unknown>(
  pluginId: string,
  collection: string,
  key: string,
  value: T
): Promise<void> {
  normalizeScope(pluginId, collection, key);
  const valueBytes = measurePluginValueBytes(value);
  if (valueBytes > PLUGIN_KV_LIMITS.maxValueBytes) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      `单个插件数据不能超过 ${Math.floor(PLUGIN_KV_LIMITS.maxValueBytes / 1024)} KB。`
    );
  }
  const serialized = JSON.stringify(value);
  await withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [pluginId]);
    const existing = await client.query<{ value_bytes: number }>(
      `select value_bytes
       from plugin_kv
       where plugin_id = $1 and collection = $2 and key = $3`,
      [pluginId, collection, key]
    );
    const usage = await client.query<PluginKvUsageRow>(
      `select coalesce(sum(value_bytes), 0)::bigint as bytes,
              count(*)::int as keys
       from plugin_kv
       where plugin_id = $1`,
      [pluginId]
    );
    const current = usage.rows[0] ?? { bytes: 0, keys: 0 };
    const previousBytes = existing.rows[0]?.value_bytes ?? 0;
    const nextBytes = current.bytes - previousBytes + valueBytes;
    const nextKeys = current.keys + (existing.rows[0] ? 0 : 1);
    assertPluginKvQuota(nextBytes, nextKeys);
    await client.query(
      `insert into plugin_kv (
         plugin_id, collection, key, value, value_bytes
       ) values ($1, $2, $3, $4::jsonb, $5)
       on conflict (plugin_id, collection, key) do update set
         value = excluded.value,
         value_bytes = excluded.value_bytes`,
      [pluginId, collection, key, serialized, valueBytes]
    );
  });
}

export async function deletePluginKv(
  pluginId: string,
  collection: string,
  key: string
): Promise<boolean> {
  normalizeScope(pluginId, collection, key);
  const result = await query(
    `delete from plugin_kv
     where plugin_id = $1 and collection = $2 and key = $3`,
    [pluginId, collection, key]
  );
  return Boolean(result.rowCount);
}

export async function listPluginKv<T = unknown>(
  pluginId: string,
  collection: string,
  options: { limit?: number } = {}
): Promise<PluginStorageItem<T>[]> {
  assertPluginId(pluginId);
  assertPluginCollection(collection);
  const limit = Math.max(
    1,
    Math.min(PLUGIN_KV_LIMITS.maxKeys, Math.trunc(options.limit ?? 500))
  );
  const result = await query<PluginKvRow>(
    `select key, value, created_at, updated_at
     from plugin_kv
     where plugin_id = $1 and collection = $2
     order by updated_at desc, key asc
     limit $3`,
    [pluginId, collection, limit]
  );
  return result.rows.map((row) => toStorageItem<T>(row));
}

export async function clearPluginKv(
  pluginId: string,
  collection?: string
): Promise<number> {
  assertPluginId(pluginId);
  if (collection !== undefined) {
    assertPluginCollection(collection);
  }
  const result =
    collection === undefined
      ? await query("delete from plugin_kv where plugin_id = $1", [pluginId])
      : await query(
          "delete from plugin_kv where plugin_id = $1 and collection = $2",
          [pluginId, collection]
        );
  return result.rowCount ?? 0;
}

export async function getPluginKvUsage(
  pluginId: string
): Promise<PluginStorageUsage> {
  assertPluginId(pluginId);
  const row = await queryOne<PluginKvUsageRow>(
    `select coalesce(sum(value_bytes), 0)::bigint as bytes,
            count(*)::int as keys
     from plugin_kv
     where plugin_id = $1`,
    [pluginId]
  );
  return { bytes: row?.bytes ?? 0, keys: row?.keys ?? 0 };
}

export async function getPluginSecret(
  pluginId: string,
  key: string
): Promise<string | null> {
  normalizePluginKey(pluginId, key);
  const row = await queryOne<{ value_encrypted: string }>(
    `select value_encrypted
     from plugin_secret
     where plugin_id = $1 and key = $2`,
    [pluginId, key]
  );
  if (!row) {
    return null;
  }
  try {
    return decryptSecret(row.value_encrypted, getEncryptionKey());
  } catch (error) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件密钥无法解密。", {
      cause: error
    });
  }
}

export async function setPluginSecret(
  pluginId: string,
  key: string,
  value: string
): Promise<void> {
  normalizePluginKey(pluginId, key);
  if (typeof value !== "string" || value.length === 0) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件密钥不能为空。");
  }
  const valueBytes = Buffer.byteLength(value, "utf8");
  if (valueBytes > PLUGIN_SECRET_LIMITS.maxValueBytes) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      `单个插件密钥不能超过 ${Math.floor(PLUGIN_SECRET_LIMITS.maxValueBytes / 1024)} KB。`
    );
  }
  const encrypted = encryptSecret(value, getEncryptionKey());
  await withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `${pluginId}:secrets`
    ]);
    const existing = await client.query<{ key: string }>(
      `select key from plugin_secret where plugin_id = $1 and key = $2`,
      [pluginId, key]
    );
    const usage = await client.query<PluginSecretUsageRow>(
      `select count(*)::int as keys from plugin_secret where plugin_id = $1`,
      [pluginId]
    );
    if (
      !existing.rows[0] &&
      (usage.rows[0]?.keys ?? 0) >= PLUGIN_SECRET_LIMITS.maxKeys
    ) {
      throw new AppError(
        "PLUGIN_QUOTA_EXCEEDED",
        `插件密钥数量不能超过 ${PLUGIN_SECRET_LIMITS.maxKeys} 个。`
      );
    }
    await client.query(
      `insert into plugin_secret (plugin_id, key, value_encrypted)
       values ($1, $2, $3)
       on conflict (plugin_id, key) do update set
         value_encrypted = excluded.value_encrypted`,
      [pluginId, key, encrypted]
    );
  });
}

export async function deletePluginSecret(
  pluginId: string,
  key: string
): Promise<boolean> {
  normalizePluginKey(pluginId, key);
  const result = await query(
    "delete from plugin_secret where plugin_id = $1 and key = $2",
    [pluginId, key]
  );
  return Boolean(result.rowCount);
}

export async function listPluginSecretKeys(
  pluginId: string
): Promise<string[]> {
  assertPluginId(pluginId);
  const result = await query<{ key: string }>(
    `select key from plugin_secret where plugin_id = $1 order by key`,
    [pluginId]
  );
  return result.rows.map((row) => row.key);
}

export async function clearPluginSecrets(pluginId: string): Promise<number> {
  assertPluginId(pluginId);
  const result = await query(
    "delete from plugin_secret where plugin_id = $1",
    [pluginId]
  );
  return result.rowCount ?? 0;
}

function normalizeScope(
  pluginId: string,
  collection: string,
  key: string
): void {
  assertPluginId(pluginId);
  assertPluginCollection(collection);
  assertPluginKey(key);
}

function normalizePluginKey(pluginId: string, key: string): void {
  assertPluginId(pluginId);
  assertPluginKey(key);
}

function assertPluginKvQuota(bytes: number, keys: number): void {
  if (bytes > PLUGIN_KV_LIMITS.maxTotalBytes) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      `插件数据总量不能超过 ${Math.floor(PLUGIN_KV_LIMITS.maxTotalBytes / 1024 / 1024)} MB。`
    );
  }
  if (keys > PLUGIN_KV_LIMITS.maxKeys) {
    throw new AppError(
      "PLUGIN_QUOTA_EXCEEDED",
      `插件数据条目不能超过 ${PLUGIN_KV_LIMITS.maxKeys} 个。`
    );
  }
}

function toStorageItem<T>(row: PluginKvRow): PluginStorageItem<T> {
  return {
    key: row.key,
    value: row.value as T,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at)
  };
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

