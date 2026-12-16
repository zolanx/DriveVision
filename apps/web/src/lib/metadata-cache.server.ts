import "server-only";
import {
  AppError,
  computeMetadataDetailExpiresAt,
  resolveRestrictedStatus,
  type MetadataEpisode,
  type MetadataMediaDetail,
  type MediaType,
  type RestrictedRatingScope
} from "@drivevision/core";
import { query, queryOne } from "./db.server";
import {
  createMetadataRuntime,
  resolveMetadataIdentity,
  resolveMetadataProviderConfig
} from "./metadata.server";
import type { AppSettings } from "./settings.server";

export type MetadataCacheSource = "provider" | "cache" | "stale-cache";

export interface CachedMetadataDetail {
  data: MetadataMediaDetail;
  source: MetadataCacheSource;
  fetchedAt: Date;
}

export interface CachedMetadataSeason {
  data: MetadataEpisode[];
  source: MetadataCacheSource;
  fetchedAt: Date;
}

interface CacheRow {
  payload: unknown;
  fetched_at: Date;
  expires_at: Date;
}

export function effectiveMetadataCacheTtlHours(
  settings: AppSettings,
  source: string
): number {
  const config = resolveMetadataProviderConfig(settings, source);
  if (
    typeof config.cacheTtlHours !== "number" ||
    !Number.isFinite(config.cacheTtlHours)
  ) {
    return 0;
  }
  return Math.max(0, Math.min(168, Math.floor(config.cacheTtlHours)));
}

export async function getCachedMetadataDetail(
  settings: AppSettings,
  mediaType: MediaType,
  externalId: string,
  options: { source: string; force?: boolean }
): Promise<CachedMetadataDetail> {
  const identity = resolveMetadataIdentity(settings, {
    mediaType,
    metadataSource: options.source,
    externalId
  });
  const key = cacheKey(settings, identity.source, "detail", mediaType, identity.externalId);
  const ttlHours = effectiveMetadataCacheTtlHours(settings, identity.source);
  if (!options.force && ttlHours > 0) {
    const cached = await readCache<CachedMetadataDetail["data"]>(key, false);
    if (cached) {
      return {
        ...cached,
        data: applyRestrictedRatingScope(cached.data, settings.restrictedRatingScope),
        source: "cache"
      };
    }
  }

  try {
    const runtime = createMetadataRuntime(settings, identity.source);
    if (!runtime.client.detail) {
      throw new AppError(
        "PROVIDER_NOT_SUPPORTED",
        `${runtime.manifest.name}暂不支持作品详情。`
      );
    }
    const data = await runtime.client.detail(mediaType, identity.externalId);
    const fetchedAt = new Date();
    if (ttlHours > 0) {
      await writeCache({
        key,
        identity,
        seasonNumber: null,
        payload: data,
        fetchedAt,
        expiresAt: computeMetadataDetailExpiresAt({
          mediaType: data.mediaType,
          fetchedAt,
          ttlHours,
          nextEpisodeAirDate: data.nextEpisodeToAir?.airDate ?? null
        })
      });
    }
    return {
      data: applyRestrictedRatingScope(data, settings.restrictedRatingScope),
      source: "provider",
      fetchedAt
    };
  } catch (error) {
    if (ttlHours > 0) {
      const stale = await readCache<CachedMetadataDetail["data"]>(key, true);
      if (stale) {
        return {
          ...stale,
          data: applyRestrictedRatingScope(
            stale.data,
            settings.restrictedRatingScope
          ),
          source: "stale-cache"
        };
      }
    }
    throw error;
  }
}

export async function getCachedMetadataSeason(
  settings: AppSettings,
  externalId: string,
  seasonNumber: number,
  options: { source: string; force?: boolean }
): Promise<CachedMetadataSeason> {
  const identity = resolveMetadataIdentity(settings, {
    mediaType: "tv",
    metadataSource: options.source,
    externalId
  });
  const key = cacheKey(
    settings,
    identity.source,
    "season",
    "tv",
    identity.externalId,
    seasonNumber
  );
  const ttlHours = effectiveMetadataCacheTtlHours(settings, identity.source);
  if (!options.force && ttlHours > 0) {
    const cached = await readCache<CachedMetadataSeason["data"]>(key, false);
    if (cached) {
      return { ...cached, source: "cache" };
    }
  }

  try {
    const runtime = createMetadataRuntime(settings, identity.source);
    if (!runtime.client.season) {
      throw new AppError(
        "PROVIDER_NOT_SUPPORTED",
        `${runtime.manifest.name}暂不支持季集数据。`
      );
    }
    const data = await runtime.client.season(identity.externalId, seasonNumber);
    const fetchedAt = new Date();
    if (ttlHours > 0) {
      await writeCache({
        key,
        identity,
        seasonNumber,
        payload: data,
        fetchedAt,
        expiresAt: new Date(fetchedAt.getTime() + ttlHours * 60 * 60 * 1_000)
      });
    }
    return { data, source: "provider", fetchedAt };
  } catch (error) {
    if (ttlHours > 0) {
      const stale = await readCache<CachedMetadataSeason["data"]>(key, true);
      if (stale) {
        return { ...stale, source: "stale-cache" };
      }
    }
    throw error;
  }
}

export async function clearMetadataCache(): Promise<number> {
  const result = await query("delete from metadata_cache");
  return result.rowCount ?? 0;
}

function cacheKey(
  settings: AppSettings,
  source: string,
  kind: "detail" | "season",
  mediaType: MediaType,
  externalId: string,
  seasonNumber?: number
): string {
  return JSON.stringify([
    source,
    settings.metadataProviderConfigs[source] ?? {},
    kind,
    mediaType,
    externalId,
    seasonNumber ?? null
  ]);
}

async function readCache<T>(
  key: string,
  allowExpired: boolean
): Promise<{ data: T; fetchedAt: Date } | null> {
  const row = await queryOne<CacheRow>(
    `select payload, fetched_at, expires_at
     from metadata_cache
     where cache_key = $1
       and ($2::boolean or expires_at > now())`,
    [key, allowExpired]
  );
  if (!row) {
    return null;
  }
  return {
    data: row.payload as T,
    fetchedAt: row.fetched_at
  };
}

function applyRestrictedRatingScope(
  detail: MetadataMediaDetail,
  scope: RestrictedRatingScope
): MetadataMediaDetail {
  return {
    ...detail,
    restricted: resolveRestrictedStatus({
      certifications: detail.certifications,
      countries: detail.countries,
      scope,
      fallback: detail.restricted
    })
  };
}

async function writeCache(input: {
  key: string;
  identity: {
    source: string;
    mediaType: MediaType;
    externalId: string;
  };
  seasonNumber: number | null;
  payload: unknown;
  fetchedAt: Date;
  expiresAt: Date;
}): Promise<void> {
  await query(
    `insert into metadata_cache (
       cache_key, metadata_source, media_type, external_id,
       season_number, payload, fetched_at, expires_at
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     on conflict (cache_key) do update set
       metadata_source = excluded.metadata_source,
       media_type = excluded.media_type,
       external_id = excluded.external_id,
       season_number = excluded.season_number,
       payload = excluded.payload,
       fetched_at = excluded.fetched_at,
       expires_at = excluded.expires_at`,
    [
      input.key,
      input.identity.source,
      input.identity.mediaType,
      input.identity.externalId,
      input.seasonNumber,
      JSON.stringify(input.payload),
      input.fetchedAt,
      input.expiresAt
    ]
  );
}
