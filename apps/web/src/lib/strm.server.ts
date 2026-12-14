import "server-only";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildStrmPublicUrl,
  buildStrmRelativeSegments,
  cloudClientLabel,
  constantTimeEqual,
  hmacValue,
  isCloudClientStrmAvailable,
  type MediaType,
  type CloudClientId
} from "@drivevision/core";
import { query } from "./db.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import { getEncryptionKey } from "./env.server";
import type { Logger } from "./logger.server";
import type { AppSettings } from "./settings.server";

interface StrmCloudFileRow {
  id: number;
  cloudClientId: CloudClientId;
  remote_path: string;
  season_number: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  year: number | null;
  custom_directory_path: string;
  strm_path: string | null;
}

export interface StrmGenerationSummary {
  generated: number;
  failed: number;
  unsupported: number;
  skipped: number;
}

export function createStrmToken(cloudFileId: number): string {
  return hmacValue(`strm:${cloudFileId}`, getEncryptionKey());
}

export function verifyStrmToken(cloudFileId: number, token: string): boolean {
  return constantTimeEqual(token, createStrmToken(cloudFileId));
}

export async function generateStrmForCloudFiles(
  cloudFileIds: number[],
  options: {
    settings: AppSettings;
    logger?: Logger;
    signal?: AbortSignal;
  }
): Promise<StrmGenerationSummary> {
  await loadCloudClientDefinitions();
  const summary: StrmGenerationSummary = {
    generated: 0,
    failed: 0,
    unsupported: 0,
    skipped: 0
  };
  const ids = [...new Set(cloudFileIds)].filter(
    (id) => Number.isInteger(id) && id > 0
  );
  if (!options.settings.strmEnabled) {
    summary.skipped = ids.length;
    return summary;
  }
  if (!options.settings.strmRoot.trim()) {
    throw new Error("STRM 文件根目录为空。");
  }

  const rows = ids.length
    ? (
        await query<StrmCloudFileRow>(
          `select pf.id, pa.cloud_client_id as "cloudClientId", pf.remote_path, pf.season_number,
                  mi.metadata_source, mi.external_id,
                  mi.media_type, mi.title, mi.year,
                  mi.custom_directory_path, pf.strm_path
           from cloud_file pf
           join cloud_account pa on pa.id = pf.cloud_account_id
           join media_item mi on mi.id = pf.media_item_id
           where pf.id = any($1::bigint[]) and pf.state = 'present'
           order by pf.id`,
          [ids]
        )
      ).rows
    : [];
  summary.skipped += ids.length - rows.length;
  if (rows.length === 0) {
    return summary;
  }

  const root = path.resolve(options.settings.strmRoot);
  const baseUrl = options.settings.appBaseUrl;
  for (const row of rows) {
    if (options.signal?.aborted) {
      summary.skipped += 1;
      continue;
    }
    if (!isCloudClientStrmAvailable(row.cloudClientId)) {
      summary.unsupported += 1;
      await updateStrmFailure(
        row.id,
        `${cloudClientLabel(row.cloudClientId)}暂不支持 STRM 播放。`
      );
      continue;
    }
    try {
      const segments = buildStrmRelativeSegments({
        customDirectoryPath: row.custom_directory_path,
        title: row.title,
        year: row.year,
        metadataSource: row.metadata_source,
        externalId: row.external_id,
        mediaType: row.media_type,
        seasonNumber: row.season_number,
        remotePath: row.remote_path
      });
      const targetPath = path.resolve(root, ...segments);
      const relativePath = path.relative(root, targetPath);
      if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
        throw new Error("STRM 目标路径超出根目录。");
      }
      const url = buildStrmPublicUrl(
        baseUrl,
        row.id,
        createStrmToken(row.id)
      );
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, url, "utf8");
      if (
        row.strm_path &&
        path.resolve(row.strm_path) !== targetPath &&
        isPathInside(root, path.resolve(row.strm_path))
      ) {
        await deleteStrmForCloudFiles([row.id]).catch(() => undefined);
      }
      await query(
        `update cloud_file
         set strm_state = 'generated', strm_path = $2,
             strm_generated_at = now(), strm_error = null
         where id = $1`,
        [row.id, targetPath]
      );
      summary.generated += 1;
    } catch (error) {
      summary.failed += 1;
      const message = error instanceof Error ? error.message : "STRM 文件生成失败。";
      await updateStrmFailure(row.id, message);
      await options.logger?.warning("STRM 文件生成失败。", {
        cloudFileId: row.id,
        error: message
      });
    }
  }

  await options.logger?.info("STRM 文件生成完成。", summary);
  return summary;
}

export async function rebuildAllStrmFiles(
  settings: AppSettings,
  options: { logger?: Logger; signal?: AbortSignal } = {}
): Promise<StrmGenerationSummary> {
  if (!settings.strmEnabled) {
    return { generated: 0, failed: 0, unsupported: 0, skipped: 0 };
  }
  const rows = await query<{ id: number }>(
    `select id from cloud_file where state = 'present' order by id`
  );
  return generateStrmForCloudFiles(
    rows.rows.map((row) => row.id),
    { ...options, settings }
  );
}

export async function deleteStrmForCloudFiles(
  cloudFileIds: number[]
): Promise<void> {
  const ids = [...new Set(cloudFileIds)].filter(
    (id) => Number.isInteger(id) && id > 0
  );
  if (ids.length === 0) {
    return;
  }
  const rows = await query<{ strm_path: string }>(
    `select distinct pf.strm_path
     from cloud_file pf
     where pf.id = any($1::bigint[]) and pf.strm_path is not null
       and not exists (
         select 1 from cloud_file other
         where other.strm_path = pf.strm_path
           and not (other.id = any($1::bigint[]))
       )`,
    [ids]
  );
  await deleteStrmFilesAtPaths(rows.rows.map((row) => row.strm_path));
}

export async function deleteStrmFilesAtPaths(
  strmPaths: string[]
): Promise<void> {
  const paths = [...new Set(strmPaths.filter((item) => item.trim()))];
  await Promise.all(
    paths.map(async (strmPath) => {
      await unlink(strmPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
    })
  );
}

async function updateStrmFailure(
  cloudFileId: number,
  message: string
): Promise<void> {
  await query(
    `update cloud_file
     set strm_state = 'failed', strm_path = null,
         strm_generated_at = null, strm_error = $2
     where id = $1`,
    [cloudFileId, message.slice(0, 1_000)]
  );
}

function isPathInside(root: string, target: string): boolean {
  const relativePath = path.relative(root, target);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}
