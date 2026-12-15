import "server-only";
import {
  canonicalSeasonsForSourceSeason,
  type CanonicalSeasonMapping,
  type DriveOrder,
  type MediaType
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { writeAuditLog } from "./audit.server";
import { query, withTransaction } from "./db.server";
import { mergeLinkedMediaLibrary } from "./library-merge.server";
import {
  moveSubscriptionSources,
  moveSubscriptionTasks,
  resolveMediaIdentity,
  type CanonicalIdentity,
  type CrossSourceIdentity,
  type MediaIdentityResolution
} from "./media-links.server";
import { getSettings, type AppSettings } from "./settings.server";

export interface CrossSourceReconcileResult {
  processed: number;
  linked: number;
  subscriptionsMerged: number;
  librariesMerged: number;
  conflicts: number;
  skipped: number;
}

interface SourceSubscriptionRow {
  id: number;
  metadata_source: string;
  external_id: string;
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

interface CanonicalSubscriptionRow extends SourceSubscriptionRow {
  media_item_id: number | null;
}

export async function reconcileLegacyCrossSourceData(
  options: { actor?: string; limit?: number } = {}
): Promise<CrossSourceReconcileResult> {
  const settings = await getSettings();
  const actor = options.actor ?? "system:reconcile";
  const limit = Math.max(1, Math.min(500, options.limit ?? 200));
  const work = await query<{
    metadata_source: string;
    media_type: MediaType;
    external_id: string;
  }>(
    `select distinct metadata_source, media_type, external_id
     from (
       select metadata_source, media_type, external_id
       from subscription
       where metadata_source <> 'tmdb'
         and status in ('active', 'completed')
       union all
       select metadata_source, media_type, external_id
       from media_item
       where metadata_source <> 'tmdb'
     ) work
     order by metadata_source, media_type, external_id
     limit $1`,
    [limit]
  );
  const result: CrossSourceReconcileResult = {
    processed: 0,
    linked: 0,
    subscriptionsMerged: 0,
    librariesMerged: 0,
    conflicts: 0,
    skipped: 0
  };

  for (const row of work.rows) {
    result.processed += 1;
    const identity: CrossSourceIdentity = {
      metadataSource: row.metadata_source,
      mediaType: row.media_type,
      externalId: row.external_id
    };
    try {
      const resolution = await resolveMediaIdentity(settings, identity, {
        lookup: true,
        persist: true,
        timeoutMs: 8_000
      });
      if (
        resolution.linkStatus !== "linked" ||
        !resolution.linkId ||
        !resolution.canonicalIdentity
      ) {
        result.skipped += 1;
        continue;
      }
      result.linked += 1;
      const subscriptionResult = await reconcileSourceSubscriptions({
        settings,
        resolution,
        actor
      });
      result.subscriptionsMerged += subscriptionResult.merged;
      result.conflicts += subscriptionResult.conflicts;
      result.skipped += subscriptionResult.skipped;

      const merge = await mergeLinkedMediaLibrary({
        settings,
        linkId: resolution.linkId,
        actor
      });
      if (merge.status === "merged") {
        result.librariesMerged += 1;
      } else if (merge.status === "conflict") {
        result.conflicts += 1;
      } else if (merge.status === "skipped") {
        result.skipped += 1;
      }
    } catch (error) {
      console.error("Cross-source reconciliation failed", identity, error);
      result.skipped += 1;
    }
  }
  return result;
}

async function reconcileSourceSubscriptions(input: {
  settings: AppSettings;
  resolution: MediaIdentityResolution;
  actor: string;
}): Promise<{ merged: number; conflicts: number; skipped: number }> {
  const canonical = input.resolution.canonicalIdentity;
  if (!canonical || !input.resolution.linkId) {
    return { merged: 0, conflicts: 0, skipped: 0 };
  }
  const sourceIdentity = input.resolution.requestIdentity;
  const sourceRows = await query<SourceSubscriptionRow>(
    `select s.id, s.metadata_source, s.external_id, s.media_type,
            s.season_number, s.title, s.year, s.status, s.completion_mode,
            s.target_cloud_account_id,
            ca.display_name as target_account_name,
            s.drive_order, s.subscriber_source, s.subscriber_name,
            s.created_at
     from subscription s
     left join cloud_account ca on ca.id = s.target_cloud_account_id
     where s.metadata_source = $1 and s.media_type = $2
       and s.external_id = $3
       and s.status in ('active', 'completed')
     order by s.season_number, s.id`,
    [
      sourceIdentity.metadataSource,
      sourceIdentity.mediaType,
      sourceIdentity.externalId
    ]
  );
  let merged = 0;
  let conflicts = 0;
  let skipped = 0;
  for (const sourceRow of sourceRows.rows) {
    const canonicalSeasons =
      sourceIdentity.mediaType === "movie"
        ? [0]
        : canonicalSeasonsForSourceSeason(
            input.resolution.seasonMappings,
            sourceRow.season_number
          );
    if (canonicalSeasons.length === 0) {
      skipped += 1;
      continue;
    }
    const outcome = await migrateSourceSubscription({
      resolution: input.resolution,
      canonical,
      sourceRow,
      canonicalSeasons,
      actor: input.actor
    });
    if (outcome === "merged") {
      merged += 1;
    } else if (outcome === "conflict") {
      conflicts += 1;
    } else {
      skipped += 1;
    }
  }
  return { merged, conflicts, skipped };
}

async function migrateSourceSubscription(input: {
  resolution: MediaIdentityResolution;
  canonical: CanonicalIdentity;
  sourceRow: SourceSubscriptionRow;
  canonicalSeasons: number[];
  actor: string;
}): Promise<"merged" | "conflict" | "noop"> {
  const linkId = input.resolution.linkId;
  const sourceIdentity = input.resolution.requestIdentity;
  if (!linkId) {
    return "noop";
  }
  return withTransaction(async (client) => {
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1)::bigint)",
      [
        `cross-source-subscription:${input.canonical.metadataSource}:` +
          `${input.canonical.mediaType}:${input.canonical.externalId}`
      ]
    );
    const sourceResult = await client.query<SourceSubscriptionRow>(
      `select s.id, s.metadata_source, s.external_id, s.media_type,
              s.season_number, s.title, s.year, s.status, s.completion_mode,
              s.target_cloud_account_id,
              ca.display_name as target_account_name,
              s.drive_order, s.subscriber_source, s.subscriber_name,
              s.created_at
       from subscription s
       left join cloud_account ca on ca.id = s.target_cloud_account_id
       where s.id = $1 and s.status in ('active', 'completed')
       for update of s`,
      [input.sourceRow.id]
    );
    const source = sourceResult.rows[0];
    if (!source) {
      return "noop";
    }
    const canonicalResult = await client.query<CanonicalSubscriptionRow>(
      `select s.id, s.media_item_id, s.metadata_source, s.external_id,
              s.media_type, s.season_number, s.title, s.year, s.status,
              s.completion_mode, s.target_cloud_account_id,
              ca.display_name as target_account_name,
              s.drive_order, s.subscriber_source, s.subscriber_name,
              s.created_at
       from subscription s
       left join cloud_account ca on ca.id = s.target_cloud_account_id
       where s.metadata_source = $1 and s.media_type = $2
         and s.external_id = $3
         and s.season_number = any($4::int[])
         and s.status in ('active', 'completed')
       order by s.season_number, s.id
       for update of s`,
      [
        input.canonical.metadataSource,
        input.canonical.mediaType,
        input.canonical.externalId,
        input.canonicalSeasons
      ]
    );
    const existing = new Map<number, CanonicalSubscriptionRow>();
    for (const row of canonicalResult.rows) {
      if (!existing.has(row.season_number)) {
        existing.set(row.season_number, row);
      }
    }
    const existingRows = [...existing.values()];
    if (
      existingRows.some(
        (row) => !sameSubscriptionSettings(row, source)
      )
    ) {
      await upsertSettingsConflict(client, {
        linkId,
        sourceIdentity,
        canonical: input.canonical,
        source,
        canonicalRows: existingRows
      });
      return "conflict";
    }

    const canonicalItem = await client.query<{ id: number }>(
      `select id from media_item
       where metadata_source = $1 and media_type = $2 and external_id = $3`,
      [
        input.canonical.metadataSource,
        input.canonical.mediaType,
        input.canonical.externalId
      ]
    );
    const canonicalMediaItemId = canonicalItem.rows[0]?.id ?? null;
    const finalRows: CanonicalSubscriptionRow[] = [];
    for (const canonicalSeason of input.canonicalSeasons) {
      let row = existing.get(canonicalSeason) ?? null;
      if (row) {
        const shouldPromote =
          source.status === "active" && row.status === "completed";
        if (
          shouldPromote ||
          (row.media_item_id === null && canonicalMediaItemId !== null)
        ) {
          const updated = await client.query<CanonicalSubscriptionRow>(
            `update subscription
             set status = $1,
                 completion_mode = $2,
                 media_item_id = coalesce($3, media_item_id),
                 updated_at = now()
             where id = $4
             returning id, media_item_id, metadata_source, external_id,
                       media_type, season_number, title, year, status,
                       completion_mode, target_cloud_account_id,
                       null::text as target_account_name, drive_order,
                       subscriber_source, subscriber_name, created_at`,
            [
              shouldPromote ? "active" : row.status,
              shouldPromote ? source.completion_mode : row.completion_mode,
              canonicalMediaItemId,
              row.id
            ]
          );
          row = updated.rows[0] ?? row;
        }
      } else {
        const inserted = await client.query<CanonicalSubscriptionRow>(
          `insert into subscription (
             metadata_source, external_id, media_item_id,
             media_type, season_number, title, year,
             target_cloud_account_id, drive_order, subscriber_source,
             subscriber_name, status, completion_mode, created_at
           ) values (
             $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12,
             $13, $14
           )
           returning id, media_item_id, metadata_source, external_id,
                     media_type, season_number, title, year, status,
                     completion_mode, target_cloud_account_id,
                     null::text as target_account_name, drive_order,
                     subscriber_source, subscriber_name, created_at`,
          [
            input.canonical.metadataSource,
            input.canonical.externalId,
            canonicalMediaItemId,
            input.canonical.mediaType,
            canonicalSeason,
            source.title,
            source.year,
            source.target_cloud_account_id,
            source.drive_order === null
              ? null
              : JSON.stringify(source.drive_order),
            source.subscriber_source,
            source.subscriber_name,
            source.status,
            source.completion_mode,
            source.created_at
          ]
        );
        row = inserted.rows[0] ?? null;
      }
      if (!row) {
        throw new Error("Canonical subscription migration failed.");
      }
      finalRows.push(row);
      await client.query(
        `insert into subscription_source (
           subscription_id, metadata_source, media_type, external_id,
           source_season_number, subscriber_source, subscriber_name,
           created_at
         ) values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (
           subscription_id, metadata_source, media_type, external_id,
           source_season_number
         ) do nothing`,
        [
          row.id,
          source.metadata_source,
          source.media_type,
          source.external_id,
          source.season_number,
          source.subscriber_source,
          source.subscriber_name,
          source.created_at
        ]
      );
    }
    const primary = finalRows[0];
    if (!primary) {
      throw new Error("Canonical subscription migration produced no rows.");
    }
    if (sourceResult.rows[0]?.id !== primary.id) {
      await moveSubscriptionSources(client, source.id, primary.id);
      await moveSubscriptionTasks(client, source.id, primary.id);
      await client.query("delete from subscription where id = $1", [source.id]);
    }
    await writeAuditLog(client, {
      entityType: "subscription",
      entityId: primary.id,
      action: "subscribe",
      actor: input.actor,
      detail: {
        migration: true,
        sourceSubscriptionId: source.id,
        sourceIdentity,
        sourceSeasonNumber: source.season_number,
        canonicalIdentity: input.canonical,
        canonicalSeasons: input.canonicalSeasons,
        canonicalSubscriptionIds: finalRows.map((row) => row.id),
        targetCloudAccountId: source.target_cloud_account_id,
        driveOrder: source.drive_order,
        status: source.status
      }
    });
    return "merged";
  });
}

