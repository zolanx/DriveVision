import "server-only";
import {
  AppError,
  RESERVED_BUILTIN_CAPABILITY_IDS,
  isBuiltInPluginId,
  parsePluginCapabilityDescriptors,
  type PluginCapabilityDescriptor,
  type PluginCapabilityType,
  type PluginManifest,
  type PluginPermissions
} from "@drivevision/core";
import { query, withTransaction } from "./db.server";

export interface PluginCapabilityRow {
  capability_id: string;
  plugin_id: string;
  type: PluginCapabilityType;
  label: string;
  description: string;
  descriptor: PluginCapabilityDescriptor;
  status: "active" | "retired";
  plugin_version: string;
  created_at: Date;
  updated_at: Date;
}

export interface PluginCapabilityView {
  id: string;
  pluginId: string;
  type: PluginCapabilityType;
  label: string;
  description: string;
  status: "active" | "retired";
  pluginVersion: string;
  descriptor: PluginCapabilityDescriptor;
}

const RESERVED_OWNERS = new Map<string, string>([
  ["pan115", "pan115"],
  ["quark", "quark"],
  ["uc", "uc"],
  ["guangya", "guangya"],
  ["tianyi", "tianyi"],
  ["pan123", "pan123"],
  ["tmdb", "tmdb"],
  ["douban", "douban"],
  ["wecom_robot", "wecom_robot"],
  ["douban-wish.sync", "douban-wish"]
]);

const PERMISSION_BY_TYPE: Record<PluginCapabilityType, keyof PluginPermissions> =
  {
    "cloud-client": "cloudClient",
    "metadata-provider": "metadataProvider",
    "notification-channel": "notificationChannel",
    task: "scheduler",
    service: "services"
  };

export async function replacePluginCapabilities(input: {
  pluginId: string;
  pluginVersion: string;
  manifest: PluginManifest;
  capabilities: unknown;
}): Promise<PluginCapabilityDescriptor[]> {
  const capabilities = parsePluginCapabilityDescriptors(input.capabilities);
  assertCapabilityPermissions(input.manifest, capabilities);
  for (const capability of capabilities) {
    assertCapabilityOwnership(input.pluginId, capability.id);
  }
  if (
    (input.manifest.activation === "required" ||
      input.manifest.activation === "always-on") &&
    capabilities.length === 0
  ) {
    throw new AppError(
      "PLUGIN_CAPABILITY_UNAVAILABLE",
      `${input.manifest.name} 必须注册至少一个能力。`
    );
  }
  try {
    await withTransaction(async (client) => {
      const conflicts = await client.query<{
        capability_id: string;
        plugin_id: string;
      }>(
        `select capability_id, plugin_id
         from plugin_capability
         where capability_id = any($1::text[])
           and plugin_id <> $2`,
        [capabilities.map((item) => item.id), input.pluginId]
      );
      if (conflicts.rowCount) {
        const conflict = conflicts.rows[0]!;
        throw new AppError(
          "PLUGIN_CAPABILITY_CONFLICT",
          `能力 ${conflict.capability_id} 已被插件 ${conflict.plugin_id} 占用。`
        );
      }
      const previous = await client.query<{
        capability_id: string;
        status: string;
      }>(
        `select capability_id, status
         from plugin_capability
         where plugin_id = $1`,
        [input.pluginId]
      );
      const previousStatus = new Map(
        previous.rows.map((row) => [row.capability_id, row.status])
      );
      const added: string[] = [];
      const updated: string[] = [];
      for (const capability of capabilities) {
        const existingStatus = previousStatus.get(capability.id);
        const result = await client.query(
          `insert into plugin_capability (
             capability_id, plugin_id, type, label, description, descriptor,
             status, plugin_version
           ) values ($1, $2, $3, $4, $5, $6::jsonb, 'active', $7)
           on conflict (capability_id) do update
           set type = excluded.type,
               label = excluded.label,
               description = excluded.description,
               descriptor = excluded.descriptor,
               status = 'active',
               plugin_version = excluded.plugin_version,
               updated_at = now()
           where plugin_capability.plugin_id = excluded.plugin_id`,
          [
            capability.id,
            input.pluginId,
            capability.type,
            capability.label,
            capability.description,
            JSON.stringify(capability),
            input.pluginVersion
          ]
        );
        if (!result.rowCount) {
          throw new AppError(
            "PLUGIN_CAPABILITY_CONFLICT",
            `能力 ${capability.id} 已被其他插件占用。`
          );
        }
        if (existingStatus === undefined) {
          added.push(capability.id);
        } else {
          updated.push(capability.id);
        }
      }
      const activeIds = capabilities.map((item) => item.id);
      const retiredResult = await client.query<{ capability_id: string }>(
        `update plugin_capability
         set status = 'retired', updated_at = now()
         where plugin_id = $1
           and status = 'active'
           and capability_id <> all($2::text[])
         returning capability_id`,
        [input.pluginId, activeIds]
      );
      const retired = retiredResult.rows.map((row) => row.capability_id);
      if (added.length || updated.length || retired.length) {
        await client.query(
          `insert into plugin_audit (plugin_id, action, actor, detail)
           values ($1, 'capability_register', 'plugin', $2::jsonb)`,
          [
            input.pluginId,
            JSON.stringify({
              pluginVersion: input.pluginVersion,
              added,
              updated,
              retired
            })
          ]
        );
      }
    });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new AppError(
        "PLUGIN_CAPABILITY_CONFLICT",
        "能力 ID 已被其他插件占用。"
      );
    }
    throw error;
  }
  return capabilities;
}

