import "server-only";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import {
  AppError,
  DEFAULT_DOUBAN_WISH_CONFIG,
  decryptSecret as decryptStoredSecret,
  parsePluginPackageManifest,
  type PluginManifest
} from "@drivevision/core";
import { query, queryOne } from "./db.server";
import { getEncryptionKey } from "./env.server";
import { recordPluginAudit } from "./plugin-audit.server";
import { setPluginSecret } from "./plugin-data.server";
import { createPluginHostCallHandler } from "./plugin-host-proxy.server";
import { PluginWorkerClient } from "./plugin-worker.server";

export interface BuiltinPluginPackage {
  pluginId: string;
  directory: string;
  manifest: PluginManifest;
}

interface BuiltinInstallationRow {
  plugin_id: string;
  version: string;
  source: string;
}

interface BuiltinInstallationStateRow {
  version: string;
  config: unknown;
  source_metadata: unknown;
}

let syncPromise: Promise<void> | null = null;

export function builtinPluginsRoot(): string {
  return path.resolve(
    process.env.BUILTIN_PLUGINS_DIR ||
      path.join(process.cwd(), "plugins", "builtin")
  );
}

export async function listBuiltinPluginPackages(): Promise<
  BuiltinPluginPackage[]
> {
  const root = builtinPluginsRoot();
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "内置插件目录无法读取。", {
      cause: error
    });
  }
  const packages: BuiltinPluginPackage[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const directory = path.join(root, entry.name);
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(
        await readFile(path.join(directory, "manifest.json"), "utf8")
      );
    } catch (error) {
      throw new AppError(
        "PLUGIN_PACKAGE_INVALID",
        `内置插件 ${entry.name} 的 manifest.json 无法读取。`,
        { cause: error }
      );
    }
    const manifest = parsePluginPackageManifest(rawManifest);
    if (manifest.id !== entry.name) {
      throw new AppError(
        "PLUGIN_PACKAGE_INVALID",
        `内置插件目录 ${entry.name} 与 manifest.id ${manifest.id} 不一致。`
      );
    }
    packages.push({
      pluginId: manifest.id,
      directory,
      manifest
    });
  }
  return packages.sort((left, right) =>
    left.pluginId.localeCompare(right.pluginId)
  );
}

export async function readBuiltinPluginPackage(
  pluginId: string
): Promise<BuiltinPluginPackage> {
  const packages = await listBuiltinPluginPackages();
  const found = packages.find((item) => item.pluginId === pluginId);
  if (!found) {
    throw new AppError("PLUGIN_NOT_FOUND", "内置插件包不存在。");
  }
  const entryPath = path.resolve(
    found.directory,
    ...found.manifest.entry.split("/")
  );
  if (
    entryPath !== found.directory &&
    !entryPath.startsWith(`${found.directory}${path.sep}`)
  ) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "内置插件入口路径不合法。");
  }
  if (!existsSync(entryPath)) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      `内置插件 ${pluginId} 尚未构建，缺少 ${found.manifest.entry}。`
    );
  }
  return found;
}

export async function readBuiltinPluginIcon(pluginId: string): Promise<{
  body: Buffer;
  contentType: string;
}> {
  const found = await readBuiltinPluginPackage(pluginId);
  if (!found.manifest.icon) {
    throw new AppError("PLUGIN_NOT_FOUND", "插件没有声明图标。");
  }
  const iconPath = path.resolve(
    found.directory,
    ...found.manifest.icon.split("/")
  );
  assertWithinPackage(found.directory, iconPath);
  const body = await readFile(/* turbopackIgnore: true */ iconPath);
  if (body.byteLength > 512 * 1024) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件图标不能超过 512 KB。");
  }
  return {
    body,
    contentType: imageContentType(found.manifest.icon)
  };
}

export async function readBuiltinPluginReadme(
  pluginId: string
): Promise<{ fileName: string; content: string }> {
  const found = await readBuiltinPluginPackage(pluginId);
  const fileName = await findReadme(found.directory);
  if (!fileName) {
    throw new AppError("PLUGIN_NOT_FOUND", "插件包未提供使用说明。");
  }
  const filePath = path.resolve(found.directory, fileName);
  assertWithinPackage(found.directory, filePath);
  const body = await readFile(/* turbopackIgnore: true */ filePath);
  if (body.byteLength > 1024 * 1024) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件使用说明不能超过 1 MB。");
  }
  return { fileName, content: body.toString("utf8") };
}

