import "server-only";
import type { PoolClient } from "pg";
import {
  AppError,
  DEFAULT_PLUGIN_DATA_RETENTION_DAYS,
  PLUGIN_INSTALL_STATUSES,
  assertPluginId,
  isBuiltInPluginId,
  type PluginRunStatus,
  type PluginStorageUsage
} from "@drivevision/core";
import { query, queryOne, withTransaction } from "./db.server";
import {
  clearPluginKv,
  clearPluginSecrets,
  getPluginKvUsage,
} from "./plugin-data.server";
import { recordPluginAudit } from "./plugin-audit.server";
import {
  readInstalledPluginPackage,
  removeInstalledPluginPackage
} from "./plugin-packages.server";
import { disposeInstalledPluginWorker } from "./plugin-worker.server";
import { readBuiltinPluginPackage } from "./plugin-builtin.server";

export interface PluginInstallationRow {
  plugin_id: string;
  enabled: boolean;
  config: unknown;
  status: (typeof PLUGIN_INSTALL_STATUSES)[number];
  installed_at: Date;
  uninstalled_at: Date | null;
  version: string;
  manifest: unknown;
  source: string;
  package_hash: string | null;
  package_path: string | null;
  last_run_at: Date | null;
  last_run_status: PluginRunStatus | null;
  last_run_message: string | null;
  last_run_summary: unknown;
  running_since: Date | null;
}

export interface PluginRuntimeStatus {
  pluginId: string;
  installed: boolean;
  enabled: boolean;
  status: (typeof PLUGIN_INSTALL_STATUSES)[number];
  config: unknown;
  version: string;
  installedAt: string | null;
  uninstalledAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: PluginRunStatus | null;
  lastRunMessage: string | null;
  lastRunSummary: unknown;
  running: boolean;
  storage: PluginStorageUsage;
}

export async function getPluginInstallation(
  pluginId: string
): Promise<PluginInstallationRow | null> {
  assertPluginId(pluginId);
  return queryOne<PluginInstallationRow>(
    `select plugin_id, enabled, config, status, installed_at, uninstalled_at,
            version, manifest, source, last_run_at, last_run_status,
            last_run_message, last_run_summary, running_since,
            package_hash, package_path
     from plugin_installation
     where plugin_id = $1`,
    [pluginId]
  );
}

export async function uninstallPlugin(
  pluginId: string,
  options: { retainData?: boolean } = {}
): Promise<void> {
  assertPluginId(pluginId);
  if (isBuiltInPluginId(pluginId)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "内置插件随应用提供，只能启用或禁用，不能卸载。"
    );
  }
  const retainData = options.retainData === true;
  let packagePath: string | null = null;
  await withTransaction(async (client) => {
    const row = await client.query<PluginInstallationRow>(
      `select plugin_id, running_since, status, package_path
       from plugin_installation
       where plugin_id = $1
       for update`,
      [pluginId]
    );
    const installation = row.rows[0];
    if (!installation) {
      throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
    }
    if (isPluginRunLockActive(installation.running_since)) {
      throw new AppError("PLUGIN_RUNNING", "插件任务正在运行，暂时不能卸载。");
    }
    packagePath = installation.package_path;
    await disposeInstalledPluginWorker(pluginId);
    if (packagePath) {
      await removeInstalledPluginPackage(packagePath);
    }
    if (retainData) {
      await client.query(
        `update plugin_installation
         set status = 'uninstalled',
             enabled = false,
             uninstalled_at = now(),
             running_since = null,
             package_hash = null,
             package_path = null
         where plugin_id = $1`,
        [pluginId]
      );
    } else {
      await client.query("delete from plugin_kv where plugin_id = $1", [pluginId]);
      await client.query("delete from plugin_secret where plugin_id = $1", [
        pluginId
      ]);
      await client.query("delete from plugin_installation where plugin_id = $1", [
        pluginId
      ]);
    }
    await insertAudit(client, {
      pluginId,
      action: retainData ? "uninstall_retain_data" : "uninstall_purge_data"
    });
  });
}

export async function setInstalledPluginEnabled(
  pluginId: string,
  enabled: boolean
): Promise<void> {
  assertPluginId(pluginId);
  const manifest = await getManagedPluginManifest(pluginId);
  if (manifest.activation !== "toggle") {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "该插件始终启用，不支持启停。"
    );
  }
  const updated = await query(
    `update plugin_installation
     set enabled = $2, updated_at = now()
     where plugin_id = $1 and status = 'installed'`,
    [pluginId, enabled]
  );
  if (!updated.rowCount) {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  await recordPluginAudit({
    pluginId,
    action: enabled ? "enable" : "disable"
  });
}

