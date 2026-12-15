import "server-only";
import {
  AppError,
  canonicalSeasonsForSourceSeason,
  canonicalSeasonsForSourceSeasons,
  sourceSeasonsForCanonicalSeasons,
  SYSTEM_SUBSCRIPTION_SOURCE,
  type CanonicalSeasonMapping,
  type DriveOrder,
  type MediaType,
  type SeasonSubscriptionToggle
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { writeAuditLog } from "./audit.server";
import { query, withTransaction } from "./db.server";
import {
  resolveMediaIdentity,
  resolveMediaIdentityForWrite,
  type CanonicalIdentity,
  type CrossSourceIdentity,
  type MediaIdentityResolution
} from "./media-links.server";
import { syncEpisodes } from "./media.server";
import {
  resolveSubscriptionMetadata,
  type ResolvedSubscriptionMetadata
} from "./subscription-resolution.server";
import type { AppSettings } from "./settings.server";

export interface SubscriptionWriteIdentity {
  source: string;
  externalId: string;
  mediaType: MediaType;
}

export interface CreatedSubscriptionRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  title: string;
  year: number | null;
  created?: boolean;
  [key: string]: unknown;
}

interface CanonicalWritePlan {
  resolution: MediaIdentityResolution;
  canonicalIdentity: CanonicalIdentity;
  sourceSeasons: number[];
  canonicalSeasons: number[];
  canonicalSeasonsBySourceSeason: Map<number, number[]>;
  sourceSeasonsByCanonicalSeason: Map<number, number[]>;
  resolved: ResolvedSubscriptionMetadata;
}

interface ExistingSubscriptionRow {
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
  drive_order: unknown;
  subscriber_source: string;
  subscriber_name: string | null;
}

interface SubscriptionSourceSnapshot {
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
  source_season_number: number;
  subscriber_source: string;
  subscriber_name: string | null;
  created_at: Date;
}

export async function createSubscriptionsForSeasons(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  seasonNumbers: readonly number[];
  targetCloudAccountId: number | null;
  driveOrder: DriveOrder | null;
  subscriberSource: string;
  subscriberName: string | null;
  actor?: string;
}): Promise<{ subscriptions: CreatedSubscriptionRow[] }> {
  const requestedSeasons =
    input.identity.mediaType === "movie"
      ? [0]
      : [...new Set(input.seasonNumbers)].sort(
          (left, right) => left - right
        );
  const plan = await buildCanonicalWritePlan(input.settings, input.identity, {
    sourceSeasons: requestedSeasons
  });
  const subscriberName = normalizeSubscriberName(
    input.subscriberSource,
    input.subscriberName
  );
  const actor = input.actor ?? subscriberName ?? input.subscriberSource;
  const subscriptions = await withTransaction(async (client) => {
    await lockCanonicalSubscriptions(client, plan.canonicalIdentity);
    return ensureCanonicalRowsForPlan(client, {
      plan,
      targetCloudAccountId: input.targetCloudAccountId,
      driveOrder: input.driveOrder,
      subscriberSource: input.subscriberSource,
      subscriberName,
      actor,
      sourceSeasonsByCanonicalSeason: plan.sourceSeasonsByCanonicalSeason
    });
  });
  return { subscriptions };
}

