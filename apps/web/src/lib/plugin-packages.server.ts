import "server-only";
import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import {
  AppError,
  comparePluginVersions,
  isBuiltInPluginId,
  parsePluginPackageManifest,
  type PluginConfigField,
  type PluginPackageManifest
} from "@drivevision/core";
import { query, queryOne } from "./db.server";
import { recordPluginAudit } from "./plugin-audit.server";
import { assertPluginDeveloperMode } from "./plugin-developer-mode.server";

const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 100 * 1024 * 1024;
const MAX_PACKAGE_FILES = 1_000;
const MANIFEST_FILE = "manifest.json";

interface UploadedPluginRow {
  plugin_id: string;
  enabled: boolean;
  version: string;
  manifest: unknown;
  source: string;
  package_hash: string | null;
  package_path: string | null;
  source_metadata: unknown;
  installed_at: Date;
}

export interface UploadedPluginSummary {
  id: string;
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  source: string;
  packageHash: string | null;
  packagePath: string | null;
  installedAt: string;
  runtime: string;
  categories: string[];
  author: string | null;
  icon: string | null;
  repository: string | null;
  readmeUrl: string | null;
  readmeFile: string | null;
  configFields: PluginConfigField[];
  dataView: boolean;
  sourceMetadata: Record<string, unknown>;
  unsigned: true;
}

export interface InstalledPluginPackage {
  pluginId: string;
  name: string;
  version: string;
  packageHash: string;
  packagePath: string;
  packageDirectory: string;
  manifest: PluginPackageManifest;
}

export interface StagedPluginPackage {
  manifest: PluginPackageManifest;
  packageHash: string;
  packagePath: string;
  packageDirectory: string;
}

export interface PluginPackageAsset {
  body: Buffer;
  contentType: string;
}

export interface PluginPackageReadme {
  fileName: string;
  content: string;
}

export async function installUploadedPlugin(input: {
  file: File;
  source?: "upload" | "repository";
  sourceMetadata?: Record<string, unknown>;
}): Promise<UploadedPluginSummary> {
  await assertPluginDeveloperMode();
  if (!input.file.name.toLowerCase().endsWith(".zip")) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "只接受 .zip 插件包。");
  }
  if (input.file.size <= 0) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包是空文件。");
  }
  if (input.file.size > MAX_PACKAGE_BYTES) {
    throw new AppError("PLUGIN_PACKAGE_TOO_LARGE", "插件包不能超过 20 MB。");
  }
  const buffer = Buffer.from(await input.file.arrayBuffer());
  if (buffer.byteLength > MAX_PACKAGE_BYTES) {
    throw new AppError("PLUGIN_PACKAGE_TOO_LARGE", "插件包不能超过 20 MB。");
  }
  const inspected = inspectPluginZip(buffer);
  const manifest = parseZipManifest(inspected.files);
  if (isBuiltInPluginId(manifest.id)) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      "第三方插件不能覆盖内置插件。"
    );
  }
  const existing = await queryOne<UploadedPluginRow>(
    `select plugin_id, enabled, version, manifest, source, package_hash,
            package_path, source_metadata, installed_at
     from plugin_installation
     where plugin_id = $1`,
    [manifest.id]
  );
  if (existing?.source === "builtin") {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      "内置插件不能通过上传包覆盖。"
    );
  }
  if (existing) {
    const comparison = comparePluginVersions(manifest.version, existing.version);
    if (comparison === 0) {
      throw new AppError("PLUGIN_VERSION_EXISTS", "相同版本的插件已经安装。");
    }
    if (comparison < 0) {
      throw new AppError(
        "PLUGIN_PACKAGE_INVALID",
        `插件版本低于已安装版本 ${existing.version}。`
      );
    }
  }

  const packageHash = createHash("sha256").update(buffer).digest("hex");
  const packagePath = `${manifest.id}/${manifest.version}`;
  const pluginsRoot = getPluginsRoot();
  const targetDirectory = path.resolve(
    pluginsRoot,
    manifest.id,
    manifest.version
  );
  assertWithinPluginsRoot(pluginsRoot, targetDirectory);
  const temporaryDirectory = path.resolve(
    pluginsRoot,
    ".tmp",
    randomUUID()
  );
  assertWithinPluginsRoot(pluginsRoot, temporaryDirectory);

  try {
    await mkdir(temporaryDirectory, { recursive: true });
    await writePluginFiles(temporaryDirectory, inspected.files);
    await mkdir(path.dirname(targetDirectory), { recursive: true });
    await rm(targetDirectory, { recursive: true, force: true });
    await rename(temporaryDirectory, targetDirectory);
    await saveInstallation({
      manifest,
      packageHash,
      packagePath,
      existing,
      source: input.source ?? "upload",
      sourceMetadata: input.sourceMetadata ?? {}
    });
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    await rm(targetDirectory, { recursive: true, force: true });
    throw error;
  }

  if (
    existing?.package_path &&
    existing.package_path !== packagePath
  ) {
    const previousDirectory = path.resolve(pluginsRoot, existing.package_path);
    assertWithinPluginsRoot(pluginsRoot, previousDirectory);
    await rm(previousDirectory, { recursive: true, force: true });
  }

  await recordPluginAudit({
    pluginId: manifest.id,
    action: existing ? "package_upgrade" : "package_install",
    detail: {
      version: manifest.version,
      packageHash,
      packagePath,
      unsigned: true
    }
  });

  const installed = await getUploadedPlugin(manifest.id);
  if (!installed) {
    throw new AppError("INTERNAL_ERROR", "插件安装后无法读取。");
  }
  return installed;
}