export async function hasBuiltinPluginReadme(pluginId: string): Promise<boolean> {
  const found = await readBuiltinPluginPackage(pluginId);
  return (await findReadme(found.directory)) !== null;
}

export function syncBuiltinPluginInstallations(): Promise<void> {
  if (!syncPromise) {
    syncPromise = syncBuiltinPluginInstallationsOnce().finally(() => {
      syncPromise = null;
    });
  }
  return syncPromise;
}

async function syncBuiltinPluginInstallationsOnce(): Promise<void> {
  const packages = await listBuiltinPluginPackages();
  if (packages.length === 0) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "内置插件目录为空。");
  }
  await query(
    `delete from plugin_installation
     where source = 'builtin'
       and not (plugin_id = any($1::text[]))`,
    [packages.map((item) => item.pluginId)]
  );
  const existing = await query<BuiltinInstallationRow>(
    `select plugin_id, version, source
     from plugin_installation
     where source = 'builtin'`
  );
  const versions = new Map(
    existing.rows.map((row) => [row.plugin_id, row.version])
  );
  for (const item of packages) {
    const manifest = item.manifest;
    await query(
      `insert into plugin_installation (
         plugin_id, enabled, config, status, version, manifest, source,
         source_metadata
       ) values (
         $1, $2, $3::jsonb, 'installed', $4, $5::jsonb, 'builtin', '{}'::jsonb
       )
       on conflict (plugin_id) do update
       set status = 'installed',
           uninstalled_at = null,
           version = excluded.version,
           manifest = excluded.manifest,
           source = 'builtin',
           enabled = case
             when $6 <> 'toggle' then true
             when plugin_installation.status = 'uninstalled' then excluded.enabled
             else plugin_installation.enabled
           end,
           updated_at = now()
       where plugin_installation.source = 'builtin'`,
      [
        manifest.id,
        manifest.activation === "toggle" ? manifest.defaultEnabled : true,
        JSON.stringify(defaultConfigFor(manifest.id)),
        manifest.version,
        JSON.stringify(manifest),
        manifest.activation
      ]
    );
    const previousVersion = versions.get(manifest.id);
    if (previousVersion && previousVersion !== manifest.version) {
      await recordPluginAudit({
        pluginId: manifest.id,
        action: "builtin_version_change",
        detail: {
          from: previousVersion,
          to: manifest.version
        }
      });
    }
    await migrateLegacyPluginSettings(manifest);
    await registerBuiltinCapabilities(item);
  }
}

async function migrateLegacyPluginSettings(
  manifest: PluginManifest
): Promise<void> {
  const installation = await queryOne<{ config: unknown }>(
    `select config from plugin_installation where plugin_id = $1`,
    [manifest.id]
  );
  if (!installation) {
    return;
  }
  const config = recordValue(installation.config);
  if (manifest.id === "douban-wish" && config.scheduleEnabled === undefined) {
    await query(
      `update plugin_installation
       set config = jsonb_set(config, '{scheduleEnabled}', 'true'::jsonb, true)
       where plugin_id = $1`,
      [manifest.id]
    );
    return;
  }
  if (manifest.id === "wecom_robot") {
    if (config.notificationRetentionDays === undefined) {
      const legacy = await queryOne<{ value_json: unknown }>(
        `select value_json from app_setting
         where key = 'wecomNotificationRetentionDays'`
      );
      const days =
        typeof legacy?.value_json === "number" &&
        Number.isFinite(legacy.value_json)
          ? Math.max(1, Math.min(365, Math.trunc(legacy.value_json)))
          : 30;
      await query(
        `update plugin_installation
         set config = jsonb_set(
               config,
               '{notificationRetentionDays}',
               to_jsonb($2::int),
               true
             )
         where plugin_id = $1`,
        [manifest.id, days]
      );
    }
    await query(
      "delete from app_setting where key = 'wecomNotificationRetentionDays'"
    );
    return;
  }
  if (manifest.id === "tmdb") {
    const legacyConfigRow = await queryOne<{ value_json: unknown }>(
      `select value_json from app_setting
       where key = 'metadataProviderConfigs'`
    );
    const legacyConfig = recordValue(
      recordValue(legacyConfigRow?.value_json)[manifest.id]
    );
    if (Object.keys(legacyConfig).length > 0) {
      await query(
        `update plugin_installation
         set config = $2::jsonb || config
         where plugin_id = $1`,
        [manifest.id, JSON.stringify(legacyConfig)]
      );
    }
    const legacySecretRow = await queryOne<{ value_json: unknown }>(
      `select value_json from app_setting
       where key = 'metadataProviderSecretsEncrypted'`
    );
    const legacySecret =
      await readLegacyMetadataSecret(legacySecretRow?.value_json, manifest.id);
    if (legacySecret) {
      await setPluginSecret(manifest.id, "apiKey", legacySecret);
    }
    await query(
      `delete from app_setting
       where key in (
         'metadataProviderConfigs',
         'metadataProviderSecretsEncrypted'
       )`
    );
  }
}

