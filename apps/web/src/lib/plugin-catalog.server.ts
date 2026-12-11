import "server-only";
import {
  comparePluginVersions,
  isBuiltInPluginId,
  repositoryBlobUrl,
  type PluginCapabilityDescriptor,
  type PluginRepositoryEntry
} from "@drivevision/core";
import { query } from "./db.server";
import {
  hasBuiltinPluginReadme,
  listBuiltinPluginPackages,
  syncBuiltinPluginInstallations,
  type BuiltinPluginPackage
} from "./plugin-builtin.server";
import { listPluginCapabilities } from "./plugin-capabilities.server";
import { isPluginDeveloperModeEnabled } from "./plugin-developer-mode.server";
import {
  listUploadedPlugins,
  type UploadedPluginSummary
} from "./plugin-packages.server";
import {
  listPluginRepositories,
  repositoryPluginLabels,
  type PluginRepositoryRecord
} from "./plugin-repositories.server";
import type {
  PluginCardActions,
  PluginCardView,
  PluginCatalogData,
  PluginDiscoverInstallState,
  PluginDiscoverView,
  PluginRepositoryView
} from "./plugins";

interface InstallationRow {
  plugin_id: string;
  enabled: boolean;
  version: string;
  source: string;
  source_metadata: unknown;
}

export async function ensureBuiltInPluginRows(): Promise<void> {
  await syncBuiltinPluginInstallations();
}

export async function getPluginCatalogData(): Promise<PluginCatalogData> {
  await ensureBuiltInPluginRows();
  const [
    installationResult,
    uploadedPlugins,
    repositories,
    developerMode,
    builtinPackages,
    capabilityRows
  ] = await Promise.all([
    query<InstallationRow>(
      `select plugin_id, enabled, version, source, source_metadata
       from plugin_installation
       where status = 'installed'`
    ),
    listUploadedPlugins(),
    listPluginRepositories({ refreshStale: true }),
    isPluginDeveloperModeEnabled(),
    listBuiltinPluginPackages(),
    listPluginCapabilities({ status: "active" })
  ]);
  const installations = new Map(
    installationResult.rows.map((row) => [row.plugin_id, row])
  );
  const capabilitiesByPlugin = new Map<string, PluginCapabilityDescriptor[]>();
  for (const row of capabilityRows) {
    const list = capabilitiesByPlugin.get(row.pluginId) ?? [];
    list.push(row.descriptor);
    capabilitiesByPlugin.set(row.pluginId, list);
  }
  return {
    builtIn: await Promise.all(
      builtinPackages.map((item) =>
        builtInCard(
          item,
          installations.get(item.pluginId),
          capabilitiesByPlugin.get(item.pluginId) ?? []
        )
      )
    ),
    installed: uploadedPlugins.map((plugin) =>
      installedCard(plugin, capabilitiesByPlugin.get(plugin.id) ?? [])
    ),
    discover: buildDiscoverCards(repositories, installations),
    repositories: repositories.map(toRepositoryView),
    developerMode
  };
}

export async function listBuiltInPluginIds(): Promise<string[]> {
  return (await listBuiltinPluginPackages()).map((item) => item.pluginId);
}

async function builtInCard(
  item: BuiltinPluginPackage,
  installation: InstallationRow | undefined,
  capabilities: PluginCapabilityDescriptor[]
): Promise<PluginCardView> {
  const manifest = item.manifest;
  const enabled =
    manifest.activation === "toggle"
      ? (installation?.enabled ?? manifest.defaultEnabled)
      : true;
  const hasReadme = await hasBuiltinPluginReadme(item.pluginId);
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    author: manifest.author ?? "DriveVision",
    iconUrl: manifest.icon
      ? `/api/plugins/${encodeURIComponent(manifest.id)}/icon`
      : null,
    origin: "builtin",
    originLabel: "内置",
    labels: capabilityLabels(capabilities),
    categories: capabilities.map((capability) => capability.type),
    enabled,
    statusLabel: enabled ? "已启用" : "未启用",
    actions: cardActions({
      data:
        manifest.dataView === true &&
        enabled &&
        capabilities.length > 0,
      settings: (manifest.configFields?.length ?? 0) > 0,
      about: true,
      toggle: manifest.activation === "toggle"
    }),
    sourceLabel: "随应用打包",
    sourceUrl: null,
    readme: hasReadme
      ? {
          kind: "package",
          url: `/api/plugins/${encodeURIComponent(manifest.id)}/readme`,
          label: "查看使用说明"
        }
      : { kind: "none", url: null, label: "未提供使用说明" },
    runtime: manifest.runtime,
    installedAt: null
  };
}

