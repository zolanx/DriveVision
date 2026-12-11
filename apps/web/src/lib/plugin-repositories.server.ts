import "server-only";
import { createHash } from "node:crypto";
import {
  AppError,
  comparePluginVersions,
  isBuiltInPluginId,
  parseGitHubRepositoryUrl,
  parsePluginRepositoryIndex,
  pluginRepositoryLabels,
  repositoryBlobUrl,
  repositoryIndexUrl,
  repositoryRawUrl,
  type PluginRepositoryEntry,
  type PluginRepositoryIndex
} from "@drivevision/core";
import { query, queryOne } from "./db.server";
import { assertPluginDeveloperMode } from "./plugin-developer-mode.server";
import { installUploadedPlugin } from "./plugin-packages.server";

const INDEX_CACHE_MS = 10 * 60_000;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_ICON_BYTES = 512 * 1024;
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

interface PluginRepositoryRow {
  id: number;
  owner: string;
  repo: string;
  url: string;
  index_json: unknown;
  fetched_at: Date | null;
  fetch_error: string | null;
  created_at: Date;
  updated_at: Date;
}

interface InstalledPluginRow {
  plugin_id: string;
  version: string;
  source: string;
  source_metadata: unknown;
}

export interface PluginRepositoryRecord {
  id: number;
  owner: string;
  repo: string;
  url: string;
  index: PluginRepositoryIndex | null;
  fetchedAt: string | null;
  error: string | null;
}

export interface PluginRepositoryInstallResult {
  repositoryUrl: string;
  pluginId: string;
  version: string;
}

const iconCache = new Map<
  string,
  { fetchedAt: number; contentType: string; body: Buffer }
>();

export async function listPluginRepositories(options: {
  refreshStale?: boolean;
} = {}): Promise<PluginRepositoryRecord[]> {
  let rows = await loadRepositories();
  if (options.refreshStale) {
    const stale = rows.filter(
      (row) =>
        !row.fetched_at ||
        Date.now() - row.fetched_at.getTime() > INDEX_CACHE_MS
    );
    if (stale.length > 0) {
      await Promise.all(
        stale.map(async (row) => {
          try {
            await refreshRepositoryIndex(row);
          } catch {
            // Keep the last successful index; fetch_error is recorded by refresh.
          }
        })
      );
      rows = await loadRepositories();
    }
  }
  return rows.map(toRepositoryRecord);
}

export async function addPluginRepository(
  input: string
): Promise<PluginRepositoryRecord> {
  const reference = parseGitHubRepositoryUrl(input);
  const existing = await queryOne<{ id: number }>(
    `select id from plugin_repository where owner = $1 and repo = $2`,
    [reference.owner, reference.repo]
  );
  if (existing) {
    throw new AppError(
      "PLUGIN_REPOSITORY_CONFLICT",
      "这个 GitHub 仓库已经添加。"
    );
  }
  const index = await fetchRepositoryIndex(reference);
  const inserted = await queryOne<PluginRepositoryRow>(
    `insert into plugin_repository (
       owner, repo, url, index_json, fetched_at
     ) values ($1, $2, $3, $4::jsonb, now())
     returning id, owner, repo, url, index_json, fetched_at, fetch_error,
               created_at, updated_at`,
    [
      reference.owner,
      reference.repo,
      reference.url,
      JSON.stringify(index)
    ]
  );
  if (!inserted) {
    throw new AppError("INTERNAL_ERROR", "插件仓库保存失败。");
  }
  return toRepositoryRecord(inserted);
}

export async function refreshPluginRepository(
  repositoryId: number
): Promise<PluginRepositoryRecord> {
  const row = await requireRepository(repositoryId);
  const refreshed = await refreshRepositoryIndex(row);
  return toRepositoryRecord(refreshed);
}

export async function removePluginRepository(
  repositoryId: number
): Promise<void> {
  const result = await query("delete from plugin_repository where id = $1", [
    repositoryId
  ]);
  if (!result.rowCount) {
    throw new AppError("PLUGIN_REPOSITORY_INVALID", "插件仓库不存在。");
  }
}