export async function reconcileSubscriptionSeasons(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  seasons: readonly SeasonSubscriptionToggle[];
  subscriberName: string | null;
  actor?: string;
}): Promise<{
  subscriptions: CreatedSubscriptionRow[];
  createdSeasons: number[];
  removedSeasons: number[];
  unchangedSeasons: number[];
}> {
  if (input.identity.mediaType !== "tv") {
    throw new AppError("VALIDATION_ERROR", "电影订阅不支持按季对账。");
  }
  const resolution = await resolveMediaIdentityForWrite(
    input.settings,
    toCrossSourceIdentity(input.identity)
  );
  const canonicalIdentity = resolution.canonicalIdentity!;
  const desiredSubscribedSourceSeasons = input.seasons
    .filter((toggle) => toggle.subscribed)
    .map((toggle) => toggle.seasonNumber);
  if (
    !resolution.isCanonical &&
    input.seasons.some(
      (toggle) =>
        toggle.subscribed &&
        canonicalSeasonsForSourceSeason(
          resolution.seasonMappings,
          toggle.seasonNumber
        ).length === 0
    )
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      "所选来源季尚未映射到 TMDB 季，请先重新匹配。"
    );
  }
  const desiredCanonicalSeasons = resolution.isCanonical
    ? desiredSubscribedSourceSeasons
    : canonicalSeasonsForSourceSeasons(
        resolution.seasonMappings,
        desiredSubscribedSourceSeasons
      );
  let resolved: ResolvedSubscriptionMetadata | null = null;
  if (desiredCanonicalSeasons.length > 0) {
    resolved = await resolveSubscriptionMetadata(
      input.settings,
      {
        source: canonicalIdentity.metadataSource,
        externalId: canonicalIdentity.externalId,
        mediaType: "tv"
      },
      {
        seasonNumbers: desiredCanonicalSeasons,
        includeEpisodes: true
      }
    );
  }

  const subscriberName = normalizeSubscriberName(
    SYSTEM_SUBSCRIPTION_SOURCE,
    input.subscriberName
  );
  const actor =
    input.actor ?? subscriberName ?? SYSTEM_SUBSCRIPTION_SOURCE;

  return withTransaction(async (client) => {
    await lockCanonicalSubscriptions(client, canonicalIdentity);
    const canonicalRows = await client.query<ExistingSubscriptionRow>(
      `select id, metadata_source, external_id, media_type, season_number,
              title, year, status, completion_mode,
              target_cloud_account_id, drive_order,
              subscriber_source, subscriber_name
       from subscription
       where metadata_source = $1 and external_id = $2 and media_type = 'tv'
         and status in ('active', 'completed')
       order by season_number,
                case when status = 'active' then 0 else 1 end,
                updated_at desc, id desc`,
      [canonicalIdentity.metadataSource, canonicalIdentity.externalId]
    );
    const canonicalBySeason = new Map<number, ExistingSubscriptionRow>();
    for (const row of canonicalRows.rows) {
      if (!canonicalBySeason.has(row.season_number)) {
        canonicalBySeason.set(row.season_number, row);
      }
    }
    const desiredCanonicalSet = new Set(desiredCanonicalSeasons);
    const currentCanonicalSeasons = [...canonicalBySeason.keys()].sort(
      (left, right) => left - right
    );
    const removeCanonicalSeasons = currentCanonicalSeasons.filter(
      (season) => !desiredCanonicalSet.has(season)
    );
    if (removeCanonicalSeasons.length > 0) {
      const ids = canonicalRows.rows
        .filter((row) =>
          removeCanonicalSeasons.includes(row.season_number)
        )
        .map((row) => row.id);
      await deleteSubscriptionsWithAudit(client, ids, actor, {
        reason: "season_toggle_off",
        requestIdentity: input.identity
      });
    }

    let ensuredRows: CreatedSubscriptionRow[] = [];
    if (desiredCanonicalSeasons.length > 0) {
      if (!resolved) {
        throw new AppError(
          "VALIDATION_ERROR",
          "订阅状态已变化，请重新打开订阅弹窗后重试。"
        );
      }
      const createPlan = await rebuildPlanForExistingResolution({
        settings: input.settings,
        identity: input.identity,
        resolution,
        sourceSeasons: resolution.isCanonical
          ? desiredCanonicalSeasons
          : desiredSubscribedSourceSeasons,
        resolved
      });
      const inherited = canonicalRows.rows[0] ?? null;
      ensuredRows = await ensureCanonicalRowsForPlan(client, {
        plan: createPlan,
        targetCloudAccountId: inherited?.target_cloud_account_id ?? null,
        driveOrder: inherited?.drive_order ?? null,
        subscriberSource: SYSTEM_SUBSCRIPTION_SOURCE,
        subscriberName,
        actor,
        sourceSeasonsByCanonicalSeason:
          createPlan.sourceSeasonsByCanonicalSeason
      });
    }
    const createdRows = ensuredRows.filter((row) => row.created);
    const createdCanonicalSeasons = createdRows.map(
      (row) => row.season_number
    );
    const mapCanonicalSeasons = (seasons: readonly number[]) =>
      resolution.isCanonical
        ? [...seasons]
        : sourceSeasonsForCanonicalSeasons(
            resolution.seasonMappings,
            seasons
          );
    const createdSeasons = mapCanonicalSeasons(createdCanonicalSeasons);
    const removedSeasons = mapCanonicalSeasons(removeCanonicalSeasons);
    const createdSet = new Set(createdSeasons);
    const removedSet = new Set(removedSeasons);
    const unchangedSeasons = input.seasons
      .filter((toggle) =>
        toggle.subscribed
          ? !createdSet.has(toggle.seasonNumber)
          : !removedSet.has(toggle.seasonNumber)
      )
      .map((toggle) => toggle.seasonNumber)
      .sort((left, right) => left - right);
    return {
      subscriptions: createdRows,
      createdSeasons,
      removedSeasons,
      unchangedSeasons
    };
  });
}

export async function ensureSubscriptionFromMetadata(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  subscriberSource: string;
  subscriberName: string | null;
  seasonNumbers?: readonly number[];
}): Promise<{
  status: "subscribed" | "existing";
  subscriptionId: number;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber: number;
  seasonNumbers: number[];
  title: string;
  year: number | null;
}> {
  const plan = await buildCanonicalWritePlan(
    input.settings,
    input.identity,
    input.seasonNumbers
      ? { sourceSeasons: input.seasonNumbers }
      : {}
  );
  const subscriberName = normalizeSubscriberName(
    input.subscriberSource,
    input.subscriberName
  );
  const actor = subscriberName ?? input.subscriberSource;
  const result = await withTransaction(async (client) => {
    await lockCanonicalSubscriptions(client, plan.canonicalIdentity);
    const rows = await ensureCanonicalRowsForPlan(client, {
      plan,
      targetCloudAccountId: null,
      driveOrder: null,
      subscriberSource: input.subscriberSource,
      subscriberName,
      actor,
      sourceSeasonsByCanonicalSeason: plan.sourceSeasonsByCanonicalSeason
    });
    return rows;
  });
  const primary = result[0];
  if (!primary) {
    throw new AppError("INTERNAL_ERROR", "订阅创建失败。");
  }
  const created = result.some((row) => row.created);
  return {
    status: created ? "subscribed" : "existing",
    subscriptionId: primary.id,
    metadataSource: plan.canonicalIdentity.metadataSource,
    externalId: plan.canonicalIdentity.externalId,
    mediaType: plan.canonicalIdentity.mediaType,
    seasonNumber: primary.season_number,
    seasonNumbers: result.map((row) => row.season_number),
    title: plan.resolved.title,
    year: plan.resolved.year
  };
}