async function readLegacyMetadataSecret(
  encrypted: unknown,
  providerId: string
): Promise<string | null> {
  if (typeof encrypted !== "string" || !encrypted.trim()) {
    return null;
  }
  try {
    const raw = decryptStoredSecret(encrypted, getEncryptionKey());
    const values = recordValue(JSON.parse(raw));
    const secrets = recordValue(values[providerId]);
    return typeof secrets.apiKey === "string" && secrets.apiKey
      ? secrets.apiKey
      : null;
  } catch {
    return null;
  }
}

async function registerBuiltinCapabilities(
  item: BuiltinPluginPackage
): Promise<void> {
  const installation = await queryOne<BuiltinInstallationStateRow>(
    `select version, config, source_metadata
     from plugin_installation
     where plugin_id = $1 and status = 'installed'`,
    [item.pluginId]
  );
  if (!installation) {
    return;
  }
  const registeredVersion =
    installation.source_metadata &&
    typeof installation.source_metadata === "object" &&
    !Array.isArray(installation.source_metadata)
      ? (installation.source_metadata as Record<string, unknown>)
          .capabilitiesRegisteredVersion
      : null;
  if (registeredVersion === item.manifest.version) {
    return;
  }
  const client = new PluginWorkerClient({
    pluginId: item.pluginId,
    pluginVersion: item.manifest.version,
    packageDirectory: item.directory,
    entry: item.manifest.entry,
    manifest: item.manifest,
    config: installation.config,
    hostHandler: createPluginHostCallHandler({
      pluginId: item.pluginId,
      pluginVersion: item.manifest.version,
      manifest: item.manifest
    })
  });
  try {
    await client.start();
  } finally {
    await client.stop();
  }
  await query(
    `update plugin_installation
     set source_metadata = jsonb_set(
           coalesce(source_metadata, '{}'::jsonb),
           '{capabilitiesRegisteredVersion}',
           to_jsonb($2::text),
           true
         ),
         updated_at = now()
     where plugin_id = $1`,
    [item.pluginId, item.manifest.version]
  );
  await recordPluginAudit({
    pluginId: item.pluginId,
    action: "builtin_capability_handshake",
    detail: {
      version: item.manifest.version
    }
  });
}

function defaultConfigFor(pluginId: string): Record<string, unknown> {
  if (pluginId === "douban-wish") {
    return { ...DEFAULT_DOUBAN_WISH_CONFIG };
  }
  if (pluginId === "tmdb") {
    return {
      apiServer: "https://api.themoviedb.org",
      imageBaseUrl: "https://image.tmdb.org",
      language: "zh-CN",
      cacheTtlHours: 24
    };
  }
  if (pluginId === "wecom_robot") {
    return { notificationRetentionDays: 30 };
  }
  return {};
}

async function findReadme(directory: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = entries
    .filter(
      (entry) =>
        entry.isFile() && /^readme(?:\.(?:md|markdown|txt))?$/i.test(entry.name)
    )
    .map((entry) => entry.name)
    .sort((left, right) => readmeRank(left) - readmeRank(right));
  return candidates[0] ?? null;
}

function readmeRank(value: string): number {
  const lower = value.toLowerCase();
  if (lower === "readme.md") {
    return 0;
  }
  if (lower === "readme.markdown") {
    return 1;
  }
  if (lower === "readme.txt") {
    return 2;
  }
  return 3;
}

function imageContentType(value: string): string {
  if (/\.svg$/i.test(value)) {
    return "image/svg+xml";
  }
  if (/\.png$/i.test(value)) {
    return "image/png";
  }
  if (/\.webp$/i.test(value)) {
    return "image/webp";
  }
  return "image/jpeg";
}

function assertWithinPackage(root: string, target: string): void {
  const normalizedRoot = path.resolve(root);
  const normalizedTarget = path.resolve(target);
  if (
    normalizedTarget !== normalizedRoot &&
    !normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
  ) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包路径越界。");
  }
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
