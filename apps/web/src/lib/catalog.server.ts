import "server-only";
import {
  canonicalSeasonsForSourceSeason,
  customDirectoryName,
  isAired,
  metadataIdentityKey,
  type MediaType,
  type MetadataMediaDetail,
  type SubscriptionCompletionMode
} from "@drivevision/core";
import { query } from "./db.server";
import { loadStoredMediaLinks } from "./media-links.server";

export interface SubscriptionSeasonSummary {
  seasonNumber: number;
  subscriptionStatus: "active" | "completed" | "cancelled" | null;
  completionMode: SubscriptionCompletionMode | null;
  targetAccountId: number | null;
  targetAccountName: string | null;
  subscriberSource: string | null;
  subscriberName: string | null;
  totalEpisodes: number;
  airedEpisodes: number;
  coveredEpisodes: number;
  coveredAiredEpisodes: number;
  ignoredEpisodes: number;
  ignoredAiredEpisodes: number;
}

export interface CatalogEntry {
  mediaItemId: number | null;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  year: number | null;
  posterPath: string | null;
  backdropPath: string | null;
  overview: string;
  directoryPath: string;
  directoryName: string;
  status: "unreleased" | "subscribed" | "available";
  metadataStatus: string;
  releaseDate: string | null;
  seasons: SubscriptionSeasonSummary[];
  accountDistribution: Array<{
    accountId: number;
    accountName: string;
    episodes: number;
  }>;
  subscriptionStatus: "active" | "completed" | "cancelled" | null;
  inLibrary: boolean;
}

export interface CatalogIdentity {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
}

interface MediaRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  year: number | null;
  poster_path: string | null;
  backdrop_path: string | null;
  overview: string;
  status: CatalogEntry["status"];
  metadata_status: string;
  release_date: string | null;
  custom_directory_path: string | null;
}

interface SubscriptionRow {
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  title: string;
  year: number | null;
  status: "active" | "completed" | "cancelled";
  completion_mode: SubscriptionCompletionMode;
  target_cloud_account_id: number | null;
  account_name: string | null;
  subscriber_source: string;
  subscriber_name: string | null;
}

interface EpisodeRow {
  metadata_source: string;
  external_id: string;
  season_number: number;
  episode_number: number;
  title: string;
  air_date: string | null;
  runtime: number | null;
}

interface CoverageRow {
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  episode_number: number;
  state: "ingested" | "ahead";
  cloud_account_id: number;
  account_name: string;
}

interface CatalogKey {
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
}

interface CatalogQueryOptions {
  q?: string;
  metadataSource?: string;
  externalId?: string;
  mediaType?: MediaType;
  onlySubscribed?: boolean;
  limit?: number;
}

export interface EpisodeState extends EpisodeRow {
  state: "covered" | "ahead" | "missing" | "unaired" | "ignored";
  accountName: string | null;
}

