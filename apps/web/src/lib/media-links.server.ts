import "server-only";
import {
  AppError,
  isAppError,
  metadataIdentityKey,
  normalizeSeasonMappings,
  stripSeasonQualifier,
  type CanonicalSeasonMapping,
  type MediaLinkStatus,
  type MediaType
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { writeAuditLog } from "./audit.server";
import { query, queryOne, withTransaction } from "./db.server";
import { getCachedMetadataDetail } from "./metadata-cache.server";
import { createMetadataRuntime } from "./metadata.server";
import { mergeLinkedMediaLibrary } from "./library-merge.server";
import type { AppSettings } from "./settings.server";

const DEFAULT_RESOLVE_TIMEOUT_MS = 10_000;

export interface CrossSourceIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export interface CanonicalIdentity {
  metadataSource: "tmdb";
  mediaType: MediaType;
  externalId: string;
}

export interface StoredMediaLink {
  id: number;
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
  canonicalMetadataSource: string | null;
  canonicalExternalId: string | null;
  canonicalMediaItemId: number | null;
  linkStatus: MediaLinkStatus;
  matchMethod:
    | "tmdb_id"
    | "title_year"
    | "manual_rematch"
    | "migration"
    | null;
  seasonMappings: CanonicalSeasonMapping[];
}

export interface MediaIdentityResolution {
  requestIdentity: CrossSourceIdentity;
  canonicalIdentity: CanonicalIdentity | null;
  linkId: number | null;
  linkStatus: MediaLinkStatus;
  isCanonical: boolean;
  seasonMappings: CanonicalSeasonMapping[];
  matchMethod: StoredMediaLink["matchMethod"];
}

export interface MediaLinkConflict {
  id: number;
  mediaExternalLinkId: number | null;
  kind: "season_mapping" | "subscription_settings" | "legacy_merge";
  status: "open" | "resolved";
  detail: Record<string, unknown>;
  resolution: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
  sourceIdentity: CrossSourceIdentity | null;
  canonicalIdentity: CanonicalIdentity | null;
}

interface LinkRow {
  id: number;
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
  canonical_metadata_source: string | null;
  canonical_external_id: string | null;
  canonical_media_item_id: number | null;
  link_status: MediaLinkStatus;
  match_method: StoredMediaLink["matchMethod"];
}

export interface ResolveMediaIdentityOptions {
  lookup?: boolean;
  persist?: boolean;
  strict?: boolean;
  onlyIfCounterpart?: boolean;
  matchMethod?: StoredMediaLink["matchMethod"];
  timeoutMs?: number;
}

export function mediaLinkIdentityKey(identity: CrossSourceIdentity): string {
  return metadataIdentityKey({
    source: identity.metadataSource,
    mediaType: identity.mediaType,
    externalId: identity.externalId
  });
}

export async function resolveMediaIdentity(
  settings: AppSettings,
  identity: CrossSourceIdentity,
  options: ResolveMediaIdentityOptions = {}
): Promise<MediaIdentityResolution> {
  if (identity.metadataSource === "tmdb") {
    return {
      requestIdentity: identity,
      canonicalIdentity: {
        metadataSource: "tmdb",
        mediaType: identity.mediaType,
        externalId: identity.externalId
      },
      linkId: null,
      linkStatus: "linked",
      isCanonical: true,
      seasonMappings: [],
      matchMethod: null
    };
  }

  const stored = await getStoredMediaLink(identity);
  if (stored?.linkStatus === "linked" && stored.canonicalExternalId) {
    return fromStoredLink(identity, stored);
  }
  if (stored?.linkStatus === "conflict" || !options.lookup) {
    return {
      requestIdentity: identity,
      canonicalIdentity: null,
      linkId: stored?.id ?? null,
      linkStatus: stored?.linkStatus ?? "unlinked",
      isCanonical: false,
      seasonMappings: stored?.seasonMappings ?? [],
      matchMethod: stored?.matchMethod ?? null
    };
  }

  try {
    const runtime = createMetadataRuntime(settings, identity.metadataSource);
    if (!runtime.client.resolveCanonical) {
      if (options.strict) {
        throw new AppError(
          "VALIDATION_ERROR",
          `${runtime.manifest.name}不支持解析 TMDB 规范作品。`
        );
      }
      return unlinkedResolution(identity, stored);
    }
    const resolved = await withTimeout(
      runtime.client.resolveCanonical({
        mediaType: identity.mediaType,
        externalId: identity.externalId
      }),
      options.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS
    );
    if (
      resolved.canonicalSource !== "tmdb" ||
      resolved.canonicalMediaType !== identity.mediaType ||
      !resolved.canonicalExternalId.trim()
    ) {
      throw new AppError(
        "VALIDATION_ERROR",
        "解析结果不是有效的 TMDB 规范作品。"
      );
    }
    const seasonMappings = normalizeSeasonMappings(resolved.seasonMappings);
    if (identity.mediaType === "tv" && seasonMappings.length === 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        "未能唯一确定来源季与 TMDB 季的映射。"
      );
    }
    const matchMethod =
      options.matchMethod ??
      resolved.matchMethod ??
      "title_year";
    const canonicalIdentity: CanonicalIdentity = {
      metadataSource: "tmdb",
      mediaType: identity.mediaType,
      externalId: resolved.canonicalExternalId.trim()
    };
    if (
      options.onlyIfCounterpart &&
      !(await hasCanonicalCounterpart(canonicalIdentity))
    ) {
      return {
        requestIdentity: identity,
        canonicalIdentity,
        linkId: null,
        linkStatus: "linked",
        isCanonical: false,
        seasonMappings,
        matchMethod
      };
    }
    if (options.persist === false) {
      return {
        requestIdentity: identity,
        canonicalIdentity,
        linkId: stored?.id ?? null,
        linkStatus: "linked",
        isCanonical: false,
        seasonMappings,
        matchMethod
      };
    }
    const persisted = await persistResolvedLink({
      identity,
      canonicalIdentity,
      seasonMappings,
      matchMethod
    });
    return fromStoredLink(identity, persisted);
  } catch (error) {
    if (options.strict) {
      if (isAppError(error)) {
        throw error;
      }
      throw new AppError(
        "METADATA_UPSTREAM_ERROR",
        `解析《${identity.externalId}》的 TMDB 关联失败。`,
        { cause: error }
      );
    }
    return unlinkedResolution(identity, stored);
  }
}