export async function listUploadedPlugins(): Promise<UploadedPluginSummary[]> {
  const result = await query<UploadedPluginRow>(
    `select plugin_id, enabled, version, manifest, source, package_hash,
            package_path, source_metadata, installed_at
     from plugin_installation
     where status = 'installed'
       and source <> 'builtin'
     order by installed_at desc, plugin_id`
  );
  return Promise.all(result.rows.map((row) => toUploadedPluginSummary(row)));
}

export async function getUploadedPlugin(
  pluginId: string
): Promise<UploadedPluginSummary | null> {
  const row = await queryOne<UploadedPluginRow>(
    `select plugin_id, enabled, version, manifest, source, package_hash,
            package_path, source_metadata, installed_at
     from plugin_installation
     where plugin_id = $1 and status = 'installed' and source <> 'builtin'`,
    [pluginId]
  );
  return row ? await toUploadedPluginSummary(row) : null;
}

export async function readInstalledPluginPackage(
  pluginId: string
): Promise<InstalledPluginPackage> {
  const row = await queryOne<UploadedPluginRow>(
    `select plugin_id, enabled, version, manifest, source, package_hash,
            package_path, source_metadata, installed_at
     from plugin_installation
     where plugin_id = $1 and status = 'installed' and source <> 'builtin'`,
    [pluginId]
  );
  if (!row?.package_path || !row.package_hash) {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件包尚未安装。");
  }
  const packageDirectory = path.resolve(getPluginsRoot(), row.package_path);
  assertWithinPluginsRoot(getPluginsRoot(), packageDirectory);
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(
      await readFile(path.join(packageDirectory, MANIFEST_FILE), "utf8")
    );
  } catch (error) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包清单无法读取。", {
      cause: error
    });
  }
  const manifest = parsePluginPackageManifest(rawManifest);
  return {
    pluginId: row.plugin_id,
    name: manifest.name,
    version: manifest.version,
    packageHash: row.package_hash,
    packagePath: row.package_path,
    packageDirectory,
    manifest
  };
}