export async function cancelSubscriptions(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  seasonNumber?: number;
  actor: string;
}): Promise<{ deletedSeasons: number[] }> {
  const resolution = await resolveMediaIdentity(
    input.settings,
    toCrossSourceIdentity(input.identity),
    { lookup: true, persist: false }
  );
  const canonicalIdentity = resolution.canonicalIdentity;
  const transactionResult = await withTransaction(async (client) => {
    const deletedCanonicalSeasons: number[] = [];
    const deletedRequestSourceSeasons: number[] = [];
    if (canonicalIdentity) {
      await lockCanonicalSubscriptions(client, canonicalIdentity);
      let canonicalSeasons: number[] | null = null;
      if (input.identity.mediaType === "movie") {
        canonicalSeasons = [0];
      } else if (resolution.isCanonical) {
        canonicalSeasons =
          input.seasonNumber === undefined ? null : [input.seasonNumber];
      } else if (input.seasonNumber !== undefined) {
        canonicalSeasons = canonicalSeasonsForSourceSeason(
          resolution.seasonMappings,
          input.seasonNumber
        );
      } else if (resolution.seasonMappings.length > 0) {
        canonicalSeasons = canonicalSeasonsForSourceSeasons(
          resolution.seasonMappings,
          resolution.seasonMappings.map(
            (mapping) => mapping.sourceSeasonNumber
          )
        );
      } else {
        canonicalSeasons = [];
      }
      if (canonicalSeasons === null || canonicalSeasons.length > 0) {
        const params: unknown[] = [
          canonicalIdentity.metadataSource,
          canonicalIdentity.externalId,
          canonicalIdentity.mediaType
        ];
        let seasonClause = "";
        if (canonicalSeasons !== null) {
          params.push(canonicalSeasons);
          seasonClause = " and season_number = any($4::int[])";
        }
        const rows = await client.query<{ id: number; season_number: number }>(
          `select id, season_number
           from subscription
           where metadata_source = $1 and external_id = $2
             and media_type = $3
             and status in ('active', 'completed')${seasonClause}
           order by season_number`,
          params
        );
        if (rows.rows.length > 0) {
          await deleteSubscriptionsWithAudit(
            client,
            rows.rows.map((row) => row.id),
            input.actor,
            {
              reason: "cancel_from_source",
              requestIdentity: input.identity,
              requestedSeasonNumber: input.seasonNumber ?? null
            }
          );
          deletedCanonicalSeasons.push(
            ...rows.rows.map((row) => row.season_number)
          );
        }
      }
      if (!resolution.isCanonical) {
        const removedSourceSeasons = await deleteLegacySourceSubscriptions(
          client,
          input.identity,
          input.seasonNumber === undefined ? null : [input.seasonNumber],
          input.actor
        );
        deletedRequestSourceSeasons.push(...removedSourceSeasons);
      }
      if (deletedCanonicalSeasons.length > 0) {
        const linkedRemovedSourceSeasons =
          await deleteLinkedLegacySources(
            client,
            canonicalIdentity,
            deletedCanonicalSeasons,
            input.actor
          );
        deletedRequestSourceSeasons.push(
          ...linkedRemovedSourceSeasons.filter((removed) =>
            sourceIdentityKey(removed.metadataSource, removed.mediaType, removed.externalId) ===
            sourceIdentityKey(
              input.identity.source,
              input.identity.mediaType,
              input.identity.externalId
            )
          ).flatMap((removed) => removed.seasonNumbers)
        );
      }
    } else {
      const found = await deleteLegacySourceSubscriptions(
        client,
        input.identity,
        input.seasonNumber === undefined ? null : [input.seasonNumber],
        input.actor
      );
      deletedRequestSourceSeasons.push(...found);
    }
    return {
      deletedCanonicalSeasons,
      deletedRequestSourceSeasons
    };
  });
  const deletedSeasonSet = new Set<number>();
  const mappedCanonicalSeasons =
    !resolution.isCanonical &&
    resolution.seasonMappings.length > 0
      ? sourceSeasonsForCanonicalSeasons(
          resolution.seasonMappings,
          transactionResult.deletedCanonicalSeasons
        )
      : transactionResult.deletedCanonicalSeasons;
  for (const season of mappedCanonicalSeasons) {
    deletedSeasonSet.add(season);
  }
  if (!resolution.isCanonical) {
    for (const season of transactionResult.deletedRequestSourceSeasons) {
      deletedSeasonSet.add(season);
    }
  }
  const deletedSeasons = [...deletedSeasonSet].sort(
    (left, right) => left - right
  );
  if (
    transactionResult.deletedCanonicalSeasons.length === 0 &&
    transactionResult.deletedRequestSourceSeasons.length === 0
  ) {
    throw new AppError("VALIDATION_ERROR", "没有可取消的订阅。");
  }
  return { deletedSeasons };
}