export async function resolveMediaIdentityForWrite(
  settings: AppSettings,
  identity: CrossSourceIdentity
): Promise<MediaIdentityResolution> {
  const resolution = await resolveMediaIdentity(settings, identity, {
    lookup: true,
    persist: true,
    strict: true
  });
  if (
    resolution.linkStatus !== "linked" ||
    !resolution.canonicalIdentity
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      `未能将《${identity.externalId}》唯一关联到 TMDB，无法创建规范订阅。`
    );
  }
  return resolution;
}

export async function getStoredMediaLink(
  identity: CrossSourceIdentity
): Promise<StoredMediaLink | null> {
  const map = await loadStoredMediaLinks([identity]);
  return map.get(mediaLinkIdentityKey(identity)) ?? null;
}

export async function loadStoredMediaLinks(
  identities: readonly CrossSourceIdentity[]
): Promise<Map<string, StoredMediaLink>> {
  const unique = new Map<string, CrossSourceIdentity>();
  for (const identity of identities) {
    if (identity.metadataSource === "tmdb") {
      continue;
    }
    unique.set(mediaLinkIdentityKey(identity), identity);
  }
  const rows = [...unique.values()];
  if (rows.length === 0) {
    return new Map();
  }
  const links = await query<LinkRow>(
    `with selected(metadata_source, media_type, external_id) as (
       select * from unnest($1::text[], $2::text[], $3::text[])
     )
     select l.id, l.metadata_source, l.media_type, l.external_id,
            l.canonical_metadata_source, l.canonical_external_id,
            l.canonical_media_item_id, l.link_status, l.match_method
     from media_external_link l
     join selected k
       on k.metadata_source = l.metadata_source
      and k.media_type = l.media_type
      and k.external_id = l.external_id`,
    [
      rows.map((row) => row.metadataSource),
      rows.map((row) => row.mediaType),
      rows.map((row) => row.externalId)
    ]
  );
  if (links.rows.length === 0) {
    return new Map();
  }
  const linkIds = links.rows.map((row) => row.id);
  const seasons = await query<{
    media_external_link_id: number;
    source_season_number: number;
    canonical_season_number: number;
  }>(
    `select media_external_link_id, source_season_number,
            canonical_season_number
     from media_season_link
     where media_external_link_id = any($1::bigint[])
     order by source_season_number, canonical_season_number`,
    [linkIds]
  );
  const mappingsByLink = new Map<number, CanonicalSeasonMapping[]>();
  for (const row of seasons.rows) {
    const mappings = mappingsByLink.get(row.media_external_link_id) ?? [];
    const existing = mappings.find(
      (mapping) => mapping.sourceSeasonNumber === row.source_season_number
    );
    if (existing) {
      existing.canonicalSeasonNumbers.push(row.canonical_season_number);
    } else {
      mappings.push({
        sourceSeasonNumber: row.source_season_number,
        canonicalSeasonNumbers: [row.canonical_season_number]
      });
    }
    mappingsByLink.set(row.media_external_link_id, mappings);
  }
  const map = new Map<string, StoredMediaLink>();
  for (const row of links.rows) {
    const link: StoredMediaLink = {
      id: row.id,
      metadataSource: row.metadata_source,
      mediaType: row.media_type,
      externalId: row.external_id,
      canonicalMetadataSource: row.canonical_metadata_source,
      canonicalExternalId: row.canonical_external_id,
      canonicalMediaItemId: row.canonical_media_item_id,
      linkStatus: row.link_status,
      matchMethod: row.match_method,
      seasonMappings: normalizeSeasonMappings(
        mappingsByLink.get(row.id) ?? []
      )
    };
    map.set(
      mediaLinkIdentityKey({
        metadataSource: row.metadata_source,
        mediaType: row.media_type,
        externalId: row.external_id
      }),
      link
    );
  }
  return map;
}