export async function readInstalledPluginIcon(
  pluginId: string
): Promise<PluginPackageAsset> {
  const installed = await readInstalledPluginPackage(pluginId);
  if (!installed.manifest.icon) {
    throw new AppError("PLUGIN_NOT_FOUND", "插件没有声明图标。");
  }
  const iconPath = path.resolve(
    installed.packageDirectory,
    ...installed.manifest.icon.split("/")
  );
  assertWithinPluginsRoot(installed.packageDirectory, iconPath);
  const body = await readFile(/* turbopackIgnore: true */ iconPath);
  if (body.byteLength > 512 * 1024) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件图标不能超过 512 KB。");
  }
  return {
    body,
    contentType: imageContentType(installed.manifest.icon)
  };
}

export async function readInstalledPluginReadme(
  pluginId: string
): Promise<PluginPackageReadme> {
  const installed = await readInstalledPluginPackage(pluginId);
  const fileName = await findPluginReadme(installed.packageDirectory);
  if (!fileName) {
    throw new AppError("PLUGIN_NOT_FOUND", "插件包未提供使用说明。");
  }
  const filePath = path.resolve(installed.packageDirectory, fileName);
  assertWithinPluginsRoot(installed.packageDirectory, filePath);
  const body = await readFile(/* turbopackIgnore: true */ filePath);
  if (body.byteLength > 1024 * 1024) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件使用说明不能超过 1 MB。");
  }
  return { fileName, content: body.toString("utf8") };
}

export async function stageBundledPluginPackage(input: {
  sourceDirectory: string;
  pluginId: string;
}): Promise<StagedPluginPackage> {
  const sourceDirectory = path.resolve(input.sourceDirectory);
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(
      await readFile(path.join(sourceDirectory, MANIFEST_FILE), "utf8")
    );
  } catch (error) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "内置 worker 包清单无法读取。", {
      cause: error
    });
  }
  const manifest = parsePluginPackageManifest(rawManifest);
  if (manifest.id !== input.pluginId) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      `内置 worker 包 ID ${manifest.id} 与插件 ${input.pluginId} 不一致。`
    );
  }
  const pluginsRoot = getPluginsRoot();
  const packagePath = `${manifest.id}/${manifest.version}`;
  const targetDirectory = path.resolve(
    pluginsRoot,
    manifest.id,
    manifest.version
  );
  assertWithinPluginsRoot(pluginsRoot, targetDirectory);
  const temporaryDirectory = path.resolve(
    pluginsRoot,
    ".tmp",
    randomUUID()
  );
  assertWithinPluginsRoot(pluginsRoot, temporaryDirectory);
  try {
    await cp(sourceDirectory, temporaryDirectory, {
      recursive: true,
      dereference: false
    });
    await mkdir(path.dirname(targetDirectory), { recursive: true });
    await rm(targetDirectory, { recursive: true, force: true });
    await rename(temporaryDirectory, targetDirectory);
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
  return {
    manifest,
    packageHash: await hashPluginDirectory(targetDirectory),
    packagePath,
    packageDirectory: targetDirectory
  };
}

export async function removeInstalledPluginPackage(
  packagePath: string
): Promise<void> {
  if (!packagePath.trim()) {
    return;
  }
  const pluginsRoot = getPluginsRoot();
  const targetDirectory = path.resolve(pluginsRoot, packagePath);
  assertWithinPluginsRoot(pluginsRoot, targetDirectory);
  await rm(targetDirectory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100
  });
}

async function hashPluginDirectory(directory: string): Promise<string> {
  const hash = createHash("sha256");
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(target, relative);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      hash.update(relative);
      hash.update("\0");
      hash.update(await readFile(target));
      hash.update("\0");
    }
  }
  await walk(directory, "");
  return hash.digest("hex");
}

