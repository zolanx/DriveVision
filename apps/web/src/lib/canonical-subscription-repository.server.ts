import "server-only";
import type { DriveOrder, MediaType } from "@drivevision/core";
import type { PoolClient } from "pg";
import { query } from "./db.server";

export interface SubscriptionRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_item_id: number | null;
  media_type: MediaType;
  season_number: number;
  title: string;
  year: number | null;
  status: "active" | "completed";
  completion_mode: "automatic" | "manual";
  target_cloud_account_id: number | null;
  target_account_name: string | null;
  drive_order: unknown;
  subscriber_source: string;
  subscriber_name: string | null;
  created_at: Date;
}

export interface SubscriptionSourceRow {
  subscription_id: number;
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
  source_season_number: number;
  subscriber_source: string;
  subscriber_name: string | null;
  created_at: Date;
}

export interface CanonicalSubscriptionIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

export interface SubscriptionSourceIdentity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

const SUBSCRIPTION_COLUMNS = `id, metadata_source, external_id, media_item_id,
  media_type, season_number, title, year, status, completion_mode,
  target_cloud_account_id, null::text as target_account_name,
  drive_order, subscriber_source, subscriber_name, created_at`;

export async function lockCanonicalSubscriptions(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity
): Promise<void> {
  await client.query(
    "select pg_advisory_xact_lock(hashtext($1)::bigint)",
    [
      `subscription:${canonical.metadataSource}:${canonical.mediaType}:${canonical.externalId}`
    ]
  );
}

export async function lockLegacySubscriptionMigration(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity
): Promise<void> {
  await client.query(
    "select pg_advisory_xact_lock(hashtext($1)::bigint)",
    [
      `cross-source-subscription:${canonical.metadataSource}:` +
        `${canonical.mediaType}:${canonical.externalId}`
    ]
  );
}

export async function findSubscriptionsForCanonical(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity,
  seasonNumbers: readonly number[] | null
): Promise<SubscriptionRow[]> {
  const params: unknown[] = [
    canonical.metadataSource,
    canonical.externalId,
    canonical.mediaType
  ];
  let seasonClause = "";
  if (seasonNumbers !== null) {
    params.push([...seasonNumbers]);
    seasonClause = " and season_number = any($4::int[])";
  }
  const result = await client.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS}
     from subscription
     where metadata_source = $1 and external_id = $2
       and media_type = $3
       and status in ('active', 'completed')${seasonClause}
     order by season_number,
              case when status = 'active' then 0 else 1 end,
              updated_at desc, id desc`,
    params
  );
  return result.rows;
}

export async function findSubscriptionsForCanonicalForUpdate(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity,
  seasonNumbers: readonly number[]
): Promise<SubscriptionRow[]> {
  const result = await client.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS}
     from subscription
     where metadata_source = $1 and media_type = $2
       and external_id = $3
       and season_number = any($4::int[])
       and status in ('active', 'completed')
     order by season_number, id
     for update`,
    [
      canonical.metadataSource,
      canonical.mediaType,
      canonical.externalId,
      [...seasonNumbers]
    ]
  );
  return result.rows;
}

export async function findSubscriptionsForSource(
  client: PoolClient,
  source: SubscriptionSourceIdentity,
  seasonNumbers: readonly number[] | null
): Promise<SubscriptionRow[]> {
  const result = await client.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS}
     from subscription
     where metadata_source = $1 and external_id = $2 and media_type = $3
       and status in ('active', 'completed')
       and ($4::int[] is null or season_number = any($4::int[]))
     order by season_number, id`,
    [
      source.metadataSource,
      source.externalId,
      source.mediaType,
      seasonNumbers === null ? null : [...seasonNumbers]
    ]
  );
  return result.rows;
}

export async function findActiveSubscriptionsForSource(
  client: PoolClient,
  source: SubscriptionSourceIdentity,
  seasonNumber: number | null
): Promise<SubscriptionRow[]> {
  const result = await client.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS}
     from subscription
     where metadata_source = $1 and external_id = $2 and media_type = $3
       and status = 'active'
       and ($4::int is null or season_number = $4)
     order by season_number, id`,
    [
      source.metadataSource,
      source.externalId,
      source.mediaType,
      seasonNumber
    ]
  );
  return result.rows;
}