export async function hasCanonicalCounterpart(
  canonical: CanonicalIdentity
): Promise<boolean> {
  const row = await queryOne<{ exists: boolean }>(
    `select (
       exists (
         select 1 from subscription
         where metadata_source = $1 and media_type = $2
           and external_id = $3 and status in ('active', 'completed')
       )
       or exists (
         select 1 from media_item
         where metadata_source = $1 and media_type = $2 and external_id = $3
       )
     ) as exists`,
    [
      canonical.metadataSource,
      canonical.mediaType,
      canonical.externalId
    ]
  );
  return row?.exists === true;
}

export async function getOpenConflictsForWork(input: {
  canonicalIdentity: CanonicalIdentity | null;
  sourceIdentity: CrossSourceIdentity;
}): Promise<MediaLinkConflict[]> {
  const canonical = input.canonicalIdentity;
  const source = input.sourceIdentity;
  const result = await query<{
    id: number;
    media_external_link_id: number | null;
    kind: MediaLinkConflict["kind"];
    status: "open" | "resolved";
    detail: Record<string, unknown>;
    resolution: Record<string, unknown> | null;
    created_at: Date;
    resolved_at: Date | null;
    link_metadata_source: string | null;
    link_media_type: MediaType | null;
    link_external_id: string | null;
    link_canonical_source: string | null;
    link_canonical_external_id: string | null;
  }>(
    `select c.id, c.media_external_link_id, c.kind, c.status,
            c.detail, c.resolution, c.created_at, c.resolved_at,
            l.metadata_source as link_metadata_source,
            l.media_type as link_media_type,
            l.external_id as link_external_id,
            l.canonical_metadata_source as link_canonical_source,
            l.canonical_external_id as link_canonical_external_id
     from link_conflict c
     left join media_external_link l on l.id = c.media_external_link_id
     where c.status = 'open'
       and (
         (
           $1::text is not null
           and l.canonical_metadata_source = $1
           and l.media_type = $2
           and l.canonical_external_id = $3
         )
         or (
           l.metadata_source = $4
           and l.media_type = $5
           and l.external_id = $6
         )
       )
     order by c.created_at asc, c.id asc`,
    [
      canonical?.metadataSource ?? null,
      canonical?.mediaType ?? source.mediaType,
      canonical?.externalId ?? null,
      source.metadataSource,
      source.mediaType,
      source.externalId
    ]
  );
  return result.rows.map((row) => ({
    id: row.id,
    mediaExternalLinkId: row.media_external_link_id,
    kind: row.kind,
    status: row.status,
    detail: row.detail ?? {},
    resolution: row.resolution,
    createdAt: row.created_at.toISOString(),
    resolvedAt: row.resolved_at
      ? row.resolved_at.toISOString()
      : null,
    sourceIdentity:
      row.link_metadata_source &&
      row.link_media_type &&
      row.link_external_id
        ? {
            metadataSource: row.link_metadata_source,
            mediaType: row.link_media_type,
            externalId: row.link_external_id
          }
        : null,
    canonicalIdentity:
      row.link_canonical_source === "tmdb" &&
      row.link_canonical_external_id &&
      row.link_media_type
        ? {
            metadataSource: "tmdb",
            mediaType: row.link_media_type,
            externalId: row.link_canonical_external_id
          }
        : null
  }));
}

export async function getRematchOptions(
  settings: AppSettings,
  identity: CrossSourceIdentity,
  queryText?: string
): Promise<{
  linkStatus: MediaLinkStatus;
  canonicalExternalId: string | null;
  seasonMappings: CanonicalSeasonMapping[];
  sourceSeasons: Array<{
    seasonNumber: number;
    title: string;
    episodeCount: number;
    airDate: string | null;
  }>;
  candidates: Array<{
    externalId: string;
    title: string;
    originalTitle: string;
    year: number | null;
    posterUrl: string | null;
    seasons: Array<{
      seasonNumber: number;
      title: string;
      episodeCount: number;
      airDate: string | null;
    }>;
  }>;
}> {
  if (identity.metadataSource === "tmdb") {
    throw new AppError("VALIDATION_ERROR", "TMDB 作品已经是规范作品。");
  }
  const sourceRuntime = createMetadataRuntime(
    settings,
    identity.metadataSource
  );
  const tmdbRuntime = createMetadataRuntime(settings, "tmdb");
  if (!tmdbRuntime.client.search || !tmdbRuntime.client.detail) {
    throw new AppError(
      "PROVIDER_NOT_SUPPORTED",
      "TMDB 暂不支持搜索与详情。"
    );
  }
  const sourceDetail = (
    await getCachedMetadataDetail(
      settings,
      identity.mediaType,
      identity.externalId,
      { source: identity.metadataSource }
    )
  ).data;
  const stored = await getStoredMediaLink(identity);
  const titleQuery =
    queryText?.trim() ||
    stripSeasonQualifier(sourceDetail.title) ||
    stripSeasonQualifier(sourceDetail.originalTitle) ||
    sourceDetail.title.trim();
  const summaries = (
    await tmdbRuntime.client.search(titleQuery, 1)
  ).filter((item) => item.mediaType === identity.mediaType);
  const candidates: Array<{
    externalId: string;
    title: string;
    originalTitle: string;
    year: number | null;
    posterUrl: string | null;
    seasons: Array<{
      seasonNumber: number;
      title: string;
      episodeCount: number;
      airDate: string | null;
    }>;
  }> = [];
  for (const summary of summaries.slice(0, 8)) {
    try {
      const detail = await tmdbRuntime.client.detail(
        identity.mediaType,
        summary.externalId
      );
      candidates.push({
        externalId: summary.externalId,
        title: detail.title,
        originalTitle: detail.originalTitle,
        year: detail.year,
        posterUrl:
          tmdbRuntime.client.imageUrl?.(detail.posterPath, "small") ?? null,
        seasons: detail.seasons
          .filter(
            (season) =>
              season.seasonNumber > 0 && season.episodeCount > 0
          )
          .sort((left, right) => left.seasonNumber - right.seasonNumber)
          .map((season) => ({
            seasonNumber: season.seasonNumber,
            title: season.title,
            episodeCount: season.episodeCount,
            airDate: season.airDate
          }))
      });
    } catch {
      const posterUrl =
        tmdbRuntime.client.imageUrl?.(summary.posterPath, "small") ?? null;
      candidates.push({
        externalId: summary.externalId,
        title: summary.title,
        originalTitle: summary.originalTitle,
        year: summary.year,
        posterUrl,
        seasons: []
      });
    }
  }
  return {
    linkStatus: stored?.linkStatus ?? "unlinked",
    canonicalExternalId: stored?.canonicalExternalId ?? null,
    seasonMappings: stored?.seasonMappings ?? [],
    sourceSeasons: sourceDetail.seasons
      .filter((season) => season.seasonNumber > 0 || identity.mediaType === "movie")
      .map((season) => ({
        seasonNumber: season.seasonNumber,
        title: season.title,
        episodeCount: season.episodeCount,
        airDate: season.airDate
      })),
    candidates
  };
}