async function upsertSettingsConflict(
  client: PoolClient,
  input: {
    linkId: number;
    sourceIdentity: CrossSourceIdentity;
    canonical: CanonicalIdentity;
    source: SourceSubscriptionRow;
    canonicalRows: CanonicalSubscriptionRow[];
  }
): Promise<void> {
  const detail = {
    sourceIdentity: input.sourceIdentity,
    canonicalIdentity: input.canonical,
    sourceSubscriptionId: input.source.id,
    canonicalSubscriptionIds: input.canonicalRows.map((row) => row.id),
    canonicalSubscriptionId: input.canonicalRows[0]?.id ?? null,
    sourceSeasonNumber: input.source.season_number,
    canonicalSeasons: input.canonicalRows.map((row) => row.season_number),
    sourceSettings: subscriptionSnapshot(input.source),
    canonicalSettings: input.canonicalRows[0]
      ? subscriptionSnapshot(input.canonicalRows[0])
      : null
  };
  const existing = await client.query<{ id: number }>(
    `select id from link_conflict
     where media_external_link_id = $1
       and kind = 'subscription_settings'
       and status = 'open'
       and detail->>'sourceSubscriptionId' = $2
     order by id
     limit 1
     for update`,
    [input.linkId, String(input.source.id)]
  );
  if (existing.rows[0]) {
    await client.query(
      `update link_conflict set detail = $1::jsonb where id = $2`,
      [JSON.stringify(detail), existing.rows[0].id]
    );
  } else {
    await client.query(
      `insert into link_conflict (
         media_external_link_id, kind, status, detail
       ) values ($1, 'subscription_settings', 'open', $2::jsonb)`,
      [input.linkId, JSON.stringify(detail)]
    );
  }
  await client.query(
    `update media_external_link
     set link_status = 'conflict'
     where id = $1`,
    [input.linkId]
  );
}

function subscriptionSnapshot(row: SourceSubscriptionRow) {
  return {
    subscriptionId: row.id,
    targetCloudAccountId: row.target_cloud_account_id,
    targetAccountName: row.target_account_name,
    driveOrder: row.drive_order
  };
}

function sameSubscriptionSettings(
  left: SourceSubscriptionRow,
  right: SourceSubscriptionRow
): boolean {
  return (
    left.target_cloud_account_id === right.target_cloud_account_id &&
    stableJson(left.drive_order) === stableJson(right.drive_order)
  );
}

function stableJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
