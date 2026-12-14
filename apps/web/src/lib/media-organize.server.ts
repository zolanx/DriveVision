import "server-only";
import { access } from "node:fs/promises";
import {
  AppError,
  customDirectoryName,
  isCloudClientStrmAvailable,
  type MediaType,
  type CloudClientId
} from "@drivevision/core";
import { query, queryOne, withTransaction } from "./db.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import { createLogger } from "./logger.server";
import { getSettings } from "./settings.server";
import {
  deleteStrmFilesAtPaths,
  generateStrmForCloudFiles,
  type StrmGenerationSummary
} from "./strm.server";
import { clearStrmPlaybackCache } from "./strm-playback.server";

export type MediaFileState = "present" | "missing" | "deleted";
export type MediaFileStrmState =
  | "disabled"
  | "pending"
  | "generated"
  | "failed"
  | "missing"
  | "unsupported";

export interface MediaOrganizationFile {
  id: number;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  year: number | null;
  category: string;
  categoryPath: string;
  cloudClientId: CloudClientId;
  accountName: string;
  remotePath: string;
  seasonNumber: number;
  episodeNumber: number;
  size: number | null;
  state: MediaFileState;
  strmState: MediaFileStrmState;
  strmPath: string | null;
  strmGeneratedAt: string | null;
  strmError: string | null;
  updatedAt: string;
}

export interface MediaOrganizationSummary {
  mediaCount: number;
  fileCount: number;
  presentCount: number;
  missingCount: number;
  presentBytes: number;
}

export interface MediaOrganizationResult {
  files: MediaOrganizationFile[];
  summary: MediaOrganizationSummary;
  page: number;
  totalPages: number;
}

interface MediaOrganizationSummaryRow {
  media_count: number;
  file_count: number;
  present_count: number;
  missing_count: number;
  present_bytes: number;
}

interface MediaOrganizationFileRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  year: number | null;
  custom_directory_path: string;
  cloudClientId: CloudClientId;
  account_name: string;
  remote_path: string;
  season_number: number;
  episode_number: number;
  size: number | null;
  state: MediaFileState;
  strm_state: "pending" | "generated" | "failed";
  strm_path: string | null;
  strm_generated_at: Date | string | null;
  strm_error: string | null;
  updated_at: Date | string;
}

const FILTER_SQL = `(
  $1::text is null
  or strpos(lower(mi.title), lower($1)) > 0
  or strpos(lower(pa.display_name), lower($1)) > 0
  or strpos(lower(pa.cloud_client_id), lower($1)) > 0
  or strpos(lower(pf.remote_path), lower($1)) > 0
  or strpos(lower(coalesce(pf.strm_path, '')), lower($1)) > 0
)`;