export async function rematchMediaIdentity(input: {
  settings: AppSettings;
  identity: CrossSourceIdentity;
  canonicalExternalId: string;
  seasonMappings: readonly CanonicalSeasonMapping[];
  actor: string;
}): Promise<MediaIdentityResolution> {
  if (input.identity.metadataSource === "tmdb") {
    throw new AppError("VALIDATION_ERROR", "TMDB 作品已经是规范作品。");
  }
  const tmdbRuntime = createMetadataRuntime(input.settings, "tmdb");
  const canonicalExternalId = input.canonicalExternalId.trim();
  if (!/^\d+$/.test(canonicalExternalId)) {
    throw new AppError("VALIDATION_ERROR", "TMDB ID 无效。");
  }
  const detail = await tmdbRuntime.client.detail!(
    input.identity.mediaType,
    canonicalExternalId
  );
  if (detail.mediaType !== input.identity.mediaType) {
    throw new AppError("VALIDATION_ERROR", "TMDB 候选媒体类型不一致。");
  }
  const mappings =
    input.identity.mediaType === "movie"
      ? []
      : normalizeSeasonMappings(input.seasonMappings);
  if (input.identity.mediaType === "movie" && input.seasonMappings.length > 0) {
    throw new AppError("VALIDATION_ERROR", "电影不能设置季映射。");
  }
  if (input.identity.mediaType === "tv" && mappings.length === 0) {
    throw new AppError("VALIDATION_ERROR", "请确认至少一个季映射。");
  }
  for (const mapping of mappings) {
    if (mapping.canonicalSeasonNumbers.length === 0) {
      throw new AppError("VALIDATION_ERROR", "来源季必须映射到 TMDB 季。");
    }
    for (const seasonNumber of mapping.canonicalSeasonNumbers) {
      const season = detail.seasons.find(
        (item) => item.seasonNumber === seasonNumber
      );
      if (!season || season.episodeCount <= 0) {
        throw new AppError(
          "VALIDATION_ERROR",
          `TMDB 第 ${seasonNumber} 季不存在或没有有效集数。`
        );
      }
    }
  }
  const canonicalIdentity: CanonicalIdentity = {
    metadataSource: "tmdb",
    mediaType: input.identity.mediaType,
    externalId: canonicalExternalId
  };

  const link = await withTransaction(async (client) => {
    const before = await loadLinkWithMappings(client, input.identity);
    const mediaItem = await client.query<{ id: number }>(
      `select id from media_item
       where metadata_source = 'tmdb' and media_type = $1 and external_id = $2`,
      [input.identity.mediaType, canonicalExternalId]
    );
    const result = await client.query<LinkRow>(
      `insert into media_external_link (
         metadata_source, media_type, external_id,
         canonical_metadata_source, canonical_external_id,
         canonical_media_item_id, link_status, match_method
       ) values ($1, $2, $3, 'tmdb', $4, $5, 'linked', 'manual_rematch')
       on conflict (metadata_source, media_type, external_id) do update set
         canonical_metadata_source = excluded.canonical_metadata_source,
         canonical_external_id = excluded.canonical_external_id,
         canonical_media_item_id = excluded.canonical_media_item_id,
         link_status = case
           when media_external_link.link_status = 'conflict' then 'conflict'
           else 'linked'
         end,
         match_method = 'manual_rematch'
       returning id, metadata_source, media_type, external_id,
                 canonical_metadata_source, canonical_external_id,
                 canonical_media_item_id, link_status, match_method`,
      [
        input.identity.metadataSource,
        input.identity.mediaType,
        input.identity.externalId,
        canonicalExternalId,
        mediaItem.rows[0]?.id ?? null
      ]
    );
    const linkRow = result.rows[0];
    if (!linkRow) {
      throw new AppError("INTERNAL_ERROR", "保存来源别名失败。");
    }
    await client.query(
      "delete from media_season_link where media_external_link_id = $1",
      [linkRow.id]
    );
    for (const mapping of mappings) {
      for (const seasonNumber of mapping.canonicalSeasonNumbers) {
        await client.query(
          `insert into media_season_link (
             media_external_link_id, source_season_number,
             canonical_season_number
           ) values ($1, $2, $3)`,
          [
            linkRow.id,
            mapping.sourceSeasonNumber,
            seasonNumber
          ]
        );
      }
    }
    linkRow.link_status = await syncLinkStatusAfterConflictChange(
      client,
      linkRow.id
    );
    await writeAuditLog(client, {
      entityType: "media_external_link",
      entityId: linkRow.id,
      action: "rematch",
      actor: input.actor,
      detail: {
        requestIdentity: input.identity,
        before: before
          ? {
              linkStatus: before.linkStatus,
              canonicalExternalId: before.canonicalExternalId,
              seasonMappings: before.seasonMappings
            }
          : null,
        after: {
          linkStatus: "linked",
          canonicalExternalId,
          seasonMappings: mappings
        }
      }
    });
    return {
      id: linkRow.id,
      metadataSource: linkRow.metadata_source,
      mediaType: linkRow.media_type,
      externalId: linkRow.external_id,
      canonicalMetadataSource: linkRow.canonical_metadata_source,
      canonicalExternalId: linkRow.canonical_external_id,
      canonicalMediaItemId: linkRow.canonical_media_item_id,
      linkStatus: linkRow.link_status,
      matchMethod: linkRow.match_method,
      seasonMappings: mappings
    } satisfies StoredMediaLink;
  });
  return fromStoredLink(input.identity, link);
}

