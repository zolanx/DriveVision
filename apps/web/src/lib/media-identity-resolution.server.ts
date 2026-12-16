import "server-only";
import {
  AppError,
  isAppError,
  metadataIdentityKey,
  normalizeSeasonMappings,
  type CanonicalSeasonMapping,
  type MediaLinkStatus,
  type MediaType
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { query, queryOne, withTransaction } from "./db.server";
import {
  createMediaIdentityResolver,
  createMetadataRuntime
} from "./metadata.server";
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

export interface LinkRow {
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
    if (!runtime.client.detail) {
      if (options.strict) {
        throw new AppError(
          "VALIDATION_ERROR",
          `${runtime.manifest.name}不支持解析 TMDB 规范作品。`
        );
      }
      return unlinkedResolution(identity, stored);
    }
    const resolved = await withTimeout(
      createMediaIdentityResolver(settings).resolveCanonical({
        metadataSource: identity.metadataSource,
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
      (mapping) =>
        mapping.sourceSeasonNumber === row.source_season_number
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
    const linkRow = result.rows[0];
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
          [linkRow.id, mapping.sourceSeasonNumber, seasonNumber]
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

export async function loadLinkWithMappings(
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

export function fromStoredLink(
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