export async function updateSubscriptionTarget(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  targetCloudAccountId: number | null;
  actor: string;
}): Promise<{ updatedSeasons: number[] }> {
  const result = await mutateLinkedSubscriptions(
    input,
    "target",
    async (client, ids) => {
    await client.query(
      `update subscription
       set target_cloud_account_id = $1
       where id = any($2::bigint[]) and status = 'active'`,
      [input.targetCloudAccountId, ids]
    );
    }
  );
  if (result.updatedSeasons.length === 0) {
    throw new AppError("VALIDATION_ERROR", "没有可修改的活跃订阅。");
  }
  return result;
}

export async function updateSubscriptionOrder(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  driveOrder: DriveOrder | null;
  actor: string;
}): Promise<{ updatedSeasons: number[] }> {
  const result = await mutateLinkedSubscriptions(
    input,
    "order",
    async (client, ids) => {
    await client.query(
      `update subscription
       set drive_order = $1::jsonb
       where id = any($2::bigint[]) and status = 'active'`,
      [
        input.driveOrder ? JSON.stringify(input.driveOrder) : null,
        ids
      ]
    );
    }
  );
  if (result.updatedSeasons.length === 0) {
    throw new AppError("VALIDATION_ERROR", "没有可修改的活跃订阅。");
  }
  return result;
}

export async function ignoreRemainingSubscriptions(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  seasonNumber?: number;
  actor: string;
}): Promise<{ ignoredSeasons: number[] }> {
  const result = await mutateLinkedSubscriptions(
    input,
    "ignore",
    async (client, ids) => {
      await client.query(
        `update subscription
         set status = 'completed', completion_mode = 'manual'
         where id = any($1::bigint[]) and status = 'active'`,
        [ids]
      );
    },
    input.seasonNumber
  );
  if (result.updatedSeasons.length === 0) {
    throw new AppError("VALIDATION_ERROR", "没有可忽略剩余的活跃订阅。");
  }
  return { ignoredSeasons: result.updatedSeasons };
}

export async function findPluginSubscription(input: {
  settings: AppSettings;
  identity: CrossSourceIdentity;
  seasonNumber: number;
}): Promise<number | null> {
  const resolution = await resolveMediaIdentity(
    input.settings,
    input.identity,
    { lookup: false }
  );
  const canonical = resolution.canonicalIdentity;
  let seasons: number[] | null = null;
  if (canonical) {
    if (input.identity.mediaType === "movie") {
      seasons = [0];
    } else if (resolution.isCanonical) {
      seasons = [input.seasonNumber];
    } else {
      seasons = canonicalSeasonsForSourceSeason(
        resolution.seasonMappings,
        input.seasonNumber
      );
    }
  }
  if (canonical && seasons && seasons.length > 0) {
    const row = await query<{ id: number }>(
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
        seasons
      ]
    );
    if (row.rows[0]) {
      return row.rows[0].id;
    }
  }
  const fallback = await query<{ id: number }>(
    `select id from subscription
     where metadata_source = $1 and external_id = $2
       and media_type = $3 and season_number = $4
       and status in ('active', 'completed')
     order by case when status = 'active' then 0 else 1 end, id
     limit 1`,
    [
      input.identity.metadataSource,
      input.identity.externalId,
      input.identity.mediaType,
      input.seasonNumber
    ]
  );
  return fallback.rows[0]?.id ?? null;
}