async function getManagedPluginManifest(pluginId: string) {
  if (isBuiltInPluginId(pluginId)) {
    return (await readBuiltinPluginPackage(pluginId)).manifest;
  }
  if (!(await getPluginInstallation(pluginId))) {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  return (await readInstalledPluginPackage(pluginId)).manifest;
}

export async function saveInstalledPluginConfig(
  pluginId: string,
  config: unknown
): Promise<void> {
  assertPluginId(pluginId);
  const updated = await query(
    `update plugin_installation
     set config = $2::jsonb
     where plugin_id = $1 and status = 'installed'`,
    [pluginId, JSON.stringify(config)]
  );
  if (!updated.rowCount) {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  await recordPluginAudit({
    pluginId,
    action: "configure"
  });
}

export async function clearPluginData(
  pluginId: string,
  collection?: string
): Promise<number> {
  assertPluginId(pluginId);
  const deleted = await clearPluginKv(pluginId, collection);
  if (collection === undefined) {
    await clearPluginSecrets(pluginId);
  }
  await recordPluginAudit({
    pluginId,
    action: "clear_data",
    detail: { collection: collection ?? null, deleted }
  });
  return deleted;
}

export async function purgePluginData(pluginId: string): Promise<void> {
  assertPluginId(pluginId);
  await withTransaction(async (client) => {
    const current = await client.query<{ status: string }>(
      `select status from plugin_installation where plugin_id = $1 for update`,
      [pluginId]
    );
    await client.query("delete from plugin_kv where plugin_id = $1", [pluginId]);
    await client.query("delete from plugin_secret where plugin_id = $1", [
      pluginId
    ]);
    if (current.rows[0]?.status === "uninstalled") {
      await client.query("delete from plugin_installation where plugin_id = $1", [
        pluginId
      ]);
    } else {
      await client.query(
        `update plugin_installation
         set enabled = false, running_since = null, data_purged_at = now()
         where plugin_id = $1`,
        [pluginId]
      );
    }
    await insertAudit(client, { pluginId, action: "purge_data" });
  });
}

export async function purgeExpiredPluginData(): Promise<number> {
  const expired = await query<{ plugin_id: string }>(
    `select plugin_id
     from plugin_installation
     where status = 'uninstalled'
       and uninstalled_at < now() - ($1 || ' days')::interval`,
    [String(DEFAULT_PLUGIN_DATA_RETENTION_DAYS)]
  );
  let purged = 0;
  for (const row of expired.rows) {
    await withTransaction(async (client) => {
      await client.query("delete from plugin_kv where plugin_id = $1", [
        row.plugin_id
      ]);
      await client.query("delete from plugin_secret where plugin_id = $1", [
        row.plugin_id
      ]);
      await client.query("delete from plugin_installation where plugin_id = $1", [
        row.plugin_id
      ]);
      await insertAudit(client, {
        pluginId: row.plugin_id,
        action: "purge_expired_data"
      });
    });
    purged += 1;
  }
  return purged;
}

export async function getPluginRuntimeStatus(
  pluginId: string
): Promise<PluginRuntimeStatus | null> {
  const installation = await getPluginInstallation(pluginId);
  if (!installation) {
    return null;
  }
  return {
    pluginId: installation.plugin_id,
    installed: installation.status === "installed",
    enabled: installation.enabled,
    status: installation.status,
    config: installation.config,
    version: installation.version,
    installedAt: installation.installed_at.toISOString(),
    uninstalledAt: installation.uninstalled_at?.toISOString() ?? null,
    lastRunAt: installation.last_run_at?.toISOString() ?? null,
    lastRunStatus: installation.last_run_status,
    lastRunMessage: installation.last_run_message,
    lastRunSummary: installation.last_run_summary,
    running: isPluginRunLockActive(installation.running_since),
    storage: await getPluginKvUsage(pluginId)
  };
}

export async function acquirePluginRun(pluginId: string): Promise<void> {
  const locked = await queryOne<{ plugin_id: string }>(
    `update plugin_installation
     set running_since = now()
     where plugin_id = $1
       and status = 'installed'
       and (
         running_since is null
         or running_since < now() - interval '30 minutes'
       )
     returning plugin_id`,
    [pluginId]
  );
  if (!locked) {
    throw new AppError("PLUGIN_RUNNING", "插件任务正在运行，请稍后重试。");
  }
}

export async function finishPluginRun(input: {
  pluginId: string;
  status: PluginRunStatus;
  message: string;
  summary: unknown;
}): Promise<void> {
  await query(
    `update plugin_installation
     set last_run_at = now(),
         last_run_status = $2,
         last_run_message = $3,
         last_run_summary = $4::jsonb
     where plugin_id = $1`,
    [
      input.pluginId,
      input.status,
      input.message,
      JSON.stringify(input.summary)
    ]
  );
}

export async function failPluginRun(input: {
  pluginId: string;
  message: string;
  summary: unknown;
}): Promise<void> {
  await query(
    `update plugin_installation
     set last_run_at = now(),
         last_run_status = 'failed',
         last_run_message = $2,
         last_run_summary = $3::jsonb
     where plugin_id = $1`,
    [input.pluginId, input.message, JSON.stringify(input.summary)]
  );
}

export async function releasePluginRun(pluginId: string): Promise<void> {
  await query(
    `update plugin_installation
     set running_since = null
     where plugin_id = $1 and running_since is not null`,
    [pluginId]
  );
}

export function isPluginRunLockActive(runningSince: Date | null): boolean {
  return Boolean(
    runningSince && Date.now() - runningSince.getTime() < 30 * 60 * 1_000
  );
}

async function insertAudit(
  client: PoolClient,
  input: {
    pluginId: string;
    action: string;
    actor?: string;
    detail?: Record<string, unknown>;
  }
): Promise<void> {
  await client.query(
    `insert into plugin_audit (plugin_id, action, actor, detail)
     values ($1, $2, $3, $4::jsonb)`,
    [
      input.pluginId,
      input.action,
      input.actor ?? "admin",
      JSON.stringify(input.detail ?? {})
    ]
  );
}
