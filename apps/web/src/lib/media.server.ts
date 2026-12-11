import "server-only";
import type { PoolClient } from "pg";
import {
  AppError,
  DEFAULT_CUSTOM_DIRECTORY_RULES,
  parseCustomDirectoryRules,
  resolveCustomDirectory,
  type MetadataMediaDetail,
  type MediaType,
  type MetadataEpisode
} from "@drivevision/core";

export interface MediaItemRecord {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  original_title: string | null;
  year: number | null;
  custom_directory_path: string;
  original_language: string | null;
  country_codes: string[];
  certifications: unknown[];
  is_restricted: boolean;
  poster_path: string | null;
  backdrop_path: string | null;
  overview: string;
  genres: Array<{ id: number; name: string }>;
  status: "unreleased" | "subscribed" | "available";
  metadata_status: string;
  release_date: string | null;
  runtime: number | null;
  vote_average: number;
}

export async function resolveMediaDirectoryPath(
  client: PoolClient,
  detail: MetadataMediaDetail
): Promise<string> {
  const rules = await loadCustomDirectoryRules(client);
  const directoryPath = resolveCustomDirectory(rules, {
    mediaType: detail.mediaType,
    genreIds: detail.genreIds,
    originalLanguage: detail.originalLanguage,
    countries: detail.countries,
    releaseYear: detail.year,
    restricted: detail.restricted
  }).path;
  if (!directoryPath) {
    throw new AppError("CATEGORY_UNRESOLVED", "自定义目录规则没有生成有效路径。");
  }
  return directoryPath;
}

export async function syncMediaDetail(
  client: PoolClient,
  detail: MetadataMediaDetail,
  options: {
    directoryPath?: string;
    status?: MediaItemRecord["status"];
  } = {}
): Promise<MediaItemRecord> {
  const existing = await client.query<{ custom_directory_path: string | null }>(
    `select custom_directory_path from media_item
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [detail.source, detail.mediaType, detail.externalId]
  );
  let directoryPath =
    existing.rows[0]?.custom_directory_path ?? options.directoryPath?.trim() ?? "";
  if (!directoryPath) {
    directoryPath = await resolveMediaDirectoryPath(client, detail);
  }
  const today = new Date().toISOString().slice(0, 10);
  const initialStatus =
    options.status ??
    (detail.mediaType === "movie" && (!detail.releaseDate || detail.releaseDate > today)
      ? "unreleased"
      : "subscribed");
  const result = await client.query<MediaItemRecord>(
    `insert into media_item (
       metadata_source, external_id, media_type, title, original_title, year, custom_directory_path,
       original_language, country_codes, certifications, is_restricted,
       poster_path, backdrop_path, overview, genres, status, metadata_status,
       release_date, runtime, vote_average
     ) values (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9::text[], $10::jsonb, $11,
       $12, $13, $14, $15::jsonb, $16, $17,
       $18, $19, $20
     )
     on conflict (metadata_source, media_type, external_id) do update set
       title = excluded.title,
       original_title = excluded.original_title,
       year = excluded.year,
       custom_directory_path = coalesce(
         media_item.custom_directory_path,
         excluded.custom_directory_path
       ),
       original_language = excluded.original_language,
       country_codes = excluded.country_codes,
       certifications = excluded.certifications,
       is_restricted = excluded.is_restricted,
       poster_path = excluded.poster_path,
       backdrop_path = excluded.backdrop_path,
       overview = excluded.overview,
       genres = excluded.genres,
       status = case when media_item.status = 'available' then 'available' else excluded.status end,
       metadata_status = excluded.metadata_status,
       release_date = excluded.release_date,
       runtime = excluded.runtime,
       vote_average = excluded.vote_average
     returning *`,
    [
      detail.source,
      detail.externalId,
      detail.mediaType,
      detail.title,
      detail.originalTitle,
      detail.year,
      directoryPath,
      detail.originalLanguage,
      detail.countries,
      JSON.stringify(detail.certifications),
      detail.restricted,
      detail.posterPath,
      detail.backdropPath,
      detail.overview,
      JSON.stringify(detail.genres),
      initialStatus,
      detail.status,
      detail.releaseDate,
      detail.runtime,
      detail.voteAverage
    ]
  );
  const media = result.rows[0];
  if (!media) {
    throw new AppError("INTERNAL_ERROR", "媒体信息写入失败。");
  }
  await client.query(
    `update episode
     set media_item_id = $1
     where metadata_source = $2 and external_id = $3
       and media_item_id is distinct from $1`,
    [media.id, media.metadata_source, media.external_id]
  );
  await client.query(
    `update subscription
     set media_item_id = $1
     where metadata_source = $2 and external_id = $3
       and media_item_id is distinct from $1`,
    [media.id, media.metadata_source, media.external_id]
  );
  await client.query(
    `update coverage_record
     set media_item_id = $1
     where metadata_source = $2 and media_type = $3 and external_id = $4
       and media_item_id is distinct from $1`,
    [media.id, media.metadata_source, media.media_type, media.external_id]
  );
  return media;
}

export async function syncEpisodes(
  client: PoolClient,
  identity: {
    source: string;
    externalId: string;
  },
  episodes: MetadataEpisode[],
  mediaItemId: number | null = null
): Promise<void> {
  for (const episode of episodes) {
    await client.query(
      `insert into episode (
         metadata_source, external_id, media_item_id,
         season_number, episode_number, title, overview, air_date, runtime, still_path
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (metadata_source, external_id, season_number, episode_number)
       do update set
         title = excluded.title,
         overview = excluded.overview,
         air_date = excluded.air_date,
         runtime = excluded.runtime,
         still_path = excluded.still_path,
         media_item_id = coalesce(excluded.media_item_id, episode.media_item_id)`,
      [
        identity.source,
        identity.externalId,
        mediaItemId,
        episode.seasonNumber,
        episode.episodeNumber,
        episode.title,
        episode.overview,
        episode.airDate,
        episode.runtime,
        episode.stillPath
      ]
    );
  }
}

async function loadCustomDirectoryRules(client: PoolClient) {
  const result = await client.query<{ value_json: unknown }>(
    "select value_json from app_setting where key = 'customDirectoryRules'"
  );
  const stored = result.rows[0]?.value_json;
  return parseCustomDirectoryRules(
    typeof stored === "string" && stored.trim()
      ? stored
      : DEFAULT_CUSTOM_DIRECTORY_RULES
  );
}