async function buildCanonicalWritePlan(
  settings: AppSettings,
  identity: SubscriptionWriteIdentity,
  options: { sourceSeasons?: readonly number[] }
): Promise<CanonicalWritePlan> {
  const resolution = await resolveMediaIdentityForWrite(
    settings,
    toCrossSourceIdentity(identity)
  );
  const canonicalIdentity = resolution.canonicalIdentity!;
  if (identity.mediaType === "movie") {
    if (
      options.sourceSeasons &&
      (options.sourceSeasons.length !== 1 || options.sourceSeasons[0] !== 0)
    ) {
      throw new AppError("VALIDATION_ERROR", "电影订阅必须使用 season 0。");
    }
    const resolved = await resolveSubscriptionMetadata(
      settings,
      {
        source: canonicalIdentity.metadataSource,
        externalId: canonicalIdentity.externalId,
        mediaType: "movie"
      },
      { includeEpisodes: false }
    );
    return {
      resolution,
      canonicalIdentity,
      sourceSeasons: [0],
      canonicalSeasons: [0],
      canonicalSeasonsBySourceSeason: new Map([[0, [0]]]),
      sourceSeasonsByCanonicalSeason: new Map([[0, [0]]]),
      resolved
    };
  }

  if (resolution.isCanonical) {
    const requested = options.sourceSeasons
      ? [...new Set(options.sourceSeasons)].sort(
          (left, right) => left - right
        )
      : null;
    const resolved = await resolveSubscriptionMetadata(
      settings,
      {
        source: canonicalIdentity.metadataSource,
        externalId: canonicalIdentity.externalId,
        mediaType: "tv"
      },
      requested
        ? { seasonNumbers: requested, includeEpisodes: true }
        : { includeEpisodes: true }
    );
    const canonicalSeasons = resolved.seasons
      .map((season) => season.seasonNumber)
      .sort((left, right) => left - right);
    const sourceSeasons = requested ?? canonicalSeasons;
    return {
      resolution,
      canonicalIdentity,
      sourceSeasons,
      canonicalSeasons,
      canonicalSeasonsBySourceSeason: new Map(
        sourceSeasons.map((season) => [season, [season]])
      ),
      sourceSeasonsByCanonicalSeason: new Map(
        canonicalSeasons.map((season) => [season, [season]])
      ),
      resolved
    };
  }

  const mappings = resolution.seasonMappings;
  const requested = options.sourceSeasons
    ? [...new Set(options.sourceSeasons)].sort(
        (left, right) => left - right
      )
    : mappings.map((mapping) => mapping.sourceSeasonNumber);
  const canonicalSeasonsBySourceSeason = new Map<number, number[]>();
  for (const sourceSeason of requested) {
    const canonicalSeasons = canonicalSeasonsForSourceSeason(
      mappings,
      sourceSeason
    );
    if (canonicalSeasons.length === 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        `来源第 ${sourceSeason} 季尚未映射到 TMDB 季，请先重新匹配。`
      );
    }
    canonicalSeasonsBySourceSeason.set(sourceSeason, canonicalSeasons);
  }
  const canonicalSeasons = canonicalSeasonsForSourceSeasons(
    mappings,
    requested
  );
  if (canonicalSeasons.length === 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      "没有可订阅的 TMDB 季。"
    );
  }
  const resolved = await resolveSubscriptionMetadata(
    settings,
    {
      source: canonicalIdentity.metadataSource,
      externalId: canonicalIdentity.externalId,
      mediaType: "tv"
    },
    { seasonNumbers: canonicalSeasons, includeEpisodes: true }
  );
  const sourceSeasonsByCanonicalSeason = new Map<number, number[]>();
  for (const [sourceSeason, mapped] of canonicalSeasonsBySourceSeason) {
    for (const canonicalSeason of mapped) {
      const values =
        sourceSeasonsByCanonicalSeason.get(canonicalSeason) ?? [];
      values.push(sourceSeason);
      sourceSeasonsByCanonicalSeason.set(
        canonicalSeason,
        values.sort((left, right) => left - right)
      );
    }
  }
  return {
    resolution,
    canonicalIdentity,
    sourceSeasons: requested,
    canonicalSeasons,
    canonicalSeasonsBySourceSeason,
    sourceSeasonsByCanonicalSeason,
    resolved
  };
}

async function rebuildPlanForExistingResolution(input: {
  settings: AppSettings;
  identity: SubscriptionWriteIdentity;
  resolution: MediaIdentityResolution;
  sourceSeasons: readonly number[];
  resolved: ResolvedSubscriptionMetadata;
}): Promise<CanonicalWritePlan> {
  const canonicalIdentity = input.resolution.canonicalIdentity!;
  const canonicalSeasonsBySourceSeason = new Map<number, number[]>();
  for (const sourceSeason of input.sourceSeasons) {
    canonicalSeasonsBySourceSeason.set(
      sourceSeason,
      input.resolution.isCanonical
        ? [sourceSeason]
        : canonicalSeasonsForSourceSeason(
            input.resolution.seasonMappings,
            sourceSeason
          )
    );
  }
  const canonicalSeasons = [
    ...new Set(
      [...canonicalSeasonsBySourceSeason.values()].flat()
    )
  ].sort((left, right) => left - right);
  const missing = canonicalSeasons.filter(
    (season) =>
      !input.resolved.seasons.some(
        (candidate) => candidate.seasonNumber === season
      )
  );
  if (missing.length > 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      "订阅状态已变化，请重新打开订阅弹窗后重试。"
    );
  }
  const sourceSeasonsByCanonicalSeason = new Map<number, number[]>();
  for (const [sourceSeason, mapped] of canonicalSeasonsBySourceSeason) {
    for (const canonicalSeason of mapped) {
      const values =
        sourceSeasonsByCanonicalSeason.get(canonicalSeason) ?? [];
      values.push(sourceSeason);
      sourceSeasonsByCanonicalSeason.set(
        canonicalSeason,
        values.sort((left, right) => left - right)
      );
    }
  }
  return {
    resolution: input.resolution,
    canonicalIdentity,
    sourceSeasons: [...input.sourceSeasons],
    canonicalSeasons,
    canonicalSeasonsBySourceSeason,
    sourceSeasonsByCanonicalSeason,
    resolved: input.resolved
  };
}