export async function findSubscriptionsByIdsForUpdate(
  client: PoolClient,
  ids: readonly number[]
): Promise<SubscriptionRow[]> {
  if (ids.length === 0) {
    return [];
  }
  const result = await client.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS}
     from subscription
     where id = any($1::bigint[])
     order by id
     for update`,
    [[...ids]]
  );
  return result.rows;
}

export async function insertSubscription(
  client: PoolClient,
  input: {
    metadataSource: string;
    externalId: string;
    mediaItemId: number | null;
    mediaType: MediaType;
    seasonNumber: number;
    title: string;
    year: number | null;
    targetCloudAccountId: number | null;
    driveOrder: DriveOrder | null;
    subscriberSource: string;
    subscriberName: string | null;
    status?: "active" | "completed";
    completionMode?: "automatic" | "manual";
    createdAt?: Date | null;
  }
): Promise<SubscriptionRow> {
  const result = await client.query<SubscriptionRow>(
    `insert into subscription (
       metadata_source, external_id, media_item_id,
       media_type, season_number, title, year,
       target_cloud_account_id, drive_order, subscriber_source,
       subscriber_name, status, completion_mode, created_at
     ) values (
       $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13,
       coalesce($14, now())
     )
     returning ${SUBSCRIPTION_COLUMNS}`,
    [
      input.metadataSource,
      input.externalId,
      input.mediaItemId,
      input.mediaType,
      input.seasonNumber,
      input.title,
      input.year,
      input.targetCloudAccountId,
      input.driveOrder === null ? null : JSON.stringify(input.driveOrder),
      input.subscriberSource,
      input.subscriberName,
      input.status ?? "active",
      input.completionMode ?? "automatic",
      input.createdAt ?? null
    ]
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error("Subscription insert returned no row.");
  }
  return row;
}

export async function promoteSubscription(
  client: PoolClient,
  input: {
    id: number;
    status: "active" | "completed";
    completionMode: "automatic" | "manual";
    mediaItemId: number | null;
  }
): Promise<SubscriptionRow> {
  const result = await client.query<SubscriptionRow>(
    `update subscription
     set status = $1,
         completion_mode = $2,
         media_item_id = coalesce($3, media_item_id),
         updated_at = now()
     where id = $4
     returning ${SUBSCRIPTION_COLUMNS}`,
    [
      input.status,
      input.completionMode,
      input.mediaItemId,
      input.id
    ]
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error("Subscription promotion returned no row.");
  }
  return row;
}

export async function insertSubscriptionSource(
  client: PoolClient,
  input: {
    subscriptionId: number;
    metadataSource: string;
    mediaType: MediaType;
    externalId: string;
    sourceSeasonNumber: number;
    subscriberSource: string;
    subscriberName: string | null;
    createdAt?: Date | null;
  }
): Promise<boolean> {
  const result = await client.query(
    `insert into subscription_source (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number, subscriber_source, subscriber_name, created_at
     ) values ($1, $2, $3, $4, $5, $6, $7, coalesce($8, now()))
     on conflict (
       subscription_id, metadata_source, media_type, external_id,
       source_season_number
     ) do nothing`,
    [
      input.subscriptionId,
      input.metadataSource,
      input.mediaType,
      input.externalId,
      input.sourceSeasonNumber,
      input.subscriberSource,
      input.subscriberName,
      input.createdAt ?? null
    ]
  );
  return (result.rowCount ?? 0) > 0;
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

export async function updateSubscriptionTarget(
  client: PoolClient,
  ids: readonly number[],
  targetCloudAccountId: number | null
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await client.query(
    `update subscription
     set target_cloud_account_id = $1
     where id = any($2::bigint[]) and status = 'active'`,
    [targetCloudAccountId, [...ids]]
  );
}

export async function updateSubscriptionOrder(
  client: PoolClient,
  ids: readonly number[],
  driveOrder: DriveOrder | null
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await client.query(
    `update subscription
     set drive_order = $1::jsonb
     where id = any($2::bigint[]) and status = 'active'`,
    [
      driveOrder === null ? null : JSON.stringify(driveOrder),
      [...ids]
    ]
  );
}

export async function updateSubscriptionSettings(
  client: PoolClient,
  ids: readonly number[],
  input: {
    targetCloudAccountId: number | null;
    driveOrder: DriveOrder | null;
  }
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await client.query(
    `update subscription
     set target_cloud_account_id = $1,
         drive_order = $2::jsonb
     where id = any($3::bigint[])`,
    [
      input.targetCloudAccountId,
      input.driveOrder === null ? null : JSON.stringify(input.driveOrder),
      [...ids]
    ]
  );
}

export async function completeSubscriptionAutomatically(
  client: PoolClient,
  subscriptionId: number
): Promise<{
  title: string;
  media_type: MediaType;
  season_number: number;
} | null> {
  const result = await client.query<{
    title: string;
    media_type: MediaType;
    season_number: number;
  }>(
    `update subscription
     set status = 'completed', completion_mode = 'automatic'
     where id = $1 and status = 'active'
     returning title, media_type, season_number`,
    [subscriptionId]
  );
  return result.rows[0] ?? null;
}

export async function completeSubscriptionsManually(
  client: PoolClient,
  ids: readonly number[]
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await client.query(
    `update subscription
     set status = 'completed', completion_mode = 'manual'
     where id = any($1::bigint[]) and status = 'active'`,
    [[...ids]]
  );
}

export async function findSubscriptionsWithSourcesForDelete(
  client: PoolClient,
  ids: readonly number[]
): Promise<{
  subscriptions: SubscriptionRow[];
  sourcesBySubscription: Map<number, SubscriptionSourceRow[]>;
}> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    return { subscriptions: [], sourcesBySubscription: new Map() };
  }
  const rows = await findSubscriptionsByIdsForUpdate(client, uniqueIds);
  if (rows.length === 0) {
    return { subscriptions: [], sourcesBySubscription: new Map() };
  }
  const sourceRows = await client.query<SubscriptionSourceRow>(
    `select subscription_id, metadata_source, media_type, external_id,
            source_season_number, subscriber_source, subscriber_name,
            created_at
     from subscription_source
     where subscription_id = any($1::bigint[])
     order by subscription_id, created_at, id`,
    [rows.map((row) => row.id)]
  );
  const sourcesBySubscription = new Map<number, SubscriptionSourceRow[]>();
  for (const source of sourceRows.rows) {
    const list = sourcesBySubscription.get(source.subscription_id) ?? [];
    list.push(source);
    sourcesBySubscription.set(source.subscription_id, list);
  }
  return { subscriptions: rows, sourcesBySubscription };
}

export async function deleteSubscriptionsByIds(
  client: PoolClient,
  ids: readonly number[]
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await client.query(
    "delete from subscription where id = any($1::bigint[])",
    [[...ids]]
  );
}

export async function deleteSubscriptionById(
  client: PoolClient,
  id: number
): Promise<void> {
  await client.query("delete from subscription where id = $1", [id]);
}

export async function findSubscriptionIdByCanonical(
  canonical: CanonicalSubscriptionIdentity,
  seasonNumbers: readonly number[]
): Promise<number | null> {
  if (seasonNumbers.length === 0) {
    return null;
  }
  const result = await query<{ id: number }>(
    `select id from subscription
     where metadata_source = $1 and external_id = $2
       and media_type = $3 and season_number = any($4::int[])
       and status in ('active', 'completed')
     order by case when status = 'active' then 0 else 1 end, id
     limit 1`,
    [
      canonical.metadataSource,
      canonical.externalId,
      canonical.mediaType,
      [...seasonNumbers]
    ]
  );
  return result.rows[0]?.id ?? null;
}

export async function findSubscriptionIdBySource(
  source: SubscriptionSourceIdentity,
  seasonNumber: number
): Promise<number | null> {
  const result = await query<{ id: number }>(
    `select id from subscription
     where metadata_source = $1 and external_id = $2
       and media_type = $3 and season_number = $4
       and status in ('active', 'completed')
     order by case when status = 'active' then 0 else 1 end, id
     limit 1`,
    [
      source.metadataSource,
      source.externalId,
      source.mediaType,
      seasonNumber
    ]
  );
  return result.rows[0]?.id ?? null;
}

export async function attachMediaItemToSubscriptions(
  client: PoolClient,
  input: {
    metadataSource: string;
    externalId: string;
    mediaType?: MediaType;
    mediaItemId: number;
  }
): Promise<void> {
  await client.query(
    `update subscription
     set media_item_id = $1
     where metadata_source = $2 and external_id = $3
       and ($4::text is null or media_type = $4)
       and media_item_id is distinct from $1`,
    [
      input.mediaItemId,
      input.metadataSource,
      input.externalId,
      input.mediaType ?? null
    ]
  );
}

export async function loadMediaItemId(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity
): Promise<number | null> {
  const result = await client.query<{ id: number }>(
    `select id from media_item
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [
      canonical.metadataSource,
      canonical.mediaType,
      canonical.externalId
    ]
  );
  return result.rows[0]?.id ?? null;
}