async function saveInstallation(input: {
  manifest: PluginPackageManifest;
  packageHash: string;
  packagePath: string;
  existing: UploadedPluginRow | null;
  source: string;
  sourceMetadata: Record<string, unknown>;
}): Promise<void> {
  if (input.existing) {
    await query(
      `update plugin_installation
       set enabled = false,
           status = 'installed',
           version = $2,
           manifest = $3::jsonb,
           source = $6,
           package_hash = $4,
           package_path = $5,
           source_metadata = $7::jsonb,
           uninstalled_at = null,
           running_since = null,
           updated_at = now()
       where plugin_id = $1`,
      [
        input.manifest.id,
        input.manifest.version,
        JSON.stringify(input.manifest),
        input.packageHash,
        input.packagePath,
        input.source,
        JSON.stringify(input.sourceMetadata)
      ]
    );
    return;
  }
  await query(
    `insert into plugin_installation (
       plugin_id, enabled, config, status, version, manifest, source,
       package_hash, package_path, source_metadata
     ) values (
       $1, false, '{}'::jsonb, 'installed', $2, $3::jsonb, $6, $4, $5,
       $7::jsonb
     )`,
    [
      input.manifest.id,
      input.manifest.version,
      JSON.stringify(input.manifest),
      input.packageHash,
      input.packagePath,
      input.source,
      JSON.stringify(input.sourceMetadata)
    ]
  );
}

async function toUploadedPluginSummary(
  row: UploadedPluginRow
): Promise<UploadedPluginSummary> {
  const manifest = recordValue(row.manifest);
  const name = stringValue(manifest.name) ?? row.plugin_id;
  const description = stringValue(manifest.description) ?? "";
  const runtime = stringValue(manifest.runtime) ?? "worker";
  const categories = Array.isArray(manifest.categories)
    ? manifest.categories.filter((item): item is string => typeof item === "string")
    : [];
  const configFields = Array.isArray(manifest.configFields)
    ? (manifest.configFields as PluginConfigField[])
    : [];
  const packageDirectory = row.package_path
    ? path.resolve(getPluginsRoot(), row.package_path)
    : null;
  if (packageDirectory) {
    assertWithinPluginsRoot(getPluginsRoot(), packageDirectory);
  }
  return {
    id: row.plugin_id,
    name,
    description,
    version: row.version,
    enabled: row.enabled,
    source: row.source,
    packageHash: row.package_hash,
    packagePath: row.package_path,
    installedAt: row.installed_at.toISOString(),
    runtime,
    categories,
    author: stringValue(manifest.author),
    icon: stringValue(manifest.icon),
    repository: stringValue(manifest.repository),
    readmeUrl: stringValue(manifest.readmeUrl),
    readmeFile: packageDirectory
      ? await findPluginReadme(packageDirectory)
      : null,
    configFields,
    dataView: manifest.dataView === true,
    sourceMetadata: recordValue(row.source_metadata),
    unsigned: true
  };
}

async function findPluginReadme(directory: string): Promise<string | null> {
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

function inspectPluginZip(buffer: Buffer): {
  files: Record<string, Uint8Array>;
} {
  const entries = readCentralDirectory(buffer);
  if (entries.length === 0) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包中没有文件。");
  }
  if (entries.length > MAX_PACKAGE_FILES) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包文件数不能超过 1000。");
  }
  let totalBytes = 0;
  const names = new Set<string>();
  for (const entry of entries) {
    if (entry.directory) {
      continue;
    }
    const name = validateZipEntryName(entry.name);
    if (names.has(name)) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", `插件包包含重复文件：${name}`);
    }
    names.add(name);
    if (entry.symlink) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包不能包含符号链接。");
    }
    if (entry.encrypted) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "不支持加密的插件包。");
    }
    totalBytes += entry.uncompressedSize;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new AppError(
        "PLUGIN_PACKAGE_TOO_LARGE",
        "插件包解压后不能超过 100 MB。"
      );
    }
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch (error) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "无法解压插件包。", {
      cause: error
    });
  }
  const normalized: Record<string, Uint8Array> = {};
  let actualBytes = 0;
  for (const [rawName, data] of Object.entries(files)) {
    if (rawName.endsWith("/")) {
      continue;
    }
    const name = validateZipEntryName(rawName);
    normalized[name] = data;
    actualBytes += data.byteLength;
    if (actualBytes > MAX_EXTRACTED_BYTES) {
      throw new AppError(
        "PLUGIN_PACKAGE_TOO_LARGE",
        "插件包解压后不能超过 100 MB。"
      );
    }
  }
  return { files: normalized };
}