export async function resolveLinkConflict(input: {
  conflictId: number;
  resolution:
    | {
        targetCloudAccountId: number | null;
        driveOrder: unknown;
      }
    | { action: "retry" | "dismiss" };
  actor: string;
}): Promise<MediaLinkConflict> {
  const conflict = await loadConflictById(input.conflictId);
  if (!conflict) {
    throw new AppError("NOT_FOUND", "关联冲突不存在。");
  }
  if (conflict.status !== "open") {
    throw new AppError("VALIDATION_ERROR", "关联冲突已处理。");
  }

  if (conflict.kind === "subscription_settings") {
    if ("action" in input.resolution) {
      throw new AppError("VALIDATION_ERROR", "请选择要保留的订阅设置。");
    }
    const resolution = input.resolution;
    const targetCloudAccountId =
      resolution.targetCloudAccountId === null
        ? null
        : Number(resolution.targetCloudAccountId);
    if (
      targetCloudAccountId !== null &&
      (!Number.isSafeInteger(targetCloudAccountId) ||
        targetCloudAccountId <= 0)
    ) {
      throw new AppError("VALIDATION_ERROR", "目标网盘账号无效。");
    }
    if (targetCloudAccountId !== null) {
      const account = await queryOne<{ id: number }>(
        "select id from cloud_account where id = $1",
        [targetCloudAccountId]
      );
      if (!account) {
        throw new AppError("VALIDATION_ERROR", "目标网盘账号不存在。");
      }
    }
    const state = await withTransaction(async (client) => {
      const detail = conflict.detail as {
        canonicalSubscriptionId?: number;
        canonicalSubscriptionIds?: unknown;
        sourceSubscriptionId?: number;
        sourceSubscriptionIds?: unknown;
      };
      const canonicalSubscriptionIds = positiveIntegerIds(
        detail.canonicalSubscriptionIds,
        detail.canonicalSubscriptionId
      );
      const sourceSubscriptionIds = positiveIntegerIds(
        detail.sourceSubscriptionIds,
        detail.sourceSubscriptionId
      );
      if (
        canonicalSubscriptionIds.length === 0 ||
        sourceSubscriptionIds.length === 0
      ) {
        throw new AppError("INTERNAL_ERROR", "订阅设置冲突数据不完整。");
      }
      const canonicalSub = await client.query<{ id: number }>(
        "select id from subscription where id = any($1::bigint[]) for update",
        [canonicalSubscriptionIds]
      );
      if (canonicalSub.rows.length !== canonicalSubscriptionIds.length) {
        throw new AppError(
          "VALIDATION_ERROR",
          "规范订阅已不存在，请刷新页面。"
        );
      }
      await client.query(
        `update subscription
         set target_cloud_account_id = $1,
             drive_order = $2::jsonb
         where id = any($3::bigint[])`,
        [
          targetCloudAccountId,
          resolution.driveOrder === null ||
          resolution.driveOrder === undefined
            ? null
            : JSON.stringify(resolution.driveOrder),
          canonicalSubscriptionIds
        ]
      );
      const sourceSub = await client.query<{ id: number }>(
        "select id from subscription where id = any($1::bigint[]) for update",
        [sourceSubscriptionIds]
      );
      for (const sourceSubscriptionId of sourceSub.rows.map((row) => row.id)) {
        for (const canonicalSubscriptionId of canonicalSubscriptionIds) {
          await moveSubscriptionSources(
            client,
            sourceSubscriptionId,
            canonicalSubscriptionId
          );
        }
        await moveSubscriptionTasks(
          client,
          sourceSubscriptionId,
          canonicalSubscriptionIds[0]!
        );
        await client.query(
          "delete from subscription where id = $1",
          [sourceSubscriptionId]
        );
      }
      await client.query(
        `update link_conflict
         set status = 'resolved',
             resolution = $1::jsonb,
             resolved_at = now()
         where id = $2`,
        [
          JSON.stringify({
            targetCloudAccountId,
            driveOrder: resolution.driveOrder ?? null
          }),
          conflict.id
        ]
      );
      await writeAuditLog(client, {
        entityType: "subscription",
        entityId: canonicalSubscriptionIds[0]!,
        action: "resolve_conflict",
        actor: input.actor,
        detail: {
          conflictId: conflict.id,
          kind: conflict.kind,
          canonicalSubscriptionIds,
          sourceSubscriptionIds,
          resolution: input.resolution
        }
      });
      const linkStatus = conflict.mediaExternalLinkId
        ? await syncLinkStatusAfterConflictChange(
            client,
            conflict.mediaExternalLinkId
          )
        : null;
      return { linkStatus };
    });
    if (
      conflict.mediaExternalLinkId &&
      state.linkStatus === "linked"
    ) {
      const settings = await getSettingsForLinks();
      await mergeLinkedMediaLibrary({
        settings,
        linkId: conflict.mediaExternalLinkId,
        actor: input.actor
      });
    }
    return (await loadConflictById(conflict.id))!;
  }

  if (!("action" in input.resolution)) {
    throw new AppError("VALIDATION_ERROR", "请选择处理方式。");
  }
  if (input.resolution.action === "dismiss") {
    await withTransaction(async (client) => {
      await client.query(
        `update link_conflict
         set status = 'resolved',
             resolution = $1::jsonb,
             resolved_at = now()
         where id = $2`,
        [JSON.stringify({ action: "dismiss" }), conflict.id]
      );
      const linkStatus = conflict.mediaExternalLinkId
        ? await syncLinkStatusAfterConflictChange(
            client,
            conflict.mediaExternalLinkId
          )
        : null;
      await writeAuditLog(client, {
        entityType: "link_conflict",
        entityId: conflict.id,
        action: "resolve_conflict",
        actor: input.actor,
        detail: {
          conflictId: conflict.id,
          kind: conflict.kind,
          resolution: { action: "dismiss" },
          linkStatus
        }
      });
    });
    return (await loadConflictById(conflict.id))!;
  }

  if (!conflict.mediaExternalLinkId) {
    throw new AppError("VALIDATION_ERROR", "该冲突没有可重试的媒体库关联。");
  }
  const settings = await getSettingsForLinks();
  const merge = await mergeLinkedMediaLibrary({
    settings,
    linkId: conflict.mediaExternalLinkId,
    actor: input.actor,
    options: { allowConflictLink: true }
  });
  if (merge.status === "conflict") {
    throw new AppError(
      "VALIDATION_ERROR",
      "季映射仍无法安全合并，请先重新匹配季映射。"
    );
  }
  if (
    merge.status === "skipped" ||
    (merge.status === "noop" &&
      merge.reason !== "no_source_item" &&
      merge.reason !== "source_item_removed")
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      merge.reason === "subscription_settings_conflict"
        ? "请先处理订阅设置冲突。"
        : "媒体库仍无法安全合并，请先重新匹配季映射。"
    );
  }
  await withTransaction(async (client) => {
    await client.query(
      `update link_conflict
       set status = 'resolved',
           resolution = $1::jsonb,
           resolved_at = now()
       where id = $2`,
      [
        JSON.stringify({
          action: "retry",
          mergeStatus: merge.status
        }),
        conflict.id
      ]
    );
    const linkStatus = await syncLinkStatusAfterConflictChange(
      client,
      conflict.mediaExternalLinkId!
    );
    await writeAuditLog(client, {
      entityType: "link_conflict",
      entityId: conflict.id,
      action: "resolve_conflict",
      actor: input.actor,
      detail: {
        conflictId: conflict.id,
        kind: conflict.kind,
        resolution: { action: "retry" },
        merge,
        linkStatus
      }
    });
  });
  return (await loadConflictById(conflict.id))!;
}