export async function findSourceSubscriptionForMigration(
  client: PoolClient,
  id: number
): Promise<SubscriptionRow | null> {
  const result = await client.query<SubscriptionRow>(
    `select s.id, s.metadata_source, s.external_id, s.media_item_id,
            s.media_type, s.season_number, s.title, s.year, s.status,
            s.completion_mode, s.target_cloud_account_id,
            ca.display_name as target_account_name,
            s.drive_order, s.subscriber_source, s.subscriber_name, s.created_at
     from subscription s
     left join cloud_account ca on ca.id = s.target_cloud_account_id
     where s.id = $1 and s.status in ('active', 'completed')
     for update of s`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function findSourceSubscriptionsWithAccount(
  source: SubscriptionSourceIdentity
): Promise<SubscriptionRow[]> {
  const result = await query<SubscriptionRow>(
    `select s.id, s.metadata_source, s.external_id, s.media_item_id,
            s.media_type, s.season_number, s.title, s.year, s.status,
            s.completion_mode, s.target_cloud_account_id,
            ca.display_name as target_account_name,
            s.drive_order, s.subscriber_source, s.subscriber_name, s.created_at
     from subscription s
     left join cloud_account ca on ca.id = s.target_cloud_account_id
     where s.metadata_source = $1 and s.media_type = $2
       and s.external_id = $3
       and s.status in ('active', 'completed')
     order by s.season_number, s.id`,
    [source.metadataSource, source.mediaType, source.externalId]
  );
  return result.rows;
}

export async function findCanonicalSubscriptionsForMigration(
  client: PoolClient,
  canonical: CanonicalSubscriptionIdentity,
  seasonNumbers: readonly number[]
): Promise<SubscriptionRow[]> {
  if (seasonNumbers.length === 0) {
    return [];
  }
  const result = await client.query<SubscriptionRow>(
    `select s.id, s.metadata_source, s.external_id, s.media_item_id,
            s.media_type, s.season_number, s.title, s.year, s.status,
            s.completion_mode, s.target_cloud_account_id,
            ca.display_name as target_account_name,
            s.drive_order, s.subscriber_source, s.subscriber_name, s.created_at
     from subscription s
     left join cloud_account ca on ca.id = s.target_cloud_account_id
     where s.metadata_source = $1 and s.media_type = $2
       and s.external_id = $3
       and s.season_number = any($4::int[])
       and s.status in ('active', 'completed')
     order by s.season_number, s.id
     for update of s`,
    [
      canonical.metadataSource,
      canonical.mediaType,
      canonical.externalId,
      [...seasonNumbers]
    ]
  );
  return result.rows;
}

export async function upsertSubscriptionSettingsConflict(
  client: PoolClient,
  input: {
    linkId: number;
    sourceSubscriptionId: number;
    detail: Record<string, unknown>;
  }
): Promise<void> {
  const existing = await client.query<{ id: number }>(
    `select id from link_conflict
     where media_external_link_id = $1
       and kind = 'subscription_settings'
       and status = 'open'
       and detail->>'sourceSubscriptionId' = $2
     order by id
     limit 1
     for update`,
    [input.linkId, String(input.sourceSubscriptionId)]
  );
  if (existing.rows[0]) {
    await client.query(
      `update link_conflict set detail = $1::jsonb where id = $2`,
      [JSON.stringify(input.detail), existing.rows[0].id]
    );
  } else {
    await client.query(
      `insert into link_conflict (
         media_external_link_id, kind, status, detail
       ) values ($1, 'subscription_settings', 'open', $2::jsonb)`,
      [input.linkId, JSON.stringify(input.detail)]
    );
  }
  await client.query(
    `update media_external_link
     set link_status = 'conflict'
     where id = $1`,
    [input.linkId]
  );
}
