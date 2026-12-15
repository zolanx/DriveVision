import "server-only";
import {
  aggregateSourceSubscribedSeasons,
  isFullyIngested,
  metadataIdentityKey,
  sourceSeasonsForCanonicalSeason,
  stripSeasonQualifier,
  type CanonicalSeasonMapping,
  type MediaLinkStatus,
  type MediaType,
  type MetadataMediaDetail,
  type SubscriptionCompletionMode,
  type SubscriptionStatus
} from "@drivevision/core";
import { query } from "./db.server";
import {
  loadStoredMediaLinks,
  resolveMediaIdentity,
  type CanonicalIdentity,
  type CrossSourceIdentity,
  type MediaIdentityResolution
} from "./media-links.server";
import type { AppSettings } from "./settings.server";

export interface SubscriptionStatusIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export interface SubscriptionStatusInput extends SubscriptionStatusIdentity {
  title?: string | null;
  originalTitle?: string | null;
  year?: number | null;
}

export interface CrossSourceSubscription {
  id: number;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber: number;
  sourceSeasonNumbers: number[];
  title: string;
  year: number | null;
  status: Exclude<SubscriptionStatus, "cancelled">;
  completionMode: SubscriptionCompletionMode;
  targetCloudAccountId: number | null;
  driveOrder: unknown;
  subscriberSource: string;
  subscriberName: string | null;
}

export interface CrossSourceStatus {
  identity: SubscriptionStatusIdentity;
  canonicalIdentity: CanonicalIdentity | null;
  linkStatus: MediaLinkStatus;
  isCanonical: boolean;
  seasonMappings: CanonicalSeasonMapping[];
  subscribed: boolean;
  subscribedSeasons: number[];
  fullyIngested: boolean;
  hasLibrary: boolean;
  openConflictCount: number;
  subscriptions: CrossSourceSubscription[];
}

interface DataIdentityRow {
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
}

interface SubscriptionDataRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  title: string;
  year: number | null;
  status: "active" | "completed" | "cancelled";
  completion_mode: SubscriptionCompletionMode;
  target_cloud_account_id: number | null;
  drive_order: unknown;
  subscriber_source: string;
  subscriber_name: string | null;
}

interface EpisodeDataRow {
  metadata_source: string;
  external_id: string;
  season_number: number;
  episode_number: number;
  air_date: string | null;
}

interface CoverageDataRow {
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  episode_number: number;
  state: "ingested" | "ahead";
}

interface MediaDataRow {
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  metadata_status: string;
  release_date: string | null;
  status: string;
}

interface CounterpartCandidate {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
}

export function subscriptionStatusKey(
  identity: Pick<
    SubscriptionStatusIdentity,
    "metadataSource" | "mediaType" | "externalId"
  >
): string {
  return metadataIdentityKey({
    source: identity.metadataSource,
    mediaType: identity.mediaType,
    externalId: identity.externalId
  });
}