async function persistResolvedLink(input: {
  identity: CrossSourceIdentity;
  canonicalIdentity: CanonicalIdentity;
  seasonMappings: CanonicalSeasonMapping[];
  matchMethod: NonNullable<StoredMediaLink["matchMethod"]>;
}): Promise<StoredMediaLink> {
  return withTransaction(async (client) => {
    const mediaItem = await client.query<{ id: number }>(
      `select id from media_item
       where metadata_source = $1 and media_type = $2 and external_id = $3`,
      [
        input.canonicalIdentity.metadataSource,
        input.canonicalIdentity.mediaType,
        input.canonicalIdentity.externalId
      ]
    );
    const result = await client.query<LinkRow>(
      `insert into media_external_link (
         metadata_source, media_type, external_id,
         canonical_metadata_source, canonical_external_id,
         canonical_media_item_id, link_status, match_method
       ) values ($1, $2, $3, $4, $5, $6, 'linked', $7)
       on conflict (metadata_source, media_type, external_id) do update set
         canonical_metadata_source = excluded.canonical_metadata_source,
         canonical_external_id = excluded.canonical_external_id,
         canonical_media_item_id = excluded.canonical_media_item_id,
         link_status = 'linked',
         match_method = excluded.match_method
       where media_external_link.link_status <> 'conflict'
       returning id, metadata_source, media_type, external_id,
                 canonical_metadata_source, canonical_external_id,
                 canonical_media_item_id, link_status, match_method`,
      [
        input.identity.metadataSource,
        input.identity.mediaType,
        input.identity.externalId,
        input.canonicalIdentity.metadataSource,
        input.canonicalIdentity.externalId,
        mediaItem.rows[0]?.id ?? null,
        input.matchMethod
      ]
    );
    let linkRow = result.rows[0];
    if (!linkRow) {
      const current = await loadLinkWithMappings(client, input.identity);
      if (!current) {
        throw new AppError("INTERNAL_ERROR", "保存来源别名失败。");
      }
      return current;
    }
    await client.query(
      "delete from media_season_link where media_external_link_id = $1",
      [linkRow.id]
    );
    for (const mapping of input.seasonMappings) {
      for (const seasonNumber of mapping.canonicalSeasonNumbers) {
        await client.query(
          `insert into media_season_link (
             media_external_link_id, source_season_number,
             canonical_season_number
           ) values ($1, $2, $3)`,
          [
            linkRow.id,
            mapping.sourceSeasonNumber,
            seasonNumber
          ]
        );
      }
    }
    return {
      id: linkRow.id,
      metadataSource: linkRow.metadata_source,
      mediaType: linkRow.media_type,
      externalId: linkRow.external_id,
      canonicalMetadataSource: linkRow.canonical_metadata_source,
      canonicalExternalId: linkRow.canonical_external_id,
      canonicalMediaItemId: linkRow.canonical_media_item_id,
      linkStatus: linkRow.link_status,
      matchMethod: linkRow.match_method,
      seasonMappings: input.seasonMappings
    } satisfies StoredMediaLink;
  });
}