export async function listPluginCapabilities(input: {
  pluginId?: string;
  type?: PluginCapabilityType;
  status?: "active" | "retired";
} = {}): Promise<PluginCapabilityView[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (input.pluginId) {
    values.push(input.pluginId);
    conditions.push(`plugin_id = $${values.length}`);
  }
  if (input.type) {
    values.push(input.type);
    conditions.push(`type = $${values.length}`);
  }
  if (input.status) {
    values.push(input.status);
    conditions.push(`status = $${values.length}`);
  }
  const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
  const rows = await query<PluginCapabilityRow>(
    `select capability_id, plugin_id, type, label, description, descriptor,
            status, plugin_version, created_at, updated_at
     from plugin_capability
     ${where}
     order by plugin_id, type, capability_id`,
    values
  );
  return rows.rows.map((row) => ({
    id: row.capability_id,
    pluginId: row.plugin_id,
    type: row.type,
    label: row.label,
    description: row.description,
    status: row.status,
    pluginVersion: row.plugin_version,
    descriptor: row.descriptor
  }));
}

export async function listActiveCapabilityDescriptors(
  type: PluginCapabilityType
): Promise<PluginCapabilityDescriptor[]> {
  const rows = await listPluginCapabilities({ type, status: "active" });
  return rows.map((row) => row.descriptor);
}

function assertCapabilityPermissions(
  manifest: PluginManifest,
  capabilities: PluginCapabilityDescriptor[]
): void {
  for (const capability of capabilities) {
    const permission = PERMISSION_BY_TYPE[capability.type];
    if (manifest.permissions[permission] !== true) {
      throw new AppError(
        "PLUGIN_UNAUTHORIZED",
        `${manifest.name} 未声明 ${capability.type} 能力权限。`
      );
    }
  }
}

function assertCapabilityOwnership(
  pluginId: string,
  capabilityId: string
): void {
  const reservedOwner = RESERVED_OWNERS.get(capabilityId);
  if (reservedOwner && reservedOwner !== pluginId) {
    throw new AppError(
      "PLUGIN_CAPABILITY_CONFLICT",
      `能力 ${capabilityId} 是内置保留 ID。`
    );
  }
  if (!isBuiltInPluginId(pluginId)) {
    if (!capabilityId.startsWith(`${pluginId}.`)) {
      throw new AppError(
        "PLUGIN_CAPABILITY_CONFLICT",
        `第三方插件的能力 ID 必须以 ${pluginId}. 开头。`
      );
    }
    if (
      (RESERVED_BUILTIN_CAPABILITY_IDS as readonly string[]).includes(
        capabilityId
      )
    ) {
      throw new AppError(
        "PLUGIN_CAPABILITY_CONFLICT",
        `能力 ${capabilityId} 是内置保留 ID。`
      );
    }
  }
}