export async function listMediaOrganizationFiles(options: {
  search: string;
  page: number;
  pageSize: number;
}): Promise<MediaOrganizationResult> {
  await loadCloudClientDefinitions();
  const search = options.search.trim() || null;
  const pageSize = Math.max(1, Math.floor(options.pageSize));
  const summaryRow = await queryOne<MediaOrganizationSummaryRow>(
    `select count(distinct pf.media_item_id)::int as media_count,
            count(*)::int as file_count,
            count(*) filter (where pf.state = 'present')::int as present_count,
            count(*) filter (where pf.state = 'missing')::int as missing_count,
            coalesce(sum(pf.size) filter (where pf.state = 'present'), 0)::bigint as present_bytes
     from cloud_file pf
     join media_item mi on mi.id = pf.media_item_id
     join cloud_account pa on pa.id = pf.cloud_account_id
     where ${FILTER_SQL}`,
    [search]
  );
  const summary: MediaOrganizationSummary = {
    mediaCount: summaryRow?.media_count ?? 0,
    fileCount: summaryRow?.file_count ?? 0,
    presentCount: summaryRow?.present_count ?? 0,
    missingCount: summaryRow?.missing_count ?? 0,
    presentBytes: summaryRow?.present_bytes ?? 0
  };
  const totalPages = Math.max(1, Math.ceil(summary.fileCount / pageSize));
  const page = Math.min(Math.max(1, Math.floor(options.page) || 1), totalPages);
  const [result, settings] = await Promise.all([
    query<MediaOrganizationFileRow>(
      `select pf.id, mi.metadata_source, mi.external_id,
              mi.media_type, mi.title, mi.year,
              coalesce(mi.custom_directory_path, '未分类') as custom_directory_path,
       pa.cloud_client_id as "cloudClientId", pa.display_name as account_name, pf.remote_path,
              pf.season_number, pf.episode_number, pf.size, pf.state,
              pf.strm_state, pf.strm_path, pf.strm_generated_at, pf.strm_error,
              pf.updated_at
       from cloud_file pf
       join media_item mi on mi.id = pf.media_item_id
       join cloud_account pa on pa.id = pf.cloud_account_id
       where ${FILTER_SQL}
       order by mi.title, mi.year nulls last, mi.metadata_source, mi.external_id,
                pf.season_number, pf.episode_number,
                pa.display_name, pf.remote_path
       limit $2 offset $3`,
      [search, pageSize, (page - 1) * pageSize]
    ),
    getSettings()
  ]);
  const files = await Promise.all(
    result.rows.map(async (row) => ({
      id: row.id,
      metadataSource: row.metadata_source,
      externalId: row.external_id,
      mediaType: row.media_type,
      title: row.title,
      year: row.year,
      category: customDirectoryName(row.custom_directory_path),
      categoryPath: row.custom_directory_path,
      cloudClientId: row.cloudClientId,
      accountName: row.account_name,
      remotePath: row.remote_path,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      size: row.size,
      state: row.state,
      strmState: await resolveStrmState(row, settings.strmEnabled),
      strmPath: row.strm_path,
      strmGeneratedAt: row.strm_generated_at
        ? new Date(row.strm_generated_at).toISOString()
        : null,
      strmError: row.strm_error,
      updatedAt: new Date(row.updated_at).toISOString()
    }))
  );
  return {
    files,
    summary,
    page,
    totalPages
  };
}

export interface DeleteMediaOrganizationFileResult {
  id: number;
  title: string;
  deleted: true;
}

export async function deleteMediaOrganizationFile(
  cloudFileId: number
): Promise<DeleteMediaOrganizationFileResult> {
  if (!Number.isInteger(cloudFileId) || cloudFileId <= 0) {
    throw new AppError("VALIDATION_ERROR", "媒体文件编号不合法。");
  }

  const result = await withTransaction(async (client) => {
    const fileResult = await client.query<{
      id: number;
      media_item_id: number;
      cloud_account_id: number;
      season_number: number;
      episode_number: number;
      strm_path: string | null;
      metadata_source: string;
      external_id: string;
      media_type: MediaType;
      title: string;
    }>(
      `select pf.id, pf.media_item_id, pf.cloud_account_id,
              pf.season_number, pf.episode_number, pf.strm_path,
              mi.metadata_source, mi.external_id, mi.media_type, mi.title
       from cloud_file pf
       join media_item mi on mi.id = pf.media_item_id
       where pf.id = $1
       for update of pf`,
      [cloudFileId]
    );
    const file = fileResult.rows[0];
    if (!file) {
      throw new AppError("MEDIA_FILE_NOT_FOUND", "媒体整理记录不存在。");
    }

    const coverageResult = await client.query<{
      season_number: number;
      episode_number: number;
      state: "ingested" | "ahead";
    }>(
      `select season_number, episode_number, state
       from coverage_record
       where cloud_file_id = $1
       limit 1`,
      [cloudFileId]
    );
    const coverage = coverageResult.rows[0];

    const replacementResult = await client.query<{
      id: number;
      cloud_account_id: number;
    }>(
      `select id, cloud_account_id
       from cloud_file
       where media_item_id = $1
         and season_number = $2
         and episode_number = $3
         and state = 'present'
         and id <> $4
       order by id
       limit 1`,
      [
        file.media_item_id,
        file.season_number,
        file.episode_number,
        cloudFileId
      ]
    );
    const replacement = replacementResult.rows[0];

    await client.query(
      "delete from coverage_record where cloud_file_id = $1",
      [cloudFileId]
    );
    await client.query("delete from cloud_file where id = $1", [
      cloudFileId
    ]);

    if (coverage && replacement) {
      await client.query(
        `insert into coverage_record (
           metadata_source, external_id, media_item_id,
           media_type, season_number, episode_number,
           cloud_account_id, cloud_file_id, state, verified_at
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         on conflict (metadata_source, media_type, external_id, season_number, episode_number)
         do update set
           cloud_account_id = excluded.cloud_account_id,
           cloud_file_id = excluded.cloud_file_id,
           state = excluded.state,
           verified_at = now()`,
        [
          file.metadata_source,
          file.external_id,
          file.media_item_id,
          file.media_type,
          coverage.season_number,
          coverage.episode_number,
          replacement.cloud_account_id,
          replacement.id,
          coverage.state
        ]
      );
    }

    let strmPaths: string[] = [];
    if (file.strm_path) {
      const sharedStrm = await client.query<{ shared: boolean }>(
        `select exists(
           select 1 from cloud_file where strm_path = $1
         ) as shared`,
        [file.strm_path]
      );
      if (!sharedStrm.rows[0]?.shared) {
        strmPaths = [file.strm_path];
      }
    }

    return {
      id: file.id,
      title: file.title,
      deleted: true as const,
      strmPaths
    };
  });

  clearStrmPlaybackCache(cloudFileId);
  await deleteStrmFilesAtPaths(result.strmPaths).catch(async (error) => {
    await createLogger("organize").warning("删除整理记录后清理 STRM 文件失败。", {
      cloudFileId,
      strmPaths: result.strmPaths,
      error: error instanceof Error ? error.message : String(error)
    });
  });
  return {
    id: result.id,
    title: result.title,
    deleted: true
  };
}

