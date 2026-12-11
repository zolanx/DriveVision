import "server-only";
import {
  AppError,
  isBuiltInPluginId,
  type PluginPackageManifest
} from "@drivevision/core";
import { queryOne } from "./db.server";
import { readBuiltinPluginPackage } from "./plugin-builtin.server";
import { readInstalledPluginPackage } from "./plugin-packages.server";
import { callPluginWorkerPackage } from "./plugin-worker.server";

export interface RuntimePluginPackage {
  pluginId: string;
  version: string;
  packageDirectory: string;
  entry: string;
  manifest: PluginPackageManifest;
  packageHash: string | undefined;
  config: unknown;
  enabled: boolean;
}

interface RuntimeInstallationRow {
  enabled: boolean;
  status: string;
  config: unknown;
}

export async function loadRuntimePluginPackage(
  pluginId: string,
  options: { requireEnabled?: boolean } = {}
): Promise<RuntimePluginPackage> {
  const installation = await queryOne<RuntimeInstallationRow>(
    `select enabled, status, config
     from plugin_installation
     where plugin_id = $1`,
    [pluginId]
  );
  if (!installation || installation.status !== "installed") {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  if (options.requireEnabled && !installation.enabled) {
    throw new AppError("PLUGIN_DISABLED", "插件已禁用。");
  }
  if (isBuiltInPluginId(pluginId)) {
    const found = await readBuiltinPluginPackage(pluginId);
    return {
      pluginId: found.pluginId,
      version: found.manifest.version,
      packageDirectory: found.directory,
      entry: found.manifest.entry,
      manifest: found.manifest,
      packageHash: undefined,
      config: installation.config ?? {},
      enabled: installation.enabled
    };
  }
  const installed = await readInstalledPluginPackage(pluginId);
  return {
    pluginId: installed.pluginId,
    version: installed.version,
    packageDirectory: installed.packageDirectory,
    entry: installed.manifest.entry,
    manifest: installed.manifest,
    packageHash: installed.packageHash,
    config: installation.config ?? {},
    enabled: installation.enabled
  };
}

export async function callRuntimePlugin<T = unknown>(
  runtime: RuntimePluginPackage,
  method: string,
  params?: unknown,
  timeoutMs?: number
): Promise<T> {
  return callPluginWorkerPackage<T>({
    pluginId: runtime.pluginId,
    pluginVersion: runtime.version,
    packageDirectory: runtime.packageDirectory,
    entry: runtime.entry,
    manifest: runtime.manifest,
    packageHash: runtime.packageHash,
    config: runtime.config,
    method,
    params,
    timeoutMs
  });
}