export async function getCrossSourceStatusMap(
  settings: AppSettings,
  identities: readonly SubscriptionStatusInput[],
  options: { lookup?: boolean } = {}
): Promise<Map<string, CrossSourceStatus>> {
  const unique = new Map<string, SubscriptionStatusInput>();
  for (const identity of identities) {
    unique.set(subscriptionStatusKey(identity), identity);
  }
  const inputs = [...unique.values()];
  if (inputs.length === 0) {
    return new Map();
  }

  const storedLinks = await loadStoredMediaLinks(inputs);
  const resolutions = new Map<string, MediaIdentityResolution>();
  const pendingLookup: SubscriptionStatusInput[] = [];
  for (const input of inputs) {
    const key = subscriptionStatusKey(input);
    if (input.metadataSource === "tmdb") {
      resolutions.set(key, canonicalSelfResolution(input));
      continue;
    }
    const stored = storedLinks.get(key);
    if (stored?.linkStatus === "linked" && stored.canonicalExternalId) {
      resolutions.set(key, {
        requestIdentity: input,
        canonicalIdentity: {
          metadataSource: "tmdb",
          mediaType: input.mediaType,
          externalId: stored.canonicalExternalId
        },
        linkId: stored.id,
        linkStatus: "linked",
        isCanonical: false,
        seasonMappings: stored.seasonMappings,
        matchMethod: stored.matchMethod
      });
      continue;
    }
    if (stored?.linkStatus === "conflict") {
      resolutions.set(key, {
        requestIdentity: input,
        canonicalIdentity: null,
        linkId: stored.id,
        linkStatus: "conflict",
        isCanonical: false,
        seasonMappings: stored.seasonMappings,
        matchMethod: stored.matchMethod
      });
      continue;
    }
    pendingLookup.push(input);
  }

  if (options.lookup && pendingLookup.length > 0) {
    const counterparts = await loadCanonicalCounterparts();
    const eligible =
      counterparts.length > 0
        ? pendingLookup.filter((input) =>
            hasRoughCounterpart(input, counterparts)
          )
        : [];
    const resolvedLookups = await mapWithConcurrency(
      eligible,
      4,
      async (input) => {
        try {
          return await resolveMediaIdentity(settings, input, {
            lookup: true,
            persist: true,
            onlyIfCounterpart: true,
            timeoutMs: 8_000
          });
        } catch {
          return null;
        }
      }
    );
    for (const resolution of resolvedLookups) {
      if (resolution) {
        resolutions.set(
          subscriptionStatusKey(resolution.requestIdentity),
          resolution
        );
      }
    }
  }
  for (const input of pendingLookup) {
    const key = subscriptionStatusKey(input);
    if (!resolutions.has(key)) {
      resolutions.set(key, {
        requestIdentity: input,
        canonicalIdentity: null,
        linkId: storedLinks.get(key)?.id ?? null,
        linkStatus: storedLinks.get(key)?.linkStatus ?? "unlinked",
        isCanonical: false,
        seasonMappings: storedLinks.get(key)?.seasonMappings ?? [],
        matchMethod: storedLinks.get(key)?.matchMethod ?? null
      });
    }
  }

  const dataKeys = new Map<string, DataIdentityRow>();
  for (const resolution of resolutions.values()) {
    const dataIdentity = dataIdentityForResolution(resolution);
    dataKeys.set(identityRowKey(dataIdentity), dataIdentity);
  }
  const dataRows = [...dataKeys.values()];
  const [
    subscriptions,
    episodes,
    coverage,
    mediaItems,
    cachedDetails,
    openConflicts
  ] = await Promise.all([
    query<SubscriptionDataRow>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select s.id, s.metadata_source, s.external_id, s.media_type,
              s.season_number, s.title, s.year, s.status, s.completion_mode,
              s.target_cloud_account_id, s.drive_order,
              s.subscriber_source, s.subscriber_name
       from subscription s
       join selected k
         on k.metadata_source = s.metadata_source
        and k.media_type = s.media_type
        and k.external_id = s.external_id
       where s.status in ('active', 'completed')
       order by s.created_at asc, s.id asc`,
      identityArrays(dataRows)
    ),
    query<EpisodeDataRow>(
      `with selected(metadata_source, external_id) as (
         select * from unnest($1::text[], $2::text[])
       )
       select e.metadata_source, e.external_id, e.season_number,
              e.episode_number, e.air_date
       from episode e
       join selected k
         on k.metadata_source = e.metadata_source
        and k.external_id = e.external_id
       where e.season_number > 0`,
      [
        dataRows.map((row) => row.metadata_source),
        dataRows.map((row) => row.external_id)
      ]
    ),
    query<CoverageDataRow>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select c.metadata_source, c.external_id, c.media_type,
              c.season_number, c.episode_number, c.state
       from coverage_record c
       join selected k
         on k.metadata_source = c.metadata_source
        and k.media_type = c.media_type
        and k.external_id = c.external_id`,
      identityArrays(dataRows)
    ),
    query<MediaDataRow>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select mi.metadata_source, mi.external_id, mi.media_type,
              mi.metadata_status, mi.release_date::text as release_date,
              mi.status
       from media_item mi
       join selected k
         on k.metadata_source = mi.metadata_source
        and k.media_type = mi.media_type
        and k.external_id = mi.external_id`,
      identityArrays(dataRows)
    ),
    query<{
      metadata_source: string;
      media_type: MediaType;
      external_id: string;
      payload: MetadataMediaDetail;
    }>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select distinct on (c.metadata_source, c.media_type, c.external_id)
              c.metadata_source, c.media_type, c.external_id, c.payload
       from metadata_cache c
       join selected k
         on k.metadata_source = c.metadata_source
        and k.media_type = c.media_type
        and k.external_id = c.external_id
       where c.season_number is null
       order by c.metadata_source, c.media_type, c.external_id,
                c.fetched_at desc`,
      identityArrays(dataRows)
    ),
    query<{
      id: number;
      link_metadata_source: string;
      link_media_type: MediaType;
      link_external_id: string;
      link_canonical_source: string | null;
      link_canonical_external_id: string | null;
    }>(
      `select c.id,
              l.metadata_source as link_metadata_source,
              l.media_type as link_media_type,
              l.external_id as link_external_id,
              l.canonical_metadata_source as link_canonical_source,
              l.canonical_external_id as link_canonical_external_id
       from link_conflict c
       join media_external_link l on l.id = c.media_external_link_id
       where c.status = 'open'`
    )
  ]);

  const subscriptionsByKey = groupBy(subscriptions.rows, dataRowKey);
  const episodesByKey = groupBy(episodes.rows, episodeRowKey);
  const coverageByKey = groupBy(coverage.rows, dataRowKey);
  const mediaByKey = new Map(
    mediaItems.rows.map((row) => [dataRowKey(row), row])
  );
  const detailsByKey = new Map(
    cachedDetails.rows.map((row) => [dataRowKey(row), row.payload])
  );

  const result = new Map<string, CrossSourceStatus>();
  for (const input of inputs) {
    const key = subscriptionStatusKey(input);
    const resolution = resolutions.get(key)!;
    const dataIdentity = dataIdentityForResolution(resolution);
    const dataKey = identityRowKey(dataIdentity);
    const dataSubscriptions = subscriptionsByKey.get(dataKey) ?? [];
    const linkedCanonical =
      resolution.linkStatus === "linked" && resolution.canonicalIdentity;
    const sourceSubscriptions = linkedCanonical
      ? dataSubscriptions
          .map((row) => ({
            ...row,
            sourceSeasonNumbers:
              resolution.isCanonical || input.mediaType === "movie"
                ? [row.season_number]
                : sourceSeasonsForCanonicalSeason(
                    resolution.seasonMappings,
                    row.season_number
                  )
          }))
          .filter((row) => row.sourceSeasonNumbers.length > 0)
      : dataSubscriptions.map((row) => ({
          ...row,
          sourceSeasonNumbers: [row.season_number]
        }));
    const canonicalSubscribedSeasons = dataSubscriptions.map(
      (row) => row.season_number
    );
    const subscribedSeasons = resolution.isCanonical
      ? canonicalSubscribedSeasons
      : linkedCanonical
        ? input.mediaType === "movie"
          ? canonicalSubscribedSeasons.filter((season) => season === 0)
          : aggregateSourceSubscribedSeasons(
              resolution.seasonMappings,
              canonicalSubscribedSeasons
            )
        : canonicalSubscribedSeasons;
    const subscribed =
      input.mediaType === "movie"
        ? dataSubscriptions.some((row) => row.season_number === 0)
        : subscribedSeasons.length > 0;
    const dataEpisodes =
      input.mediaType === "tv"
        ? episodesByKey.get(episodeRowKey(dataIdentity)) ?? []
        : [];
    const dataCoverage = coverageByKey.get(dataKey) ?? [];
    const mediaRow = mediaByKey.get(dataKey);
    const detailPayload = detailsByKey.get(dataKey);
    const ignoredSeasonNumbers = new Set(
      dataSubscriptions
        .filter(
          (row) =>
            row.status === "completed" &&
            row.completion_mode === "manual"
        )
        .map((row) => row.season_number)
    );
    const fullyIngested = isFullyIngested({
      mediaType: input.mediaType,
      metadataStatus:
        mediaRow?.metadata_status || detailPayload?.status || "",
      episodes: dataEpisodes.map((row) => ({
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
        airDate: row.air_date
      })),
      coverage: dataCoverage.map((row) => ({
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
        state: row.state
      })),
      ignoredSeasonNumbers: [...ignoredSeasonNumbers]
    });
    const openConflictCount = countOpenConflicts(
      openConflicts.rows,
      input,
      resolution.canonicalIdentity
    );
    result.set(key, {
      identity: {
        metadataSource: input.metadataSource,
        mediaType: input.mediaType,
        externalId: input.externalId
      },
      canonicalIdentity: resolution.canonicalIdentity,
      linkStatus: resolution.linkStatus,
      isCanonical: resolution.isCanonical,
      seasonMappings: resolution.seasonMappings,
      subscribed,
      subscribedSeasons,
      fullyIngested,
      hasLibrary: Boolean(mediaRow),
      openConflictCount,
      subscriptions: sourceSubscriptions.map((row) => ({
        id: row.id,
        metadataSource: row.metadata_source,
        externalId: row.external_id,
        mediaType: row.media_type,
        seasonNumber: row.season_number,
        sourceSeasonNumbers: row.sourceSeasonNumbers,
        title: row.title,
        year: row.year,
        status: row.status as "active" | "completed",
        completionMode: row.completion_mode,
        targetCloudAccountId: row.target_cloud_account_id,
        driveOrder: row.drive_order,
        subscriberSource: row.subscriber_source,
        subscriberName: row.subscriber_name
      }))
    });
  }
  return result;
}