export async function getCatalogEntries(
  options: CatalogQueryOptions = {}
): Promise<CatalogEntry[]> {
  const limit = Math.max(1, Math.min(300, options.limit ?? 200));
  if (options.onlySubscribed) {
    return getSubscribedCatalogEntries(options, limit);
  }

  const mediaResult = await query<MediaRow>(
    `select mi.id, mi.metadata_source, mi.external_id,
            mi.media_type, mi.title, mi.year, mi.poster_path,
            mi.backdrop_path, mi.overview, mi.status, mi.metadata_status,
            mi.release_date, mi.custom_directory_path
     from media_item mi
     where ($1::text is null or mi.title ilike '%' || $1 || '%')
       and ($2::text is null or mi.metadata_source = $2)
       and ($3::text is null or mi.external_id = $3)
       and ($4::text is null or mi.media_type = $4)
       and not exists (
         select 1
         from media_external_link link
         join media_item canonical
           on canonical.metadata_source = link.canonical_metadata_source
          and canonical.media_type = link.media_type
          and canonical.external_id = link.canonical_external_id
         where link.metadata_source = mi.metadata_source
           and link.media_type = mi.media_type
           and link.external_id = mi.external_id
           and link.link_status = 'linked'
           and canonical.id <> mi.id
       )
     order by mi.updated_at desc
     limit $5`,
    [
      options.q?.trim() || null,
      options.metadataSource?.trim() || null,
      options.externalId?.trim() || null,
      options.mediaType ?? null,
      limit
    ]
  );
  const media = mediaResult.rows;
  if (media.length === 0) {
    return [];
  }

  const keys = media.map(mediaIdentity);
  const tvKeys = media
    .filter((row) => row.media_type === "tv")
    .map(mediaIdentity);
  const [subscriptions, episodes, coverage] = await Promise.all([
    query<SubscriptionRow>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select s.metadata_source, s.external_id, s.media_type,
              s.season_number, s.title, s.year, s.status, s.completion_mode,
              s.target_cloud_account_id, pa.display_name as account_name,
              s.subscriber_source, s.subscriber_name
       from subscription s
       join selected k
         on k.metadata_source = s.metadata_source
        and k.media_type = s.media_type
        and k.external_id = s.external_id
       left join cloud_account pa on pa.id = s.target_cloud_account_id
       order by s.created_at asc`,
      identityArrays(keys)
    ),
    tvKeys.length > 0
      ? query<EpisodeRow>(
          `with selected(metadata_source, external_id) as (
             select * from unnest($1::text[], $2::text[])
           )
           select e.metadata_source, e.external_id, e.season_number,
                  e.episode_number, e.title, e.air_date, e.runtime
           from episode e
           join selected k
             on k.metadata_source = e.metadata_source
            and k.external_id = e.external_id
           order by e.season_number, e.episode_number`,
          identityArraysWithoutMediaType(tvKeys)
        )
      : Promise.resolve({ rows: [] as EpisodeRow[] }),
    query<CoverageRow>(
      `with selected(metadata_source, media_type, external_id) as (
         select * from unnest($1::text[], $2::text[], $3::text[])
       )
       select c.metadata_source, c.external_id, c.media_type,
              c.season_number, c.episode_number, c.state,
              c.cloud_account_id, pa.display_name as account_name
       from coverage_record c
       join selected k
         on k.metadata_source = c.metadata_source
        and k.media_type = c.media_type
        and k.external_id = c.external_id
       join cloud_account pa on pa.id = c.cloud_account_id`,
      identityArrays(keys)
    )
  ]);

  const subscriptionsByMedia = groupBy(subscriptions.rows, rowKey);
  const episodesByMedia = groupBy(episodes.rows, (row) =>
    identityKey(row.metadata_source, "tv", row.external_id)
  );
  const coverageByMedia = groupBy(coverage.rows, rowKey);

  return media.map((row) => {
    const key = catalogKey(mediaIdentity(row));
    return buildCatalogEntry(
      row,
      subscriptionsByMedia.get(key) ?? [],
      episodesByMedia.get(key) ?? [],
      coverageByMedia.get(key) ?? [],
      true
    );
  });
}

async function getSubscribedCatalogEntries(
  options: CatalogQueryOptions,
  limit: number
): Promise<CatalogEntry[]> {
  const keyResult = await query<CatalogKey>(
    `select s.metadata_source, s.external_id, s.media_type
     from subscription s
     where s.status in ('active', 'completed')
       and ($1::text is null or s.title ilike '%' || $1 || '%')
       and ($2::text is null or s.metadata_source = $2)
       and ($3::text is null or s.external_id = $3)
       and ($4::text is null or s.media_type = $4)
     group by s.metadata_source, s.external_id, s.media_type
     order by max(s.created_at) desc
     limit $5`,
    [
      options.q?.trim() || null,
      options.metadataSource?.trim() || null,
      options.externalId?.trim() || null,
      options.mediaType ?? null,
      limit
    ]
  );
  const keys = keyResult.rows;
  if (keys.length === 0) {
    return [];
  }

  const keySet = new Set(keys.map(catalogKey));
  const tvKeys = keys.filter((row) => row.media_type === "tv");
  const storedLinks = await loadStoredMediaLinks(
    keys
      .filter((row) => row.metadata_source !== "tmdb")
      .map((row) => ({
        metadataSource: row.metadata_source,
        mediaType: row.media_type,
        externalId: row.external_id
      }))
  );
  const linksByMedia = new Map(
    [...storedLinks.values()].map((link) => [
      identityKey(link.metadataSource, link.mediaType, link.externalId),
      link
    ])
  );
  const [subscriptions, media, details, episodes, coverage] =
    await Promise.all([
      query<SubscriptionRow>(
        `with selected(metadata_source, media_type, external_id) as (
           select * from unnest($1::text[], $2::text[], $3::text[])
         )
         select s.metadata_source, s.external_id, s.media_type,
                s.season_number, s.title, s.year, s.status, s.completion_mode,
                s.target_cloud_account_id, pa.display_name as account_name,
                s.subscriber_source, s.subscriber_name
         from subscription s
         join selected k
           on k.metadata_source = s.metadata_source
          and k.media_type = s.media_type
          and k.external_id = s.external_id
         left join cloud_account pa on pa.id = s.target_cloud_account_id
         where s.status in ('active', 'completed')
         order by s.created_at asc`,
        identityArrays(keys)
      ),
      query<MediaRow>(
        `with selected(metadata_source, media_type, external_id) as (
           select * from unnest($1::text[], $2::text[], $3::text[])
         )
         select mi.id, mi.metadata_source, mi.external_id,
                mi.media_type, mi.title, mi.year, mi.poster_path,
                mi.backdrop_path, mi.overview, mi.status, mi.metadata_status,
                mi.release_date, mi.custom_directory_path
         from media_item mi
         join selected k
           on k.metadata_source = mi.metadata_source
          and k.media_type = mi.media_type
          and k.external_id = mi.external_id`,
        identityArrays(keys)
      ),
      query<
        CatalogKey & {
          payload: MetadataMediaDetail;
        }
      >(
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
        identityArrays(keys)
      ),
      tvKeys.length > 0
        ? query<EpisodeRow>(
            `with selected(metadata_source, external_id) as (
               select * from unnest($1::text[], $2::text[])
             )
             select e.metadata_source, e.external_id, e.season_number,
                    e.episode_number, e.title, e.air_date, e.runtime
             from episode e
             join selected k
               on k.metadata_source = e.metadata_source
              and k.external_id = e.external_id
             order by e.season_number, e.episode_number`,
            identityArraysWithoutMediaType(tvKeys)
          )
        : Promise.resolve({ rows: [] as EpisodeRow[] }),
      query<CoverageRow>(
        `with selected(metadata_source, media_type, external_id) as (
           select * from unnest($1::text[], $2::text[], $3::text[])
         )
         select c.metadata_source, c.external_id, c.media_type,
                c.season_number, c.episode_number, c.state,
                c.cloud_account_id, pa.display_name as account_name
         from coverage_record c
         join selected k
           on k.metadata_source = c.metadata_source
          and k.media_type = c.media_type
          and k.external_id = c.external_id
         join cloud_account pa on pa.id = c.cloud_account_id`,
        identityArrays(keys)
      )
    ]);

  const canonicalSubscriptionsByKey = groupBy(
    subscriptions.rows.filter((row) => row.metadata_source === "tmdb"),
    rowKey
  );
  const visibleSubscriptions = subscriptions.rows.filter((row) => {
    if (row.metadata_source === "tmdb") {
      return true;
    }
    const link = linksByMedia.get(rowKey(row));
    if (
      !link ||
      link.linkStatus !== "linked" ||
      !link.canonicalExternalId
    ) {
      return true;
    }
    const canonicalRows =
      canonicalSubscriptionsByKey.get(
        identityKey(
          "tmdb",
          row.media_type,
          link.canonicalExternalId
        )
      ) ?? [];
    if (canonicalRows.length === 0) {
      return true;
    }
    if (row.media_type === "movie") {
      return false;
    }
    const mappedCanonicalSeasons = canonicalSeasonsForSourceSeason(
      link.seasonMappings,
      row.season_number
    );
    return (
      mappedCanonicalSeasons.length === 0 ||
      !canonicalRows.some((canonicalRow) =>
        mappedCanonicalSeasons.includes(canonicalRow.season_number)
      )
    );
  });
  const visibleSubscriptionKeySet = new Set(
    visibleSubscriptions.map(rowKey)
  );
  const visibleKeys = keys.filter((key) =>
    visibleSubscriptionKeySet.has(catalogKey(key))
  );
  const subscriptionsByMedia = groupBy(
    visibleSubscriptions.filter((row) => keySet.has(rowKey(row))),
    rowKey
  );
  const mediaByKey = new Map(
    media.rows.map((row) => [catalogKey(mediaIdentity(row)), row])
  );
  const detailsByKey = new Map(
    details.rows.map((row) => [catalogKey(row), row.payload])
  );
  const episodesByMedia = groupBy(episodes.rows, (row) =>
    identityKey(row.metadata_source, "tv", row.external_id)
  );
  const coverageByMedia = groupBy(coverage.rows, rowKey);

  return visibleKeys.flatMap((key) => {
    const mapKey = catalogKey(key);
    const subs = subscriptionsByMedia.get(mapKey) ?? [];
    const mediaRow = mediaByKey.get(mapKey);
    const row =
      mediaRow ??
      fallbackMediaRow(key, detailsByKey.get(mapKey), subs[0] ?? null);
    return [
      buildCatalogEntry(
        row,
        subs,
        episodesByMedia.get(mapKey) ?? [],
        coverageByMedia.get(mapKey) ?? [],
        Boolean(mediaRow)
      )
    ];
  });
}

export async function getCatalogEntry(
  identity: CatalogIdentity
): Promise<CatalogEntry | null> {
  const entries = await getCatalogEntries({
    metadataSource: identity.metadataSource,
    externalId: identity.externalId,
    mediaType: identity.mediaType,
    limit: 1
  });
  return entries[0] ?? null;
}

export async function getEpisodeStates(
  identity: CatalogIdentity
): Promise<EpisodeState[]> {
  if (identity.mediaType !== "tv") {
    return [];
  }
  const [episodes, coverage, subscriptions] = await Promise.all([
    query<EpisodeRow>(
      `select metadata_source, external_id, season_number, episode_number,
              title, air_date, runtime
       from episode
       where metadata_source = $1 and external_id = $2
       order by season_number, episode_number`,
      [identity.metadataSource, identity.externalId]
    ),
    query<CoverageRow>(
      `select c.metadata_source, c.external_id, c.media_type,
              c.season_number, c.episode_number, c.state,
              c.cloud_account_id, pa.display_name as account_name
       from coverage_record c
       join cloud_account pa on pa.id = c.cloud_account_id
       where c.metadata_source = $1 and c.external_id = $2
         and c.media_type = 'tv'`,
      [identity.metadataSource, identity.externalId]
    ),
    query<{
      season_number: number;
      status: "active" | "completed" | "cancelled";
      completion_mode: SubscriptionCompletionMode;
    }>(
      `select distinct on (season_number)
              season_number, status, completion_mode
       from subscription
       where metadata_source = $1 and external_id = $2 and media_type = 'tv'
       order by season_number,
                case status
                  when 'active' then 0
                  when 'completed' then 1
                  else 2
                end,
                created_at desc`,
      [identity.metadataSource, identity.externalId]
    )
  ]);
  const coverageMap = new Map(
    coverage.rows.map((row) => [
      `${row.season_number}:${row.episode_number}`,
      row
    ])
  );
  const manualSeasons = new Set(
    subscriptions.rows
      .filter((row) => row.completion_mode === "manual")
      .map((row) => row.season_number)
  );
  return episodes.rows.map((episode) => {
    const record = coverageMap.get(
      `${episode.season_number}:${episode.episode_number}`
    );
    if (record) {
      return {
        ...episode,
        state: record.state === "ahead" ? "ahead" : "covered",
        accountName: record.account_name
      };
    }
    if (manualSeasons.has(episode.season_number)) {
      return {
        ...episode,
        state: "ignored",
        accountName: null
      };
    }
    return {
      ...episode,
      state: isAired(episode.air_date) ? "missing" : "unaired",
      accountName: null
    };
  });
}

export async function getActiveSubscriptionMap(): Promise<
  Map<string, { seasons: number[]; targetAccountId: number | null }>
> {
  const result = await query<{
    metadata_source: string;
    external_id: string;
    media_type: MediaType;
    season_number: number;
    target_cloud_account_id: number | null;
  }>(
    `select metadata_source, external_id, media_type, season_number,
            target_cloud_account_id
     from subscription where status = 'active'`
  );
  const map = new Map<
    string,
    { seasons: number[]; targetAccountId: number | null }
  >();
  for (const row of result.rows) {
    const key = metadataIdentityKey({
      source: row.metadata_source,
      mediaType: row.media_type,
      externalId: row.external_id
    });
    const current = map.get(key) ?? { seasons: [], targetAccountId: null };
    current.seasons.push(row.season_number);
    current.targetAccountId = row.target_cloud_account_id;
    map.set(key, current);
  }
  return map;
}

function buildCatalogEntry(
  media: MediaRow,
  subscriptions: SubscriptionRow[],
  episodes: EpisodeRow[],
  coverage: CoverageRow[],
  inLibrary: boolean
): CatalogEntry {
  const seasonNumbers = new Set<number>();
  if (media.media_type === "movie") {
    seasonNumbers.add(0);
  } else {
    for (const episode of episodes) {
      seasonNumbers.add(episode.season_number);
    }
    for (const subscription of subscriptions) {
      seasonNumbers.add(subscription.season_number);
    }
    for (const record of coverage) {
      seasonNumbers.add(record.season_number);
    }
    if (seasonNumbers.size === 0) {
      seasonNumbers.add(1);
    }
  }

  const activeSubscriptions = subscriptions.filter(
    (row) => row.status === "active"
  );
  const subscriptionStatus =
    activeSubscriptions.length > 0
      ? "active"
      : subscriptions.some((row) => row.status === "completed")
        ? "completed"
        : subscriptions.length > 0
          ? "cancelled"
          : null;

  const seasons = [...seasonNumbers]
    .sort((left, right) => left - right)
    .map((seasonNumber) => {
      const seasonSubscriptions = subscriptions.filter(
        (row) => row.season_number === seasonNumber
      );
      const active = seasonSubscriptions.find(
        (row) => row.status === "active"
      );
      const completed = seasonSubscriptions
        .filter((row) => row.status === "completed")
        .at(-1);
      const current =
        active ?? completed ?? seasonSubscriptions.at(-1) ?? null;
      const seasonCoverage = coverage.filter(
        (row) => row.season_number === seasonNumber
      );
      if (media.media_type === "movie") {
        const covered = seasonCoverage.length > 0;
        const aired = isAired(media.release_date);
        return {
          seasonNumber: 0,
          subscriptionStatus: current?.status ?? null,
          completionMode: current?.completion_mode ?? null,
          targetAccountId: current?.target_cloud_account_id ?? null,
          targetAccountName: current?.account_name ?? null,
          subscriberSource: current?.subscriber_source ?? null,
          subscriberName: current?.subscriber_name ?? null,
          totalEpisodes: 1,
          airedEpisodes: aired ? 1 : 0,
          coveredEpisodes: covered ? 1 : 0,
          coveredAiredEpisodes: covered && aired ? 1 : 0,
          ignoredEpisodes: 0,
          ignoredAiredEpisodes: 0
        };
      }
      const seasonEpisodes = episodes.filter(
        (row) => row.season_number === seasonNumber
      );
      const airedEpisodes = seasonEpisodes.filter((row) =>
        isAired(row.air_date)
      );
      const airedKeys = new Set(
        airedEpisodes.map(
          (row) => `${row.season_number}:${row.episode_number}`
        )
      );
      const coveredAired = seasonCoverage.filter((row) =>
        airedKeys.has(`${row.season_number}:${row.episode_number}`)
      );
      const coveredKeys = new Set(
        seasonCoverage.map(
          (row) => `${row.season_number}:${row.episode_number}`
        )
      );
      const ignored =
        current?.completion_mode === "manual"
          ? seasonEpisodes.filter(
              (row) =>
                !coveredKeys.has(`${row.season_number}:${row.episode_number}`)
            )
          : [];
      const ignoredAired = ignored.filter((row) =>
        airedKeys.has(`${row.season_number}:${row.episode_number}`)
      );
      return {
        seasonNumber,
        subscriptionStatus: current?.status ?? null,
        completionMode: current?.completion_mode ?? null,
        targetAccountId: current?.target_cloud_account_id ?? null,
        targetAccountName: current?.account_name ?? null,
        subscriberSource: current?.subscriber_source ?? null,
        subscriberName: current?.subscriber_name ?? null,
        totalEpisodes: seasonEpisodes.length,
        airedEpisodes: airedEpisodes.length,
        coveredEpisodes: seasonCoverage.length,
        coveredAiredEpisodes: coveredAired.length,
        ignoredEpisodes: ignored.length,
        ignoredAiredEpisodes: ignoredAired.length
      };
    });

  const distributionMap = new Map<
    number,
    { accountId: number; accountName: string; episodes: number }
  >();
  for (const record of coverage) {
    const current = distributionMap.get(record.cloud_account_id) ?? {
      accountId: record.cloud_account_id,
      accountName: record.account_name,
      episodes: 0
    };
    current.episodes += 1;
    distributionMap.set(record.cloud_account_id, current);
  }

  const directoryPath = media.custom_directory_path || "未分类";

  return {
    mediaItemId: inLibrary ? media.id : null,
    metadataSource: media.metadata_source,
    externalId: media.external_id,
    mediaType: media.media_type,
    title: media.title,
    year: media.year,
    posterPath: media.poster_path,
    backdropPath: media.backdrop_path,
    overview: media.overview,
    directoryPath,
    directoryName: customDirectoryName(directoryPath),
    status: media.status,
    metadataStatus: media.metadata_status,
    releaseDate: media.release_date,
    seasons,
    accountDistribution: [...distributionMap.values()].sort(
      (left, right) => right.episodes - left.episodes
    ),
    subscriptionStatus,
    inLibrary
  };
}

function fallbackMediaRow(
  key: CatalogKey,
  detail: MetadataMediaDetail | undefined,
  subscription: SubscriptionRow | null
): MediaRow {
  return {
    id: 0,
    metadata_source: key.metadata_source,
    external_id: key.external_id,
    media_type: key.media_type,
    title: detail?.title ?? subscription?.title ?? "未知作品",
    year: detail?.year ?? subscription?.year ?? null,
    poster_path: detail?.posterPath ?? null,
    backdrop_path: detail?.backdropPath ?? null,
    overview: detail?.overview ?? "",
    status: "subscribed",
    metadata_status: detail?.status ?? "",
    release_date: detail?.releaseDate ?? null,
    custom_directory_path: "待入库"
  };
}

function mediaIdentity(row: MediaRow): CatalogKey {
  return {
    metadata_source: row.metadata_source,
    external_id: row.external_id,
    media_type: row.media_type
  };
}

function identityKey(
  source: string,
  mediaType: MediaType,
  externalId: string
): string {
  return JSON.stringify([source, mediaType, externalId]);
}

function catalogKey(
  input: Pick<CatalogKey, "metadata_source" | "media_type" | "external_id">
): string {
  return identityKey(
    input.metadata_source,
    input.media_type,
    input.external_id
  );
}

function rowKey(row: {
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
}): string {
  return catalogKey(row);
}

function identityArrays(rows: CatalogKey[]): [string[], string[], string[]] {
  return [
    rows.map((row) => row.metadata_source),
    rows.map((row) => row.media_type),
    rows.map((row) => row.external_id)
  ];
}

function identityArraysWithoutMediaType(rows: CatalogKey[]): [string[], string[]] {
  return [
    rows.map((row) => row.metadata_source),
    rows.map((row) => row.external_id)
  ];
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const items = map.get(id) ?? [];
    items.push(row);
    map.set(id, items);
  }
  return map;
}
