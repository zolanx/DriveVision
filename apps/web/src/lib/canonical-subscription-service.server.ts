import "server-only";
import {
  AppError,
  SYSTEM_SUBSCRIPTION_SOURCE,
  canonicalSeasonsForSourceSeason,
  canonicalSeasonsForSourceSeasons,
  sourceSeasonsForCanonicalSeasons,
  type CanonicalSeasonMapping,
  type DriveOrder,
  type MediaType,
  type SeasonSubscriptionToggle
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { writeAuditLog } from "./audit.server";
import { withTransaction } from "./db.server";
import {
  resolveMediaIdentity,
  resolveMediaIdentityForWrite,
  type CanonicalIdentity,
  type CrossSourceIdentity,
  type MediaIdentityResolution
} from "./media-identity-resolution.server";
import { syncEpisodes } from "./episode-sync.server";
import * as repository from "./canonical-subscription-repository.server";
import type {
  SubscriptionRow
} from "./canonical-subscription-repository.server";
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

export interface SubscriptionSeasonReference {
  seasonNumber: number;
  subscriptionId: number;
}

export interface EnsureSubscriptionFromMetadataResult {
  status: "subscribed" | "existing";
  canonical: {
    source: string;
    externalId: string;
    mediaType: MediaType;
  };
  subscriptions: SubscriptionSeasonReference[];
  title: string;
  year: number | null;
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
    await repository.lockCanonicalSubscriptions(
      client,
      plan.canonicalIdentity
    );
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
    await repository.lockCanonicalSubscriptions(
      client,
      canonicalIdentity
    );
    const canonicalRows = await repository.findSubscriptionsForCanonical(
      client,
      canonicalIdentity,
      null
    );
    const canonicalBySeason = new Map<number, SubscriptionRow>();
    for (const row of canonicalRows) {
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
      const ids = canonicalRows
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
      const inherited = canonicalRows[0] ?? null;
      ensuredRows = await ensureCanonicalRowsForPlan(client, {
        plan: createPlan,
        targetCloudAccountId: inherited?.target_cloud_account_id ?? null,
        driveOrder: (inherited?.drive_order as DriveOrder | null) ?? null,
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
  idempotencyKey: string;
}): Promise<EnsureSubscriptionFromMetadataResult> {
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new AppError("VALIDATION_ERROR", "订阅幂等键不能为空。");
  }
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
    await repository.lockCanonicalSubscriptions(
      client,
      plan.canonicalIdentity
    );
    return ensureCanonicalRowsForPlan(client, {
      plan,
      targetCloudAccountId: null,
      driveOrder: null,
      subscriberSource: input.subscriberSource,
      subscriberName,
      actor,
      idempotencyKey,
      sourceSeasonsByCanonicalSeason: plan.sourceSeasonsByCanonicalSeason
    });
  });
  if (result.length === 0) {
    throw new AppError("INTERNAL_ERROR", "订阅创建失败。");
  }
  const created = result.some((row) => row.created);
  return {
    status: created ? "subscribed" : "existing",
    canonical: {
      source: plan.canonicalIdentity.metadataSource,
      externalId: plan.canonicalIdentity.externalId,
      mediaType: plan.canonicalIdentity.mediaType
    },
    subscriptions: result.map((row) => ({
      seasonNumber: row.season_number,
      subscriptionId: row.id
    })),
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
      await repository.lockCanonicalSubscriptions(
        client,
        canonicalIdentity
      );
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
        const rows = await repository.findSubscriptionsForCanonical(
          client,
          canonicalIdentity,
          canonicalSeasons
        );
        if (rows.length > 0) {
          await deleteSubscriptionsWithAudit(
            client,
            rows.map((row) => row.id),
            input.actor,
            {
              reason: "cancel_from_source",
              requestIdentity: input.identity,
              requestedSeasonNumber: input.seasonNumber ?? null
            }
          );
          deletedCanonicalSeasons.push(
            ...rows.map((row) => row.season_number)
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
            sourceIdentityKey(
              removed.metadataSource,
              removed.mediaType,
              removed.externalId
            ) ===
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
      await repository.updateSubscriptionTarget(
        client,
        ids,
        input.targetCloudAccountId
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
      await repository.updateSubscriptionOrder(
        client,
        ids,
        input.driveOrder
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
      await repository.completeSubscriptionsManually(client, ids);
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
    const id = await repository.findSubscriptionIdByCanonical(
      canonical,
      seasons
    );
    if (id !== null) {
      return id;
    }
  }
  return repository.findSubscriptionIdBySource(
    {
      metadataSource: input.identity.metadataSource,
      externalId: input.identity.externalId,
      mediaType: input.identity.mediaType
    },
    input.seasonNumber
  );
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
  await repository.attachMediaItemToSubscriptions(client, input);
}

export async function completeSubscription(
  subscriptionId: number
): Promise<{
  title: string;
  mediaType: MediaType;
  seasonNumber: number;
} | null> {
  return withTransaction(async (client) => {
    const row = await repository.completeSubscriptionAutomatically(
      client,
      subscriptionId
    );
    if (!row) {
      return null;
    }
    return {
      title: row.title,
      mediaType: row.media_type,
      seasonNumber: row.season_number
    };
  });
}

export async function lockSubscriptionsByIds(
  client: PoolClient,
  ids: readonly number[]
): Promise<SubscriptionRow[]> {
  return repository.findSubscriptionsByIdsForUpdate(client, ids);
}

export async function updateSubscriptionSettingsByIds(
  client: PoolClient,
  ids: readonly number[],
  input: {
    targetCloudAccountId: number | null;
    driveOrder: DriveOrder | null;
  }
): Promise<void> {
  await repository.updateSubscriptionSettings(client, ids, input);
}

export async function mergeSourceSubscriptionsIntoCanonical(
  client: PoolClient,
  input: {
    sourceSubscriptionIds: readonly number[];
    canonicalSubscriptionIds: readonly number[];
  }
): Promise<void> {
  if (input.canonicalSubscriptionIds.length === 0) {
    return;
  }
  const primaryCanonicalId = input.canonicalSubscriptionIds[0]!;
  for (const sourceSubscriptionId of input.sourceSubscriptionIds) {
    for (const canonicalSubscriptionId of input.canonicalSubscriptionIds) {
      await repository.moveSubscriptionSources(
        client,
        sourceSubscriptionId,
        canonicalSubscriptionId
      );
    }
    await repository.moveSubscriptionTasks(
      client,
      sourceSubscriptionId,
      primaryCanonicalId
    );
    await repository.deleteSubscriptionById(
      client,
      sourceSubscriptionId
    );
  }
}

export async function reconcileLegacySourceSubscriptions(input: {
  resolution: MediaIdentityResolution;
  actor: string;
}): Promise<{ merged: number; conflicts: number; skipped: number }> {
  const canonical = input.resolution.canonicalIdentity;
  if (!canonical || !input.resolution.linkId) {
    return { merged: 0, conflicts: 0, skipped: 0 };
  }
  const sourceIdentity = input.resolution.requestIdentity;
  const sourceRows =
    await repository.findSourceSubscriptionsWithAccount(sourceIdentity);
  let merged = 0;
  let conflicts = 0;
  let skipped = 0;
  for (const sourceRow of sourceRows) {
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
    throw new AppError("VALIDATION_ERROR", "没有可订阅的 TMDB 季。");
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
    driveOrder: DriveOrder | null;
    subscriberSource: string;
    subscriberName: string | null;
    actor: string;
    idempotencyKey?: string;
    sourceSeasonsByCanonicalSeason: Map<number, number[]>;
  }
): Promise<CreatedSubscriptionRow[]> {
  const mediaItemId = await repository.loadMediaItemId(
    client,
    input.plan.canonicalIdentity
  );
  const existingResult = await repository.findSubscriptionsForCanonical(
    client,
    input.plan.canonicalIdentity,
    input.plan.canonicalSeasons
  );
  const existingBySeason = new Map<number, SubscriptionRow>();
  for (const row of existingResult) {
    if (!existingBySeason.has(row.season_number)) {
      existingBySeason.set(row.season_number, row);
    }
  }
  const result: CreatedSubscriptionRow[] = [];
  for (const canonicalSeason of input.plan.canonicalSeasons) {
    let row = existingBySeason.get(canonicalSeason) ?? null;
    let created = false;
    if (!row) {
      if (input.plan.canonicalIdentity.mediaType === "tv") {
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
      row = await repository.insertSubscription(client, {
        metadataSource: input.plan.canonicalIdentity.metadataSource,
        externalId: input.plan.canonicalIdentity.externalId,
        mediaItemId,
        mediaType: input.plan.canonicalIdentity.mediaType,
        seasonNumber: canonicalSeason,
        title: input.plan.resolved.title,
        year: input.plan.resolved.year,
        targetCloudAccountId: input.targetCloudAccountId,
        driveOrder: input.driveOrder,
        subscriberSource: input.subscriberSource,
        subscriberName: input.subscriberName,
        status: "active"
      });
      created = true;
    }
    const sourceSeasons =
      input.sourceSeasonsByCanonicalSeason.get(canonicalSeason) ?? [];
    const sourceIdentity = input.plan.resolution.requestIdentity;
    let sourceInserted = false;
    for (const sourceSeason of sourceSeasons) {
      const inserted = await repository.insertSubscriptionSource(client, {
        subscriptionId: row.id,
        metadataSource: sourceIdentity.metadataSource,
        mediaType: sourceIdentity.mediaType,
        externalId: sourceIdentity.externalId,
        sourceSeasonNumber: sourceSeason,
        subscriberSource: input.subscriberSource,
        subscriberName: input.subscriberName
      });
      if (inserted) {
        sourceInserted = true;
      }
    }
    if (created || sourceInserted || input.idempotencyKey) {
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
          created,
          sourceInserted,
          ...(input.idempotencyKey
            ? { idempotencyKey: input.idempotencyKey }
            : {})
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
        const rows = await repository.findSubscriptionsForCanonical(
          client,
          canonical,
          canonicalSeasons
        );
        const activeRows = rows.filter(
          (row) => row.status === "active"
        );
        targetIds.push(...activeRows.map((row) => row.id));
        touchedCanonicalSeasons.push(
          ...activeRows.map((row) => row.season_number)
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
    const legacy = await repository.findActiveSubscriptionsForSource(
      client,
      {
        metadataSource: input.identity.source,
        externalId: input.identity.externalId,
        mediaType: input.identity.mediaType
      },
      seasonNumber ?? null
    );
    if (legacy.length > 0) {
      await mutate(
        client,
        legacy.map((row) => row.id)
      );
    }
    void kind;
    return {
      updatedSeasons: [...new Set(legacy.map((row) => row.season_number))].sort(
        (left, right) => left - right
      )
    };
  });
}

async function deleteLegacySourceSubscriptions(
  client: PoolClient,
  identity: SubscriptionWriteIdentity,
  seasonNumbers: readonly number[] | null,
  actor: string
): Promise<number[]> {
  const rows = await repository.findSubscriptionsForSource(
    client,
    {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: identity.mediaType
    },
    seasonNumbers
  );
  if (rows.length > 0) {
    await deleteSubscriptionsWithAudit(
      client,
      rows.map((row) => row.id),
      actor,
      {
        reason: "cancel_source_record",
        requestIdentity: identity
      }
    );
  }
  return rows.map((row) => row.season_number);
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
  ids: readonly number[],
  actor: string,
  context: Record<string, unknown>
): Promise<void> {
  const { subscriptions, sourcesBySubscription } =
    await repository.findSubscriptionsWithSourcesForDelete(client, ids);
  if (subscriptions.length === 0) {
    return;
  }
  await repository.deleteSubscriptionsByIds(
    client,
    subscriptions.map((row) => row.id)
  );
  for (const row of subscriptions) {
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

async function migrateSourceSubscription(input: {
  resolution: MediaIdentityResolution;
  canonical: CanonicalIdentity;
  sourceRow: SubscriptionRow;
  canonicalSeasons: number[];
  actor: string;
}): Promise<"merged" | "conflict" | "noop"> {
  const linkId = input.resolution.linkId;
  const sourceIdentity = input.resolution.requestIdentity;
  if (!linkId) {
    return "noop";
  }
  return withTransaction(async (client) => {
    await repository.lockLegacySubscriptionMigration(
      client,
      input.canonical
    );
    const source = await repository.findSourceSubscriptionForMigration(
      client,
      input.sourceRow.id
    );
    if (!source) {
      return "noop";
    }
    const canonicalRows =
      await repository.findCanonicalSubscriptionsForMigration(
        client,
        input.canonical,
        input.canonicalSeasons
      );
    const existing = new Map<number, SubscriptionRow>();
    for (const row of canonicalRows) {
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
      await repository.upsertSubscriptionSettingsConflict(client, {
        linkId,
        sourceSubscriptionId: source.id,
        detail: {
          sourceIdentity,
          canonicalIdentity: input.canonical,
          sourceSubscriptionId: source.id,
          canonicalSubscriptionIds: existingRows.map((row) => row.id),
          canonicalSubscriptionId: existingRows[0]?.id ?? null,
          sourceSeasonNumber: source.season_number,
          canonicalSeasons: existingRows.map((row) => row.season_number),
          sourceSettings: subscriptionSnapshot(source),
          canonicalSettings: existingRows[0]
            ? subscriptionSnapshot(existingRows[0])
            : null
        }
      });
      return "conflict";
    }

    const canonicalMediaItemId = await repository.loadMediaItemId(
      client,
      input.canonical
    );
    const finalRows: SubscriptionRow[] = [];
    for (const canonicalSeason of input.canonicalSeasons) {
      let row = existing.get(canonicalSeason) ?? null;
      if (row) {
        const shouldPromote =
          source.status === "active" && row.status === "completed";
        if (
          shouldPromote ||
          (row.media_item_id === null && canonicalMediaItemId !== null)
        ) {
          row = await repository.promoteSubscription(client, {
            id: row.id,
            status: shouldPromote ? "active" : row.status,
            completionMode: shouldPromote
              ? source.completion_mode
              : row.completion_mode,
            mediaItemId: canonicalMediaItemId
          });
        }
      } else {
        row = await repository.insertSubscription(client, {
          metadataSource: input.canonical.metadataSource,
          externalId: input.canonical.externalId,
          mediaItemId: canonicalMediaItemId,
          mediaType: input.canonical.mediaType,
          seasonNumber: canonicalSeason,
          title: source.title,
          year: source.year,
          targetCloudAccountId: source.target_cloud_account_id,
          driveOrder: source.drive_order as DriveOrder | null,
          subscriberSource: source.subscriber_source,
          subscriberName: source.subscriber_name,
          status: source.status,
          completionMode: source.completion_mode,
          createdAt: source.created_at
        });
      }
      finalRows.push(row);
      await repository.insertSubscriptionSource(client, {
        subscriptionId: row.id,
        metadataSource: source.metadata_source,
        mediaType: source.media_type,
        externalId: source.external_id,
        sourceSeasonNumber: source.season_number,
        subscriberSource: source.subscriber_source,
        subscriberName: source.subscriber_name,
        createdAt: source.created_at
      });
    }
    const primary = finalRows[0];
    if (!primary) {
      throw new Error("Canonical subscription migration produced no rows.");
    }
    if (source.id !== primary.id) {
      for (const row of finalRows) {
        await repository.moveSubscriptionSources(
          client,
          source.id,
          row.id
        );
      }
      await repository.moveSubscriptionTasks(
        client,
        source.id,
        primary.id
      );
      await repository.deleteSubscriptionById(client, source.id);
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

function subscriptionSnapshot(row: SubscriptionRow) {
  return {
    subscriptionId: row.id,
    targetCloudAccountId: row.target_cloud_account_id,
    targetAccountName: row.target_account_name,
    driveOrder: row.drive_order
  };
}

function sameSubscriptionSettings(
  left: SubscriptionRow,
  right: SubscriptionRow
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

export const canonicalSubscriptionService = {
  createSubscriptionsForSeasons,
  reconcileSubscriptionSeasons,
  ensureSubscriptionFromMetadata,
  cancelSubscriptions,
  updateSubscriptionTarget,
  updateSubscriptionOrder,
  ignoreRemainingSubscriptions,
  findPluginSubscription,
  attachMediaItemToSubscriptions,
  completeSubscription,
  lockSubscriptionsByIds,
  updateSubscriptionSettingsByIds,
  mergeSourceSubscriptionsIntoCanonical,
  reconcileLegacySourceSubscriptions
};