export async function getCrossSourceStatus(
  settings: AppSettings,
  identity: SubscriptionStatusInput,
  options: { lookup?: boolean } = {}
): Promise<CrossSourceStatus> {
  const map = await getCrossSourceStatusMap(settings, [identity], options);
  return map.get(subscriptionStatusKey(identity))!;
}

export async function getSubscribedSeasonMap(
  identities: readonly SubscriptionStatusIdentity[]
): Promise<Map<string, number[]>> {
  const storedLinks = await loadStoredMediaLinks(identities);
  const dataIdentities = new Map<string, DataIdentityRow>();
  for (const identity of identities) {
    const key = subscriptionStatusKey(identity);
    const link = storedLinks.get(key);
    const canonical =
      link?.linkStatus === "linked" && link.canonicalExternalId
        ? {
            metadata_source: "tmdb",
            media_type: identity.mediaType,
            external_id: link.canonicalExternalId
          }
        : {
            metadata_source: identity.metadataSource,
            media_type: identity.mediaType,
            external_id: identity.externalId
          };
    dataIdentities.set(identityRowKey(canonical), canonical);
  }
  const rows = [...dataIdentities.values()];
  if (rows.length === 0) {
    return new Map();
  }
  const result = await query<SubscriptionDataRow>(
    `with selected(metadata_source, media_type, external_id) as (
       select * from unnest($1::text[], $2::text[], $3::text[])
     )
     select distinct on (s.metadata_source, s.media_type, s.external_id, s.season_number)
            s.id, s.metadata_source, s.external_id, s.media_type,
            s.season_number, s.title, s.year, s.status, s.completion_mode,
            s.target_cloud_account_id, s.drive_order,
            s.subscriber_source, s.subscriber_name
     from subscription s
     join selected k
       on k.metadata_source = s.metadata_source
      and k.media_type = s.media_type
      and k.external_id = s.external_id
     where s.status in ('active', 'completed')`,
    identityArrays(rows)
  );
  const byKey = groupBy(result.rows, dataRowKey);
  const map = new Map<string, number[]>();
  for (const identity of identities) {
    const key = subscriptionStatusKey(identity);
    const link = storedLinks.get(key);
    const dataKey =
      link?.linkStatus === "linked" && link.canonicalExternalId
        ? identityRowKey({
            metadata_source: "tmdb",
            media_type: identity.mediaType,
            external_id: link.canonicalExternalId
          })
        : identityRowKey({
            metadata_source: identity.metadataSource,
            media_type: identity.mediaType,
            external_id: identity.externalId
          });
    const canonicalSeasons = (byKey.get(dataKey) ?? []).map(
      (row) => row.season_number
    );
    const seasons =
      link?.linkStatus === "linked" &&
      identity.metadataSource !== "tmdb"
        ? identity.mediaType === "movie"
          ? canonicalSeasons
          : aggregateSourceSubscribedSeasons(
              link.seasonMappings,
              canonicalSeasons
            )
        : canonicalSeasons;
    if (seasons.length > 0) {
      map.set(key, seasons);
    }
  }
  return map;
}