function parseZipManifest(
  files: Record<string, Uint8Array>
): PluginPackageManifest {
  const raw = files[MANIFEST_FILE];
  if (!raw) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      "插件包根目录必须包含 manifest.json。"
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "manifest.json 不是有效 JSON。");
  }
  const manifest = parsePluginPackageManifest(value);
  if (!files[manifest.entry]) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      `插件入口文件不存在：${manifest.entry}`
    );
  }
  return manifest;
}

async function writePluginFiles(
  root: string,
  files: Record<string, Uint8Array>
): Promise<void> {
  for (const [name, data] of Object.entries(files)) {
    const target = path.resolve(root, ...name.split("/"));
    assertWithinPluginsRoot(root, target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }
}

function validateZipEntryName(value: string): string {
  const name = value.replace(/\\/g, "/");
  if (
    !name ||
    name.startsWith("/") ||
    /^[A-Za-z]:/.test(name) ||
    name.includes("\u0000")
  ) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", `插件包路径不合法：${value}`);
  }
  const segments = name.split("/");
  if (segments.some((segment) => segment === "" || segment === ".")) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", `插件包路径不合法：${value}`);
  }
  if (segments.some((segment) => segment === "..")) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", `插件包路径不能包含 ..：${value}`);
  }
  if (segments.some((segment) => segment.toLowerCase() === "node_modules")) {
    throw new AppError(
      "PLUGIN_PACKAGE_INVALID",
      "插件包不能包含 node_modules。"
    );
  }
  if (name.toLowerCase().endsWith(".node")) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包不能包含原生扩展 .node。");
  }
  return name;
}

interface ZipCentralEntry {
  name: string;
  directory: boolean;
  symlink: boolean;
  encrypted: boolean;
  uncompressedSize: number;
}

function readCentralDirectory(buffer: Buffer): ZipCentralEntry[] {
  const eocd = findEndOfCentralDirectory(buffer);
  if (!eocd) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "不是有效的 zip 文件。");
  }
  if (eocd.entryCount === 0xffff || eocd.centralOffset === 0xffffffff) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "不支持 ZIP64 插件包。");
  }
  const entries: ZipCentralEntry[] = [];
  let offset = eocd.centralOffset;
  for (let index = 0; index < eocd.entryCount; index += 1) {
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x02014b50
    ) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "zip 中央目录损坏。");
    }
    const madeBy = buffer.readUInt16LE(offset + 4);
    const flags = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (
      nameEnd > buffer.length ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff
    ) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包使用了不支持的 ZIP64 字段。");
    }
    const name = buffer.toString("utf8", nameStart, nameEnd);
    const unixMode = externalAttributes >>> 16;
    const madeByUnix = (madeBy >> 8) === 3;
    const fileType = unixMode & 0o170000;
    entries.push({
      name,
      directory: name.endsWith("/"),
      symlink: madeByUnix && fileType === 0o120000,
      encrypted: (flags & 0x1) === 0x1,
      uncompressedSize
    });
    offset = nameEnd + extraLength + commentLength;
  }
  return entries;
}

function findEndOfCentralDirectory(buffer: Buffer): {
  entryCount: number;
  centralSize: number;
  centralOffset: number;
} | null {
  if (buffer.length < 22) {
    return null;
  }
  const minimumOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) {
      continue;
    }
    const entryCount = buffer.readUInt16LE(offset + 10);
    const centralSize = buffer.readUInt32LE(offset + 12);
    const centralOffset = buffer.readUInt32LE(offset + 16);
    if (centralOffset + centralSize <= buffer.length) {
      return { entryCount, centralSize, centralOffset };
    }
  }
  return null;
}

function getPluginsRoot(): string {
  return path.resolve(
    /* turbopackIgnore: true */
    process.env.PLUGINS_DIR ||
      path.join(process.cwd(), "plugins", "third-party")
  );
}

function assertWithinPluginsRoot(root: string, target: string): void {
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

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