async function loadLinkWithMappings(
  client: PoolClient,
  identity: CrossSourceIdentity
): Promise<StoredMediaLink | null> {
  const link = await client.query<LinkRow>(
    `select id, metadata_source, media_type, external_id,
            canonical_metadata_source, canonical_external_id,
            canonical_media_item_id, link_status, match_method
     from media_external_link
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [identity.metadataSource, identity.mediaType, identity.externalId]
  );
  const row = link.rows[0];
  if (!row) {
    return null;
  }
  const seasons = await client.query<{
    source_season_number: number;
    canonical_season_number: number;
  }>(
    `select source_season_number, canonical_season_number
     from media_season_link
     where media_external_link_id = $1
     order by source_season_number, canonical_season_number`,
    [row.id]
  );
  const grouping = new Map<number, number[]>();
  for (const season of seasons.rows) {
    const values = grouping.get(season.source_season_number) ?? [];
    values.push(season.canonical_season_number);
    grouping.set(season.source_season_number, values);
  }
  return {
    id: row.id,
    metadataSource: row.metadata_source,
    mediaType: row.media_type,
    externalId: row.external_id,
    canonicalMetadataSource: row.canonical_metadata_source,
    canonicalExternalId: row.canonical_external_id,
    canonicalMediaItemId: row.canonical_media_item_id,
    linkStatus: row.link_status,
    matchMethod: row.match_method,
    seasonMappings: [...grouping.entries()].map(
      ([sourceSeasonNumber, canonicalSeasonNumbers]) => ({
        sourceSeasonNumber,
        canonicalSeasonNumbers: canonicalSeasonNumbers.sort(
          (left, right) => left - right
        )
      })
    )
  };
}

async function loadConflictById(
  conflictId: number
): Promise<MediaLinkConflict | null> {
  const result = await query<{
    id: number;
    media_external_link_id: number | null;
    kind: MediaLinkConflict["kind"];
    status: "open" | "resolved";
    detail: Record<string, unknown>;
    resolution: Record<string, unknown> | null;
    created_at: Date;
    resolved_at: Date | null;
    link_metadata_source: string | null;
    link_media_type: MediaType | null;
    link_external_id: string | null;
    link_canonical_source: string | null;
    link_canonical_external_id: string | null;
  }>(
    `select c.id, c.media_external_link_id, c.kind, c.status,
            c.detail, c.resolution, c.created_at, c.resolved_at,
            l.metadata_source as link_metadata_source,
            l.media_type as link_media_type,
            l.external_id as link_external_id,
            l.canonical_metadata_source as link_canonical_source,
            l.canonical_external_id as link_canonical_external_id
     from link_conflict c
     left join media_external_link l on l.id = c.media_external_link_id
     where c.id = $1`,
    [conflictId]
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    mediaExternalLinkId: row.media_external_link_id,
    kind: row.kind,
    status: row.status,
    detail: row.detail ?? {},
    resolution: row.resolution,
    createdAt: row.created_at.toISOString(),
    resolvedAt: row.resolved_at
      ? row.resolved_at.toISOString()
      : null,
    sourceIdentity:
      row.link_metadata_source &&
      row.link_media_type &&
      row.link_external_id
        ? {
            metadataSource: row.link_metadata_source,
            mediaType: row.link_media_type,
            externalId: row.link_external_id
          }
        : null,
    canonicalIdentity:
      row.link_canonical_source === "tmdb" &&
      row.link_media_type &&
      row.link_canonical_external_id
        ? {
            metadataSource: "tmdb",
            mediaType: row.link_media_type,
            externalId: row.link_canonical_external_id
          }
        : null
  };
}

export async function moveSubscriptionSources(
  client: PoolClient,
  fromSubscriptionId: number,
  toSubscriptionId: number
): Promise<void> {
  await client.query(
    `insert into subscription_source (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number, subscriber_source, subscriber_name, created_at
     )
     select $1, metadata_source, media_type, external_id,
            season_number, subscriber_source, subscriber_name, created_at
     from subscription
     where id = $2
     on conflict (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number
     ) do nothing`,
    [toSubscriptionId, fromSubscriptionId]
  );
  await client.query(
    `insert into subscription_source (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number, subscriber_source, subscriber_name, created_at
     )
     select $1, metadata_source, media_type, external_id,
            source_season_number, subscriber_source, subscriber_name, created_at
     from subscription_source
     where subscription_id = $2
     on conflict (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number
     ) do nothing`,
    [toSubscriptionId, fromSubscriptionId]
  );
}

export async function moveSubscriptionTasks(
  client: PoolClient,
  fromSubscriptionId: number,
  toSubscriptionId: number
): Promise<void> {
  await client.query(
    `update inspection_task task
     set subscription_id = $1
     where task.subscription_id = $2
       and not exists (
         select 1 from inspection_task kept
         where kept.run_id = task.run_id
           and kept.subscription_id = $1
       )`,
    [toSubscriptionId, fromSubscriptionId]
  );
  await client.query(
    "delete from inspection_task where subscription_id = $1",
    [fromSubscriptionId]
  );
}

async function syncLinkStatusAfterConflictChange(
  client: PoolClient,
  linkId: number
): Promise<MediaLinkStatus> {
  const link = await client.query<{
    canonical_metadata_source: string | null;
    canonical_external_id: string | null;
  }>(
    `select canonical_metadata_source, canonical_external_id
     from media_external_link
     where id = $1
     for update`,
    [linkId]
  );
  const row = link.rows[0];
  if (!row) {
    return "unlinked";
  }
  const openConflicts = await client.query<{ count: number }>(
    `select count(*)::int as count
     from link_conflict
     where media_external_link_id = $1 and status = 'open'`,
    [linkId]
  );
  const linkStatus: MediaLinkStatus =
    (openConflicts.rows[0]?.count ?? 0) > 0
      ? "conflict"
      : row.canonical_metadata_source === "tmdb" &&
          row.canonical_external_id
        ? "linked"
        : "unlinked";
  await client.query(
    `update media_external_link
     set link_status = $1
     where id = $2 and link_status is distinct from $1`,
    [linkStatus, linkId]
  );
  return linkStatus;
}

function positiveIntegerIds(
  value: unknown,
  fallback: unknown
): number[] {
  const raw = Array.isArray(value)
    ? value
    : fallback === undefined || fallback === null
      ? []
      : [fallback];
  return [
    ...new Set(
      raw
        .map((item) => Number(item))
        .filter((item) => Number.isSafeInteger(item) && item > 0)
    )
  ];
}

function fromStoredLink(
  identity: CrossSourceIdentity,
  link: StoredMediaLink
): MediaIdentityResolution {
  const canonicalIdentity: CanonicalIdentity | null =
    link.linkStatus === "linked" &&
    link.canonicalMetadataSource === "tmdb" &&
    link.canonicalExternalId
      ? {
          metadataSource: "tmdb",
          mediaType: link.mediaType,
          externalId: link.canonicalExternalId
        }
      : null;
  return {
    requestIdentity: identity,
    canonicalIdentity,
    linkId: link.id,
    linkStatus: link.linkStatus,
    isCanonical: false,
    seasonMappings: link.seasonMappings,
    matchMethod: link.matchMethod
  };
}

function unlinkedResolution(
  identity: CrossSourceIdentity,
  stored: StoredMediaLink | null
): MediaIdentityResolution {
  return {
    requestIdentity: identity,
    canonicalIdentity: null,
    linkId: stored?.id ?? null,
    linkStatus: stored?.linkStatus ?? "unlinked",
    isCanonical: false,
    seasonMappings: stored?.seasonMappings ?? [],
    matchMethod: stored?.matchMethod ?? null
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new AppError(
            "METADATA_UPSTREAM_ERROR",
            "TMDB 关联解析超时，请稍后重试。"
          )
        );
      }, timeoutMs);
    })
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

async function getSettingsForLinks(): Promise<AppSettings> {
  const { getSettings } = await import("./settings.server");
  return getSettings();
}