function canonicalSelfResolution(
  input: SubscriptionStatusInput
): MediaIdentityResolution {
  return {
    requestIdentity: input,
    canonicalIdentity: {
      metadataSource: "tmdb",
      mediaType: input.mediaType,
      externalId: input.externalId
    },
    linkId: null,
    linkStatus: "linked",
    isCanonical: true,
    seasonMappings: [],
    matchMethod: null
  };
}

function dataIdentityForResolution(
  resolution: MediaIdentityResolution
): DataIdentityRow {
  if (
    resolution.linkStatus === "linked" &&
    resolution.canonicalIdentity
  ) {
    return {
      metadata_source: resolution.canonicalIdentity.metadataSource,
      media_type: resolution.canonicalIdentity.mediaType,
      external_id: resolution.canonicalIdentity.externalId
    };
  }
  return {
    metadata_source: resolution.requestIdentity.metadataSource,
    media_type: resolution.requestIdentity.mediaType,
    external_id: resolution.requestIdentity.externalId
  };
}

async function loadCanonicalCounterparts(): Promise<CounterpartCandidate[]> {
  const result = await query<{
    metadata_source: string;
    media_type: MediaType;
    external_id: string;
    title: string;
    original_title: string | null;
    year: number | null;
  }>(
    `select distinct on (k.metadata_source, k.media_type, k.external_id)
            k.metadata_source, k.media_type, k.external_id,
            k.title, k.original_title, k.year
     from (
       select s.metadata_source, s.media_type, s.external_id,
              s.title, null::text as original_title, s.year
       from subscription s
       where s.metadata_source = 'tmdb'
         and s.status in ('active', 'completed')
       union all
       select mi.metadata_source, mi.media_type, mi.external_id,
              mi.title, mi.original_title, mi.year
       from media_item mi
       where mi.metadata_source = 'tmdb'
     ) k
     order by k.metadata_source, k.media_type, k.external_id`
  );
  return result.rows.map((row) => ({
    metadataSource: row.metadata_source,
    mediaType: row.media_type,
    externalId: row.external_id,
    title: row.title,
    originalTitle: row.original_title,
    year: row.year
  }));
}