export async function regenerateMediaFileStrm(
  cloudFileId: number
): Promise<StrmGenerationSummary> {
  await loadCloudClientDefinitions();
  if (!Number.isInteger(cloudFileId) || cloudFileId <= 0) {
    throw new AppError("VALIDATION_ERROR", "媒体文件编号不合法。");
  }
  const file = await queryOne<{
    cloudClientId: CloudClientId;
    state: MediaFileState;
  }>(
    `select pa.cloud_client_id as "cloudClientId", pf.state
     from cloud_file pf
     join cloud_account pa on pa.id = pf.cloud_account_id
     where pf.id = $1`,
    [cloudFileId]
  );
  if (!file) {
    throw new AppError("MEDIA_FILE_NOT_FOUND", "媒体整理记录不存在。");
  }
  const settings = await getSettings();
  if (!settings.strmEnabled) {
    throw new AppError("VALIDATION_ERROR", "请先启用 STRM。");
  }
  if (file.state !== "present") {
    throw new AppError("MEDIA_FILE_MISSING", "文件记录不可用，无法生成 STRM。");
  }
  if (!isCloudClientStrmAvailable(file.cloudClientId)) {
    throw new AppError("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘暂不支持 STRM 播放。");
  }

  clearStrmPlaybackCache(cloudFileId);
  const logger = createLogger("strm");
  const summary = await generateStrmForCloudFiles([cloudFileId], {
    settings,
    logger
  });
  await logger.info("单个文件的 STRM 已重新生成。", {
    cloudFileId,
    ...summary
  });
  return summary;
}

async function resolveStrmState(
  row: MediaOrganizationFileRow,
  enabled: boolean
): Promise<MediaFileStrmState> {
  if (!enabled) {
    return "disabled";
  }
  if (row.state !== "present") {
    return "missing";
  }
  if (!isCloudClientStrmAvailable(row.cloudClientId)) {
    return "unsupported";
  }
  if (row.strm_state === "failed") {
    return "failed";
  }
  if (row.strm_state === "pending" || !row.strm_path) {
    return "pending";
  }
  try {
    await access(row.strm_path);
    return "generated";
  } catch {
    return "missing";
  }
}