async function ensureCanonicalRowsForPlan(
  client: PoolClient,
  input: {
    plan: CanonicalWritePlan;
    targetCloudAccountId: number | null;
    driveOrder: unknown;
    subscriberSource: string;
    subscriberName: string | null;
    actor: string;
    sourceSeasonsByCanonicalSeason: Map<number, number[]>;
  }
): Promise<CreatedSubscriptionRow[]> {
  const mediaItem = await client.query<{ id: number }>(
    `select id from media_item
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [
      input.plan.canonicalIdentity.metadataSource,
      input.plan.canonicalIdentity.mediaType,
      input.plan.canonicalIdentity.externalId
    ]
  );
  const mediaItemId = mediaItem.rows[0]?.id ?? null;
  const existingResult = await client.query<ExistingSubscriptionRow>(
    `select id, metadata_source, external_id, media_type, season_number,
            title, year, status, completion_mode,
            target_cloud_account_id, drive_order,
            subscriber_source, subscriber_name
     from subscription
     where metadata_source = $1 and external_id = $2 and media_type = $3
       and season_number = any($4::int[])
       and status in ('active', 'completed')
     order by case when status = 'active' then 0 else 1 end,
              updated_at desc, id desc`,
    [
      input.plan.canonicalIdentity.metadataSource,
      input.plan.canonicalIdentity.externalId,
      input.plan.canonicalIdentity.mediaType,
      input.plan.canonicalSeasons
    ]
  );
  const existingBySeason = new Map<number, ExistingSubscriptionRow>();
  for (const row of existingResult.rows) {
    if (!existingBySeason.has(row.season_number)) {
      existingBySeason.set(row.season_number, row);
    }
  }
  const result: CreatedSubscriptionRow[] = [];
  const driveOrderJson =
    input.driveOrder === null || input.driveOrder === undefined
      ? null
      : JSON.stringify(input.driveOrder);
  for (const canonicalSeason of input.plan.canonicalSeasons) {
    let row = existingBySeason.get(canonicalSeason) ?? null;
    let created = false;
    if (!row) {
      if (
        input.plan.canonicalIdentity.mediaType === "tv"
      ) {
        const season = input.plan.resolved.seasons.find(
          (candidate) => candidate.seasonNumber === canonicalSeason
        );
        if (!season || season.episodes.length === 0) {
          throw new AppError(
            "VALIDATION_ERROR",
            `第 ${canonicalSeason} 季没有可订阅的分集数据。`
          );
        }
        await syncEpisodes(
          client,
          {
            source: input.plan.canonicalIdentity.metadataSource,
            externalId: input.plan.canonicalIdentity.externalId
          },
          season.episodes,
          mediaItemId
        );
      }
      const inserted = await client.query<CreatedSubscriptionRow>(
        `insert into subscription (
           metadata_source, external_id, media_item_id,
           media_type, season_number, title, year,
           target_cloud_account_id, drive_order,
           subscriber_source, subscriber_name, status
         ) values (
           $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb,
           $10, $11, 'active'
         )
         returning *`,
        [
          input.plan.canonicalIdentity.metadataSource,
          input.plan.canonicalIdentity.externalId,
          mediaItemId,
          input.plan.canonicalIdentity.mediaType,
          canonicalSeason,
          input.plan.resolved.title,
          input.plan.resolved.year,
          input.targetCloudAccountId,
          driveOrderJson,
          input.subscriberSource,
          input.subscriberName
        ]
      );
      row = inserted.rows[0] as unknown as ExistingSubscriptionRow;
      created = true;
    }
    if (!row) {
      throw new AppError("INTERNAL_ERROR", "规范订阅写入失败。");
    }
    const sourceSeasons =
      input.sourceSeasonsByCanonicalSeason.get(canonicalSeason) ?? [];
    const sourceIdentity =
      input.plan.resolution.requestIdentity;
    let sourceInserted = false;
    for (const sourceSeason of sourceSeasons) {
      const sourceResult = await client.query(
        `insert into subscription_source (
           subscription_id, metadata_source, media_type, external_id,
           source_season_number, subscriber_source, subscriber_name
         ) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (
           subscription_id, metadata_source, media_type, external_id,
           source_season_number
         ) do nothing`,
        [
          row.id,
          sourceIdentity.metadataSource,
          sourceIdentity.mediaType,
          sourceIdentity.externalId,
          sourceSeason,
          input.subscriberSource,
          input.subscriberName
        ]
      );
      if (sourceResult.rowCount && sourceResult.rowCount > 0) {
        sourceInserted = true;
      }
    }
    if (created || sourceInserted) {
      await writeAuditLog(client, {
        entityType: "subscription",
        entityId: row.id,
        action: "subscribe",
        actor: input.actor,
        detail: {
          canonicalIdentity: input.plan.canonicalIdentity,
          seasonNumber: canonicalSeason,
          sourceIdentity,
          sourceSeasons,
          created
        }
      });
    }
    result.push({
      ...(row as unknown as CreatedSubscriptionRow),
      metadata_source: input.plan.canonicalIdentity.metadataSource,
      external_id: input.plan.canonicalIdentity.externalId,
      media_type: input.plan.canonicalIdentity.mediaType,
      season_number: canonicalSeason,
      title: row.title || input.plan.resolved.title,
      year: row.year ?? input.plan.resolved.year,
      created
    });
  }
  return result;
}

async function mutateLinkedSubscriptions(
  input: {
    settings: AppSettings;
    identity: SubscriptionWriteIdentity;
    actor: string;
  },
  kind: "target" | "order" | "ignore",
  mutate: (client: PoolClient, ids: number[]) => Promise<void>,
  seasonNumber?: number
): Promise<{ updatedSeasons: number[] }> {
  const resolution = await resolveMediaIdentity(
    input.settings,
    toCrossSourceIdentity(input.identity),
    { lookup: true, persist: false }
  );
  return withTransaction(async (client) => {
    const targetIds: number[] = [];
    const touchedCanonicalSeasons: number[] = [];
    if (resolution.canonicalIdentity) {
      const canonical = resolution.canonicalIdentity;
      let canonicalSeasons: number[] | null = null;
      if (input.identity.mediaType === "movie") {
        canonicalSeasons = [0];
      } else if (resolution.isCanonical) {
        canonicalSeasons =
          seasonNumber === undefined ? null : [seasonNumber];
      } else if (seasonNumber !== undefined) {
        canonicalSeasons = canonicalSeasonsForSourceSeason(
          resolution.seasonMappings,
          seasonNumber
        );
      } else {
        canonicalSeasons =
          resolution.seasonMappings.length > 0
            ? canonicalSeasonsForSourceSeasons(
                resolution.seasonMappings,
                resolution.seasonMappings.map(
                  (mapping) => mapping.sourceSeasonNumber
                )
              )
            : [];
      }
      if (canonicalSeasons === null || canonicalSeasons.length > 0) {
        const params: unknown[] = [
          canonical.metadataSource,
          canonical.externalId,
          canonical.mediaType
        ];
        let seasonClause = "";
        if (canonicalSeasons !== null) {
          params.push(canonicalSeasons);
          seasonClause = " and season_number = any($4::int[])";
        }
        const rows = await client.query<{
          id: number;
          season_number: number;
        }>(
          `select id, season_number
           from subscription
           where metadata_source = $1 and external_id = $2
             and media_type = $3 and status = 'active'${seasonClause}`,
          params
        );
        targetIds.push(...rows.rows.map((row) => row.id));
        touchedCanonicalSeasons.push(
          ...rows.rows.map((row) => row.season_number)
        );
      }
    }
    if (targetIds.length > 0) {
      await mutate(client, targetIds);
      const mapped =
        !resolution.isCanonical &&
        resolution.seasonMappings.length > 0
          ? sourceSeasonsForCanonicalSeasons(
              resolution.seasonMappings,
              touchedCanonicalSeasons
            )
          : [...new Set(touchedCanonicalSeasons)];
      return {
        updatedSeasons: mapped.sort((left, right) => left - right)
      };
    }
    const legacy = await client.query<{ id: number; season_number: number }>(
      `select id, season_number
       from subscription
       where metadata_source = $1 and external_id = $2 and media_type = $3
         and status = 'active'
         and ($4::int is null or season_number = $4)`,
      [
        input.identity.source,
        input.identity.externalId,
        input.identity.mediaType,
        seasonNumber ?? null
      ]
    );
    if (legacy.rows.length > 0) {
      await mutate(
        client,
        legacy.rows.map((row) => row.id)
      );
    }
    void kind;
    return {
      updatedSeasons: [
        ...new Set(legacy.rows.map((row) => row.season_number))
      ].sort((left, right) => left - right)
    };
  });
}

async function deleteLegacySourceSubscriptions(
  client: PoolClient,
  identity: SubscriptionWriteIdentity,
  seasonNumbers: readonly number[] | null,
  actor: string
): Promise<number[]> {
  const rows = await client.query<{ id: number; season_number: number }>(
    `select id, season_number
     from subscription
     where metadata_source = $1 and external_id = $2 and media_type = $3
       and status in ('active', 'completed')
       and ($4::int[] is null or season_number = any($4::int[]))`,
    [
      identity.source,
      identity.externalId,
      identity.mediaType,
      seasonNumbers
    ]
  );
  if (rows.rows.length > 0) {
    await deleteSubscriptionsWithAudit(
      client,
      rows.rows.map((row) => row.id),
      actor,
      {
        reason: "cancel_source_record",
        requestIdentity: identity
      }
    );
  }
  return rows.rows.map((row) => row.season_number);
}

async function deleteLinkedLegacySources(
  client: PoolClient,
  canonical: CanonicalIdentity,
  deletedCanonicalSeasons: readonly number[],
  actor: string
): Promise<
  Array<{
    metadataSource: string;
    mediaType: MediaType;
    externalId: string;
    seasonNumbers: number[];
  }>
> {
  const links = await client.query<{
    id: number;
    metadata_source: string;
    media_type: MediaType;
    external_id: string;
  }>(
    `select id, metadata_source, media_type, external_id
     from media_external_link
     where link_status = 'linked'
       and canonical_metadata_source = $1
       and canonical_external_id = $2
       and media_type = $3`,
    [
      canonical.metadataSource,
      canonical.externalId,
      canonical.mediaType
    ]
  );
  const linkIds = links.rows.map((link) => link.id);
  const mappingsByLink = new Map<number, CanonicalSeasonMapping[]>();
  if (linkIds.length > 0) {
    const seasonRows = await client.query<{
      media_external_link_id: number;
      source_season_number: number;
      canonical_season_number: number;
    }>(
      `select media_external_link_id, source_season_number,
              canonical_season_number
       from media_season_link
       where media_external_link_id = any($1::bigint[])
       order by media_external_link_id, source_season_number,
                canonical_season_number`,
      [linkIds]
    );
    for (const row of seasonRows.rows) {
      const mappings =
        mappingsByLink.get(row.media_external_link_id) ?? [];
      const existing = mappings.find(
        (mapping) =>
          mapping.sourceSeasonNumber === row.source_season_number
      );
      if (existing) {
        existing.canonicalSeasonNumbers.push(
          row.canonical_season_number
        );
      } else {
        mappings.push({
          sourceSeasonNumber: row.source_season_number,
          canonicalSeasonNumbers: [row.canonical_season_number]
        });
      }
      mappingsByLink.set(row.media_external_link_id, mappings);
    }
  }
  const deletedCanonicalSet = new Set(deletedCanonicalSeasons);
  const removed: Array<{
    metadataSource: string;
    mediaType: MediaType;
    externalId: string;
    seasonNumbers: number[];
  }> = [];
  for (const link of links.rows) {
    const sourceSeasons =
      canonical.mediaType === "movie"
        ? null
        : (mappingsByLink.get(link.id) ?? [])
            .filter((mapping) =>
              mapping.canonicalSeasonNumbers.every((season) =>
                deletedCanonicalSet.has(season)
              )
            )
            .map((mapping) => mapping.sourceSeasonNumber);
    const seasonNumbers = await deleteLegacySourceSubscriptions(
      client,
      {
        source: link.metadata_source,
        externalId: link.external_id,
        mediaType: link.media_type
      },
      sourceSeasons,
      actor
    );
    removed.push({
      metadataSource: link.metadata_source,
      mediaType: link.media_type,
      externalId: link.external_id,
      seasonNumbers
    });
  }
  return removed;
}

async function deleteSubscriptionsWithAudit(
  client: PoolClient,
  ids: number[],
  actor: string,
  context: Record<string, unknown>
): Promise<void> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    return;
  }
  const rows = await client.query<ExistingSubscriptionRow>(
    `select id, metadata_source, external_id, media_type, season_number,
            title, year, status, completion_mode,
            target_cloud_account_id, drive_order,
            subscriber_source, subscriber_name
     from subscription
     where id = any($1::bigint[])
     for update`,
    [uniqueIds]
  );
  if (rows.rows.length === 0) {
    return;
  }
  const sourceRows = await client.query<
    SubscriptionSourceSnapshot & { subscription_id: number }
  >(
    `select subscription_id, metadata_source, media_type, external_id,
            source_season_number, subscriber_source, subscriber_name,
            created_at
     from subscription_source
     where subscription_id = any($1::bigint[])
     order by subscription_id, created_at, id`,
    [rows.rows.map((row) => row.id)]
  );
  const sourcesBySubscription = new Map<
    number,
    SubscriptionSourceSnapshot[]
  >();
  for (const source of sourceRows.rows) {
    const list =
      sourcesBySubscription.get(source.subscription_id) ?? [];
    list.push(source);
    sourcesBySubscription.set(source.subscription_id, list);
  }
  await client.query(
    "delete from subscription where id = any($1::bigint[])",
    [rows.rows.map((row) => row.id)]
  );
  for (const row of rows.rows) {
    await writeAuditLog(client, {
      entityType: "subscription",
      entityId: row.id,
      action: "cancel",
      actor,
      detail: {
        ...context,
        subscription: {
          id: row.id,
          metadataSource: row.metadata_source,
          externalId: row.external_id,
          mediaType: row.media_type,
          seasonNumber: row.season_number,
          title: row.title,
          year: row.year,
          status: row.status,
          completionMode: row.completion_mode,
          targetCloudAccountId: row.target_cloud_account_id,
          driveOrder: row.drive_order,
          subscriberSource: row.subscriber_source,
          subscriberName: row.subscriber_name
        },
        sources: (sourcesBySubscription.get(row.id) ?? []).map(
          (source) => ({
            metadataSource: source.metadata_source,
            mediaType: source.media_type,
            externalId: source.external_id,
            sourceSeasonNumber: source.source_season_number,
            subscriberSource: source.subscriber_source,
            subscriberName: source.subscriber_name,
            createdAt: source.created_at
          })
        )
      }
    });
  }
}

async function lockCanonicalSubscriptions(
  client: PoolClient,
  canonical: CanonicalIdentity
): Promise<void> {
  await client.query(
    "select pg_advisory_xact_lock(hashtext($1)::bigint)",
    [
      `subscription:${canonical.metadataSource}:${canonical.mediaType}:${canonical.externalId}`
    ]
  );
}

function toCrossSourceIdentity(
  identity: SubscriptionWriteIdentity
): CrossSourceIdentity {
  return {
    metadataSource: identity.source,
    mediaType: identity.mediaType,
    externalId: identity.externalId
  };
}

function sourceIdentityKey(
  metadataSource: string,
  mediaType: MediaType,
  externalId: string
): string {
  return JSON.stringify([metadataSource, mediaType, externalId]);
}

function normalizeSubscriberName(
  source: string,
  name: string | null
): string | null {
  const normalized = name?.trim() || null;
  if (source !== SYSTEM_SUBSCRIPTION_SOURCE && !normalized) {
    throw new AppError("VALIDATION_ERROR", "插件订阅必须提供订阅人名称。");
  }
  return normalized;
}

export function createSubscriptionsForSeasonsLegacyUnavailable(): never {
  throw new AppError("INTERNAL_ERROR", "旧版订阅写入入口已移除。");
}