function hasRoughCounterpart(
  input: SubscriptionStatusInput,
  counterparts: readonly CounterpartCandidate[]
): boolean {
  const sourceTitles = compactTitles(input.title, input.originalTitle);
  if (sourceTitles.size === 0) {
    return true;
  }
  return counterparts.some((candidate) => {
    if (candidate.mediaType !== input.mediaType) {
      return false;
    }
    if (
      input.mediaType === "movie" &&
      input.year &&
      candidate.year &&
      Math.abs(input.year - candidate.year) > 1
    ) {
      return false;
    }
    const candidateTitles = compactTitles(
      candidate.title,
      candidate.originalTitle
    );
    for (const title of sourceTitles) {
      if (candidateTitles.has(title)) {
        return true;
      }
    }
    return false;
  });
}

function compactTitles(
  ...values: Array<string | null | undefined>
): Set<string> {
  const result = new Set<string>();
  for (const value of values) {
    if (!value?.trim()) {
      continue;
    }
    for (const variant of [stripSeasonQualifier(value), value]) {
      const compact = variant
        .normalize("NFKC")
        .toLocaleLowerCase()
        .replace(/[（(][^）)]*[）)]/g, " ")
        .replace(/[^\p{L}\p{N}]+/gu, "");
      if (compact) {
        result.add(compact);
      }
    }
  }
  return result;
}

function countOpenConflicts(
  rows: readonly {
    id: number;
    link_metadata_source: string;
    link_media_type: MediaType;
    link_external_id: string;
    link_canonical_source: string | null;
    link_canonical_external_id: string | null;
  }[],
  input: CrossSourceIdentity,
  canonical: CanonicalIdentity | null
): number {
  return rows.filter((row) => {
    const sameSource =
      row.link_metadata_source === input.metadataSource &&
      row.link_media_type === input.mediaType &&
      row.link_external_id === input.externalId;
    const sameCanonical =
      canonical !== null &&
      row.link_canonical_source === canonical.metadataSource &&
      row.link_media_type === canonical.mediaType &&
      row.link_canonical_external_id === canonical.externalId;
    return sameSource || sameCanonical;
  }).length;
}

function identityRowKey(row: DataIdentityRow): string {
  return JSON.stringify([
    row.metadata_source,
    row.media_type,
    row.external_id
  ]);
}

function dataRowKey(row: {
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
}): string {
  return identityRowKey({
    metadata_source: row.metadata_source,
    media_type: row.media_type,
    external_id: row.external_id
  });
}

function episodeRowKey(row: {
  metadata_source: string;
  external_id: string;
}): string {
  return JSON.stringify([row.metadata_source, row.external_id]);
}

function identityArrays(
  rows: DataIdentityRow[]
): [string[], string[], string[]] {
  return [
    rows.map((row) => row.metadata_source),
    rows.map((row) => row.media_type),
    rows.map((row) => row.external_id)
  ];
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    const items = map.get(value) ?? [];
    items.push(row);
    map.set(value, items);
  }
  return map;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]!);
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, items.length) },
      () => worker()
    )
  );
  return results;
}