export async function installPluginFromRepository(input: {
  repositoryId: number;
  pluginId: string;
}): Promise<PluginRepositoryInstallResult> {
  await assertPluginDeveloperMode();
  const repository = await requireRepository(input.repositoryId);
  const index = repositoryIndexOrThrow(repository);
  const entry = index.plugins[input.pluginId];
  if (!entry) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "仓库索引中不存在这个插件。"
    );
  }
  if (!entry.release) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "该插件当前没有发布可安装版本。"
    );
  }
  if (isBuiltInPluginId(input.pluginId)) {
    throw new AppError(
      "PLUGIN_REPOSITORY_CONFLICT",
      "内置插件不能通过 GitHub 仓库覆盖。"
    );
  }
  const repositories = await loadRepositories();
  const matchingRepositories = repositories.filter(
    (candidate) =>
      parseStoredIndex(candidate.index_json)?.plugins[input.pluginId] !==
      undefined
  );
  if (matchingRepositories.length > 1) {
    throw new AppError(
      "PLUGIN_REPOSITORY_CONFLICT",
      "多个插件仓库声明了同一个插件 ID，请先移除冲突仓库。"
    );
  }

  const installed = await queryOne<InstalledPluginRow>(
    `select plugin_id, version, source, source_metadata
     from plugin_installation
     where plugin_id = $1 and status = 'installed'`,
    [input.pluginId]
  );
  if (installed) {
    const sourceUrl = stringValue(
      recordValue(installed.source_metadata).repositoryUrl
    );
    if (
      installed.source !== "repository" ||
      sourceUrl !== repository.url
    ) {
      throw new AppError(
        "PLUGIN_REPOSITORY_CONFLICT",
        "该插件已从其他来源安装；请先卸载后再安装此仓库版本。"
      );
    }
    const comparison = comparePluginVersions(entry.version, installed.version);
    if (comparison <= 0) {
      throw new AppError(
        comparison === 0 ? "PLUGIN_VERSION_EXISTS" : "PLUGIN_REPOSITORY_INVALID",
        comparison === 0
          ? "已经安装相同版本。"
          : `仓库版本 ${entry.version} 低于已安装版本 ${installed.version}。`
      );
    }
  }

  const asset = await downloadRepositoryRelease({
    repository,
    pluginId: input.pluginId,
    entry
  });
  if (entry.sha256) {
    const actual = createHash("sha256").update(asset.body).digest("hex");
    if (actual !== entry.sha256) {
      throw new AppError(
        "PLUGIN_PACKAGE_INVALID",
        "Release 资产 SHA-256 与 plugins.json 不一致。"
      );
    }
  }
  const file = new File([new Uint8Array(asset.body)], asset.fileName, {
    type: "application/zip"
  });
  await installUploadedPlugin({
    file,
    source: "repository",
    sourceMetadata: {
      repositoryId: repository.id,
      repositoryUrl: repository.url,
      releaseTag: releaseTag(input.pluginId, entry.version, entry.releaseTag),
      asset: releaseAsset(input.pluginId, entry.version, entry.asset),
      installedAt: new Date().toISOString(),
      readmeUrl: repositoryBlobUrl(repository, entry.readme ?? "README.md")
    }
  });
  return {
    repositoryUrl: repository.url,
    pluginId: input.pluginId,
    version: entry.version
  };
}

export async function fetchRepositoryIcon(
  repositoryId: number,
  iconPath: string
): Promise<{ body: Buffer; contentType: string }> {
  const repository = await requireRepository(repositoryId);
  const index = repositoryIndexOrThrow(repository);
  const allowed = Object.values(index.plugins).some(
    (entry) => entry.icon === iconPath
  );
  if (!allowed) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "仓库索引未声明这个图标。"
    );
  }
  const cacheKey = `${repository.id}:${iconPath}`;
  const cached = iconCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < INDEX_CACHE_MS) {
    return { body: cached.body, contentType: cached.contentType };
  }
  const response = await fetchLimited(
    repositoryRawUrl(repository, iconPath),
    MAX_ICON_BYTES
  );
  if (response.status < 200 || response.status >= 300) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      `仓库图标读取失败（HTTP ${response.status}）。`
    );
  }
  if (!isImagePath(iconPath)) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "仓库图标必须是 SVG、PNG、WebP 或 JPEG 图片。"
    );
  }
  const record = {
    fetchedAt: Date.now(),
    contentType: imageContentType(iconPath),
    body: response.body
  };
  iconCache.set(cacheKey, record);
  return { body: record.body, contentType: record.contentType };
}

export function repositoryPluginLabels(entry: PluginRepositoryEntry): string[] {
  return pluginRepositoryLabels(entry).slice(0, 3);
}

function toRepositoryRecord(row: PluginRepositoryRow): PluginRepositoryRecord {
  return {
    id: row.id,
    owner: row.owner,
    repo: row.repo,
    url: row.url,
    index: parseStoredIndex(row.index_json),
    fetchedAt: row.fetched_at?.toISOString() ?? null,
    error: row.fetch_error
  };
}

async function loadRepositories(): Promise<PluginRepositoryRow[]> {
  const result = await query<PluginRepositoryRow>(
    `select id, owner, repo, url, index_json, fetched_at, fetch_error,
            created_at, updated_at
     from plugin_repository
     order by created_at, id`
  );
  return result.rows;
}

async function requireRepository(
  repositoryId: number
): Promise<PluginRepositoryRow> {
  const row = await queryOne<PluginRepositoryRow>(
    `select id, owner, repo, url, index_json, fetched_at, fetch_error,
            created_at, updated_at
     from plugin_repository
     where id = $1`,
    [repositoryId]
  );
  if (!row) {
    throw new AppError("PLUGIN_REPOSITORY_INVALID", "插件仓库不存在。");
  }
  return row;
}