function installedCard(
  plugin: UploadedPluginSummary,
  capabilities: PluginCapabilityDescriptor[]
): PluginCardView {
  const sourceUrl =
    stringValue(plugin.sourceMetadata.repositoryUrl) ?? plugin.repository;
  const repositoryReadme = stringValue(plugin.sourceMetadata.readmeUrl);
  const readme = repositoryReadme
    ? { kind: "url" as const, url: repositoryReadme, label: "打开仓库 README" }
    : plugin.readmeUrl
      ? { kind: "url" as const, url: plugin.readmeUrl, label: "打开使用说明" }
      : plugin.readmeFile
        ? {
            kind: "package" as const,
            url: `/api/plugins/${encodeURIComponent(plugin.id)}/readme`,
            label: "查看使用说明"
          }
        : { kind: "none" as const, url: null, label: "未提供使用说明" };
  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description,
    version: plugin.version,
    author: plugin.author || "未提供",
    iconUrl: plugin.icon ? `/api/plugins/${encodeURIComponent(plugin.id)}/icon` : null,
    origin: plugin.source === "repository" ? "repository" : "upload",
    originLabel: "第三方",
    labels: capabilityLabels(capabilities),
    categories: capabilities.map((capability) => capability.type),
    enabled: plugin.enabled,
    statusLabel: plugin.enabled ? "已启用" : "未启用",
    actions: {
      data: plugin.dataView && plugin.enabled,
      settings: plugin.configFields.length > 0,
      about: true,
      toggle: true,
      uninstall: true
    },
    sourceLabel: sourceUrl ?? "上传安装",
    sourceUrl,
    readme,
    runtime: plugin.runtime,
    installedAt: plugin.installedAt
  };
}

function buildDiscoverCards(
  repositories: PluginRepositoryRecord[],
  installations: Map<string, InstallationRow>
): PluginDiscoverView[] {
  const idCounts = new Map<string, number>();
  for (const repository of repositories) {
    for (const pluginId of Object.keys(repository.index?.plugins ?? {})) {
      idCounts.set(pluginId, (idCounts.get(pluginId) ?? 0) + 1);
    }
  }
  const cards: PluginDiscoverView[] = [];
  for (const repository of repositories) {
    if (!repository.index) {
      continue;
    }
    for (const [pluginId, entry] of Object.entries(repository.index.plugins)) {
      const state = discoverState({
        pluginId,
        entry,
        repository,
        installation: installations.get(pluginId),
        conflictCount: idCounts.get(pluginId) ?? 0
      });
      cards.push({
        id: pluginId,
        name: entry.name,
        description: entry.description,
        version: entry.version,
        author: entry.author,
        iconUrl: `/api/plugins/repositories/${repository.id}/icon?path=${encodeURIComponent(entry.icon)}`,
        labels: repositoryPluginLabels(entry),
        repositoryId: repository.id,
        repositoryUrl: repository.url,
        repositoryLabel: `${repository.owner}/${repository.repo}`,
        readmeUrl: repositoryBlobUrl(repository, entry.readme ?? "README.md"),
        installState: state,
        installLabel: discoverStateLabel(state, installationLabel(
          installations.get(pluginId)
        )),
        installable: state === "available" || state === "update"
      });
    }
  }
  return cards;
}

function discoverState(input: {
  pluginId: string;
  entry: PluginRepositoryEntry;
  repository: PluginRepositoryRecord;
  installation: InstallationRow | undefined;
  conflictCount: number;
}): PluginDiscoverInstallState {
  if (!input.entry.release) {
    return "unavailable";
  }
  if (input.conflictCount > 1) {
    return "conflict";
  }
  if (isBuiltInPluginId(input.pluginId)) {
    return "builtin";
  }
  const installation = input.installation;
  if (!installation) {
    return "available";
  }
  if (installation.source === "builtin") {
    return "builtin";
  }
  const repositoryUrl =
    installation.source_metadata &&
    typeof installation.source_metadata === "object" &&
    !Array.isArray(installation.source_metadata)
      ? (installation.source_metadata as Record<string, unknown>)
          .repositoryUrl
      : null;
  if (
    installation.source !== "repository" ||
    repositoryUrl !== input.repository.url
  ) {
    return "other-source";
  }
  return comparePluginVersions(input.entry.version, installation.version) > 0
    ? "update"
    : "installed";
}

function discoverStateLabel(
  state: PluginDiscoverInstallState,
  installedLabel: string
): string {
  switch (state) {
    case "available":
      return "安装";
    case "update":
      return "更新";
    case "installed":
      return "已安装";
    case "other-source":
      return `已安装（${installedLabel}）`;
    case "builtin":
      return "内置插件";
    case "conflict":
      return "来源冲突";
    case "unavailable":
      return "暂不可安装";
  }
}

function installationLabel(
  installation: InstallationRow | undefined
): string {
  if (!installation) {
    return "其他来源";
  }
  return installation.source === "upload" ? "上传安装" : "其他仓库";
}

function toRepositoryView(repository: PluginRepositoryRecord): PluginRepositoryView {
  return {
    id: repository.id,
    owner: repository.owner,
    repo: repository.repo,
    url: repository.url,
    label: `${repository.owner}/${repository.repo}`,
    pluginCount: Object.keys(repository.index?.plugins ?? {}).length,
    fetchedAt: repository.fetchedAt,
    error: repository.error
  };
}

function cardActions(actions: Partial<PluginCardActions>): PluginCardActions {
  return {
    data: false,
    settings: false,
    about: false,
    toggle: false,
    uninstall: false,
    ...actions
  };
}

function capabilityLabels(
  capabilities: PluginCapabilityDescriptor[]
): string[] {
  return [
    ...new Set(
      capabilities.map((capability) => {
        switch (capability.type) {
          case "cloud-client":
            return "网盘客户端";
          case "metadata-provider":
            return "元数据";
          case "notification-channel":
            return "通知";
          case "task":
            return "自动化任务";
          case "service":
            return "服务";
        }
      })
    )
  ].slice(0, 3);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