async function refreshRepositoryIndex(
  row: PluginRepositoryRow
): Promise<PluginRepositoryRow> {
  try {
    const index = await fetchRepositoryIndex(row);
    const updated = await queryOne<PluginRepositoryRow>(
      `update plugin_repository
       set index_json = $2::jsonb,
           fetched_at = now(),
           fetch_error = null
       where id = $1
       returning id, owner, repo, url, index_json, fetched_at, fetch_error,
                 created_at, updated_at`,
      [row.id, JSON.stringify(index)]
    );
    if (!updated) {
      throw new AppError("INTERNAL_ERROR", "插件仓库索引保存失败。");
    }
    return updated;
  } catch (error) {
    const message = errorMessage(error).slice(0, 1_000);
    await query(
      `update plugin_repository
       set fetch_error = $2
       where id = $1`,
      [row.id, message]
    );
    throw error;
  }
}

async function fetchRepositoryIndex(input: {
  owner: string;
  repo: string;
}): Promise<PluginRepositoryIndex> {
  const response = await fetchLimited(
    repositoryIndexUrl(input),
    MAX_INDEX_BYTES
  );
  if (response.status < 200 || response.status >= 300) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      `plugins.json 读取失败（HTTP ${response.status}）。`
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(response.body.toString("utf8"));
  } catch {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "仓库根目录 plugins.json 不是有效 JSON。"
    );
  }
  return parsePluginRepositoryIndex(value);
}

async function downloadRepositoryRelease(input: {
  repository: PluginRepositoryRow;
  pluginId: string;
  entry: PluginRepositoryEntry;
}): Promise<{ body: Buffer; fileName: string }> {
  const tag = releaseTag(
    input.pluginId,
    input.entry.version,
    input.entry.releaseTag
  );
  const asset = releaseAsset(
    input.pluginId,
    input.entry.version,
    input.entry.asset
  );
  const url = `https://github.com/${encodeURIComponent(input.repository.owner)}/${encodeURIComponent(input.repository.repo)}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
  const response = await fetchLimited(url, MAX_PACKAGE_BYTES, true);
  if (response.status < 200 || response.status >= 300) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      `Release 资产读取失败（HTTP ${response.status}）。`
    );
  }
  return { body: response.body, fileName: asset };
}

function releaseTag(
  pluginId: string,
  version: string,
  explicit: string | undefined
): string {
  return explicit?.trim() || `${pluginId}_v${version}`;
}

function releaseAsset(
  pluginId: string,
  version: string,
  explicit: string | undefined
): string {
  return explicit?.trim() || `${pluginId}_v${version}.zip`;
}

async function fetchLimited(
  url: string,
  maxBytes: number,
  allowGitHubRedirect = false
): Promise<{ status: number; body: Buffer }> {
  let currentUrl = url;
  for (let hop = 0; hop < 6; hop += 1) {
    let response: Response;
    try {
      response = await fetch(currentUrl, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch (error) {
      throw new AppError("PLUGIN_REPOSITORY_INVALID", "仓库网络请求失败。", {
        cause: error
      });
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!allowGitHubRedirect || !location) {
        throw new AppError(
          "PLUGIN_REPOSITORY_INVALID",
          "仓库请求发生了未授权重定向。"
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new AppError(
          "PLUGIN_REPOSITORY_INVALID",
          "Release 下载返回了无效重定向地址。"
        );
      }
      if (!isAllowedGitHubAssetUrl(nextUrl.toString())) {
        throw new AppError(
          "PLUGIN_REPOSITORY_INVALID",
          "Release 下载被重定向到非 GitHub 地址。"
        );
      }
      currentUrl = nextUrl.toString();
      continue;
    }
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
      throw new AppError(
        "PLUGIN_PACKAGE_TOO_LARGE",
        "仓库文件超过大小限制。"
      );
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (body.byteLength > maxBytes) {
      throw new AppError(
        "PLUGIN_PACKAGE_TOO_LARGE",
        "仓库文件超过大小限制。"
      );
    }
    return { status: response.status, body };
  }
  throw new AppError(
    "PLUGIN_REPOSITORY_INVALID",
    "Release 下载重定向次数过多。"
  );
}

function repositoryIndexOrThrow(
  repository: PluginRepositoryRow
): PluginRepositoryIndex {
  const index = parseStoredIndex(repository.index_json);
  if (!index) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      repository.fetch_error || "插件仓库索引尚未读取成功。"
    );
  }
  return index;
}

function parseStoredIndex(value: unknown): PluginRepositoryIndex | null {
  if (!value) {
    return null;
  }
  try {
    return parsePluginRepositoryIndex(value);
  } catch {
    return null;
  }
}

function isAllowedGitHubAssetUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      [
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com"
      ].includes(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function isImagePath(value: string): boolean {
  return /\.(?:svg|png|webp|jpe?g)$/i.test(value);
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

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "仓库刷新失败。";
}
