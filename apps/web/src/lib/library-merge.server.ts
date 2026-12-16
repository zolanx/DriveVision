import "server-only";
import {
  pickPreferredCandidate,
  sourcePreferenceRank,
  type CanonicalSeasonMapping,
  type DriveOrder,
  type MediaType,
  type MetadataMediaDetail,
  type MetadataEpisode
} from "@drivevision/core";
import type { PoolClient } from "pg";
import { writeAuditLog } from "./audit.server";
import { query, queryOne, withTransaction } from "./db.server";
import { readGlobalDriveOrder } from "./drive-order.server";
import { getCachedMetadataDetail, getCachedMetadataSeason } from "./metadata-cache.server";
import { syncEpisodes, syncMediaDetail } from "./media.server";
import { canonicalSubscriptionService } from "./canonical-subscription-service.server";
import type { AppSettings } from "./settings.server";

export interface LibraryMergeResult {
  status: "merged" | "noop" | "skipped" | "conflict";
  reason?: string;
  linkId: number;
  sourceMediaItemId?: number;
  canonicalMediaItemId?: number;
  filesMoved?: number;
  coverageKept?: number;
}

interface LinkMergeRow {
  id: number;
  metadata_source: string;
  media_type: MediaType;
  external_id: string;
  canonical_metadata_source: string | null;
  canonical_external_id: string | null;
  canonical_media_item_id: number | null;
  link_status: string;
  season_mappings: CanonicalSeasonMapping[];
}

interface MediaItemMergeRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  status: "unreleased" | "subscribed" | "available";
  title: string;
}

interface CoverageMergeRow {
  id: number;
  metadata_source: string;
  metadata_external_id: string;
  media_type: MediaType;
  season_number: number;
  episode_number: number;
  cloud_account_id: number;
  cloud_file_id: number;
  state: "ingested" | "ahead";
  verified_at: Date;
  remote_path: string;
  remote_file_id: string;
  size: number | null;
}

interface CloudFileSeasonRow {
  id: number;
  season_number: number;
  episode_number: number;
}

export async function mergeLinkedMediaLibrary(input: {
  settings: AppSettings;
  linkId: number;
  actor: string;
  options?: { allowConflictLink?: boolean };
}): Promise<LibraryMergeResult> {
  const link = await loadMergeLink(input.linkId);
  if (!link) {
    return { status: "noop", reason: "link_not_found", linkId: input.linkId };
  }
  const conflictLinkAllowed =
    input.options?.allowConflictLink === true &&
    link.link_status === "conflict";
  if (
    (link.link_status !== "linked" && !conflictLinkAllowed) ||
    link.canonical_metadata_source !== "tmdb" ||
    !link.canonical_external_id
  ) {
    return { status: "noop", reason: "not_linked", linkId: link.id };
  }
  const canonicalExternalId = link.canonical_external_id;
  const sourceItem = await queryOne<MediaItemMergeRow>(
    `select id, metadata_source, external_id, media_type, status, title
     from media_item
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [link.metadata_source, link.media_type, link.external_id]
  );
  const canonicalIdentity = {
    metadataSource: "tmdb" as const,
    mediaType: link.media_type,
    externalId: canonicalExternalId
  };
  const existingCanonical = await queryOne<MediaItemMergeRow>(
    `select id, metadata_source, external_id, media_type, status, title
     from media_item
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [
      canonicalIdentity.metadataSource,
      canonicalIdentity.mediaType,
      canonicalIdentity.externalId
    ]
  );
  if (!sourceItem) {
    if (existingCanonical) {
      await query(
        `update media_external_link
         set canonical_media_item_id = $1
         where id = $2 and canonical_media_item_id is distinct from $1`,
        [existingCanonical.id, link.id]
      );
    }
    return {
      status: "noop",
      reason: "no_source_item",
      linkId: link.id,
      canonicalMediaItemId: existingCanonical?.id
    };
  }

  const openSettingsConflict = await queryOne<{ id: number }>(
    `select id from link_conflict
     where media_external_link_id = $1 and status = 'open'
       and kind = 'subscription_settings'
     limit 1`,
    [link.id]
  );
  if (openSettingsConflict) {
    return {
      status: "skipped",
      reason: "subscription_settings_conflict",
      linkId: link.id,
      sourceMediaItemId: sourceItem.id,
      canonicalMediaItemId: existingCanonical?.id
    };
  }

  const sourceEpisodes = await loadEpisodeCounts(
    link.metadata_source,
    link.external_id
  );
  const canonicalEpisodesBefore = existingCanonical
    ? await loadEpisodeCounts("tmdb", canonicalExternalId)
    : new Map<number, number>();
  const sourceCoverage = await loadCoverageRows(
    link.metadata_source,
    link.media_type,
    link.external_id
  );
  const sourceFiles = await query<CloudFileSeasonRow>(
    `select id, season_number, episode_number
     from cloud_file
     where media_item_id = $1
     order by id`,
    [sourceItem.id]
  );

  const mappingBySource = new Map(
    link.season_mappings.map((mapping) => [
      mapping.sourceSeasonNumber,
      mapping.canonicalSeasonNumbers
    ])
  );
  const requiredSourceSeasons = new Set<number>();
  if (link.media_type === "tv") {
    for (const row of sourceCoverage) {
      if (row.season_number > 0) {
        requiredSourceSeasons.add(row.season_number);
      }
    }
    for (const row of sourceFiles.rows) {
      if (row.season_number > 0) {
        requiredSourceSeasons.add(row.season_number);
      }
    }
  }
  const mappings = new Map<number, number>();
  const ambiguousSeasons: Array<{
    sourceSeasonNumber: number;
    canonicalSeasonNumbers: number[];
    reason: string;
  }> = [];
  for (const sourceSeasonNumber of [...requiredSourceSeasons].sort(
    (left, right) => left - right
  )) {
    const canonicalSeasons = mappingBySource.get(sourceSeasonNumber) ?? [];
    if (canonicalSeasons.length !== 1) {
      ambiguousSeasons.push({
        sourceSeasonNumber,
        canonicalSeasonNumbers: canonicalSeasons,
        reason:
          canonicalSeasons.length === 0
            ? "missing_mapping"
            : "multiple_canonical_seasons"
      });
      continue;
    }
    mappings.set(sourceSeasonNumber, canonicalSeasons[0]!);
  }
  if (ambiguousSeasons.length > 0) {
    await recordSeasonMappingConflict({
      link,
      canonicalExternalId,
      sourceItem,
      canonicalItem: existingCanonical,
      details: {
        ambiguousSeasons,
        episodeCountMismatches: []
      }
    });
    return {
      status: "conflict",
      reason: "season_mapping",
      linkId: link.id,
      sourceMediaItemId: sourceItem.id,
      canonicalMediaItemId: existingCanonical?.id
    };
  }

  const requiredCanonicalSeasons = new Set<number>([
    ...mappings.values()
  ]);
  let canonicalDetail: MetadataMediaDetail | null = null;
  const detailNeeded =
    !existingCanonical ||
    (link.media_type === "tv" &&
      [...requiredCanonicalSeasons].some(
        (seasonNumber) =>
          (canonicalEpisodesBefore.get(seasonNumber) ?? 0) === 0
      ));
  if (detailNeeded) {
    try {
      canonicalDetail = (
        await getCachedMetadataDetail(
          input.settings,
          link.media_type,
          canonicalExternalId,
          { source: "tmdb" }
        )
      ).data;
    } catch {
      if (!existingCanonical) {
        return {
          status: "skipped",
          reason: "canonical_metadata_unavailable",
          linkId: link.id,
          sourceMediaItemId: sourceItem.id
        };
      }
    }
  }

  const fetchedSeasonEpisodes = new Map<number, MetadataEpisode[]>();
  if (link.media_type === "tv") {
    const validDetailSeasons = canonicalDetail
      ? new Set(
          canonicalDetail.seasons
            .filter(
              (season) =>
                season.seasonNumber > 0 && season.episodeCount > 0
            )
            .map((season) => season.seasonNumber)
        )
      : null;
    const missingDetailSeasons: Array<{
      canonicalSeasonNumber: number;
      reason: string;
    }> = [];
    for (const canonicalSeasonNumber of [...requiredCanonicalSeasons]) {
      if (
        validDetailSeasons &&
        !validDetailSeasons.has(canonicalSeasonNumber)
      ) {
        missingDetailSeasons.push({
          canonicalSeasonNumber,
          reason: "canonical_season_unavailable"
        });
      }
    }
    if (missingDetailSeasons.length > 0) {
      await recordSeasonMappingConflict({
        link,
        canonicalExternalId,
        sourceItem,
        canonicalItem: existingCanonical,
        details: {
          ambiguousSeasons: [],
          episodeCountMismatches: [],
          missingDetailSeasons
        }
      });
      return {
        status: "conflict",
        reason: "season_mapping",
        linkId: link.id,
        sourceMediaItemId: sourceItem.id,
        canonicalMediaItemId: existingCanonical?.id
      };
    }
    for (const canonicalSeasonNumber of requiredCanonicalSeasons) {
      if ((canonicalEpisodesBefore.get(canonicalSeasonNumber) ?? 0) > 0) {
        continue;
      }
      try {
        const episodes = (
          await getCachedMetadataSeason(
            input.settings,
            canonicalExternalId,
            canonicalSeasonNumber,
            { source: "tmdb" }
          )
        ).data;
        if (episodes.length > 0) {
          fetchedSeasonEpisodes.set(canonicalSeasonNumber, episodes);
        }
      } catch {
        if (
          sourceCoverage.some(
            (row) =>
              row.season_number > 0 &&
              mappings.get(row.season_number) === canonicalSeasonNumber
          )
        ) {
          return {
            status: "skipped",
            reason: "canonical_episodes_unavailable",
            linkId: link.id,
            sourceMediaItemId: sourceItem.id,
            canonicalMediaItemId: existingCanonical?.id
          };
        }
      }
    }
  }

  const episodeMismatches: Array<{
    sourceSeasonNumber: number;
    canonicalSeasonNumber: number;
    sourceEpisodes: number;
    canonicalEpisodes: number;
  }> = [];
  if (link.media_type === "tv") {
    for (const [sourceSeasonNumber, canonicalSeasonNumber] of mappings) {
      const sourceCount = sourceEpisodes.get(sourceSeasonNumber) ?? 0;
      const canonicalCount = Math.max(
        canonicalEpisodesBefore.get(canonicalSeasonNumber) ?? 0,
        fetchedSeasonEpisodes.get(canonicalSeasonNumber)?.length ?? 0
      );
      if (
        sourceCount > 0 &&
        canonicalCount > 0 &&
        sourceCount !== canonicalCount
      ) {
        episodeMismatches.push({
          sourceSeasonNumber,
          canonicalSeasonNumber,
          sourceEpisodes: sourceCount,
          canonicalEpisodes: canonicalCount
        });
      }
    }
  }
  if (episodeMismatches.length > 0) {
    await recordSeasonMappingConflict({
      link,
      canonicalExternalId,
      sourceItem,
      canonicalItem: existingCanonical,
      details: {
        ambiguousSeasons: [],
        episodeCountMismatches: episodeMismatches
      }
    });
    return {
      status: "conflict",
      reason: "season_mapping",
      linkId: link.id,
      sourceMediaItemId: sourceItem.id,
      canonicalMediaItemId: existingCanonical?.id
    };
  }

  const accounts = await query<{
    id: number;
    cloud_client_id: string;
    display_name: string;
  }>(
    `select id, cloud_client_id, display_name
     from cloud_account
     order by created_at, id`
  );
  const globalDriveOrder = await readGlobalDriveOrder(
    accounts.rows.map((account) => ({
      id: account.id,
      cloudClientId: account.cloud_client_id,
      displayName: account.display_name
    }))
  );
  const targetAccountBySeason = await loadTargetAccounts({
    link,
    canonicalIdentity,
    mappings
  });

  return withTransaction(async (client) => {
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1)::bigint)",
      [`media-merge:${link.id}`]
    );
    const lockedLink = await client.query<{
      id: number;
      link_status: string;
      canonical_external_id: string | null;
    }>(
      `select id, link_status, canonical_external_id
       from media_external_link
       where id = $1
       for update`,
      [link.id]
    );
    if (
      !lockedLink.rows[0] ||
      (lockedLink.rows[0].link_status !== "linked" &&
        !(
          conflictLinkAllowed &&
          lockedLink.rows[0].link_status === "conflict"
        )) ||
      lockedLink.rows[0].canonical_external_id !== canonicalExternalId
    ) {
      return { status: "noop", reason: "link_changed", linkId: link.id };
    }
    const settingsConflict = await client.query<{ id: number }>(
      `select id from link_conflict
       where media_external_link_id = $1 and status = 'open'
         and kind = 'subscription_settings'
       limit 1`,
      [link.id]
    );
    if (settingsConflict.rows[0]) {
      return {
        status: "skipped",
        reason: "subscription_settings_conflict",
        linkId: link.id
      };
    }
    const sourceLock = await client.query<{ id: number }>(
      `select id from media_item where id = $1 for update`,
      [sourceItem.id]
    );
    if (!sourceLock.rows[0]) {
      return { status: "noop", reason: "source_item_removed", linkId: link.id };
    }
    let canonicalItem = await client.query<MediaItemMergeRow>(
      `select id, metadata_source, external_id, media_type, status, title
       from media_item
       where metadata_source = $1 and media_type = $2 and external_id = $3
       for update`,
      [
        canonicalIdentity.metadataSource,
        canonicalIdentity.mediaType,
        canonicalIdentity.externalId
      ]
    );
    let canonicalRow = canonicalItem.rows[0] ?? null;
    if (canonicalDetail) {
      canonicalRow = await syncMediaDetail(client, canonicalDetail, {
        status:
          canonicalRow?.status === "available"
            ? "available"
            : sourceItem.status === "available"
              ? "available"
              : undefined
      });
    } else if (!canonicalRow) {
      throw new Error("Canonical media detail is required to create media item.");
    }
    const canonicalId = canonicalRow.id;
    for (const [seasonNumber, episodes] of fetchedSeasonEpisodes) {
      await syncEpisodes(
        client,
        { source: "tmdb", externalId: canonicalIdentity.externalId },
        episodes.filter((episode) => episode.seasonNumber === seasonNumber),
        canonicalId
      );
    }

    const lockedFiles = await client.query<{
      id: number;
      media_item_id: number;
      season_number: number;
      episode_number: number;
    }>(
      `select id, media_item_id, season_number, episode_number
       from cloud_file
       where media_item_id in ($1, $2)
       for update`,
      [sourceItem.id, canonicalId]
    );
    const lockedCoverage = await client.query<CoverageMergeRow>(
      `select c.id, c.metadata_source,
              c.external_id as metadata_external_id, c.media_type,
              c.season_number, c.episode_number, c.cloud_account_id,
              c.cloud_file_id, c.state, c.verified_at,
              f.remote_path, f.remote_file_id, f.size
       from coverage_record c
       join cloud_file f on f.id = c.cloud_file_id
       where (
         c.metadata_source = $1 and c.media_type = $2 and c.external_id = $3
       ) or (
         c.metadata_source = $4 and c.media_type = $5 and c.external_id = $6
       )
       for update of c`,
      [
        sourceItem.metadata_source,
        sourceItem.media_type,
        sourceItem.external_id,
        "tmdb",
        canonicalIdentity.mediaType,
        canonicalIdentity.externalId
      ]
    );
    const mappedCandidates = lockedCoverage.rows.map((row) => {
      const isSource =
        row.metadata_source === sourceItem.metadata_source &&
        row.metadata_external_id === sourceItem.external_id;
      const canonicalSeasonNumber =
        link.media_type === "movie"
          ? 0
          : isSource
            ? row.season_number <= 0
              ? row.season_number
              : mappings.get(row.season_number)
            : row.season_number;
      if (canonicalSeasonNumber === undefined) {
        throw new Error("Coverage season mapping changed during merge.");
      }
      const fileName =
        row.remote_path.split(/[\\/]/).filter(Boolean).at(-1) ??
        row.remote_path;
      return {
        row,
        isSource,
        canonicalSeasonNumber,
        fileName,
        sourceRank: sourcePreferenceRank(
          fileName,
          input.settings.sourcePreferences
        ),
        targetAccount:
          targetAccountBySeason.get(canonicalSeasonNumber) ===
          row.cloud_account_id,
        accountRank: accountRank(
          globalDriveOrder,
          row.cloud_account_id
        ),
        size: row.size ?? 0,
        name: fileName,
        fileId: row.remote_file_id
      };
    });
    const grouped = new Map<string, typeof mappedCandidates>();
    for (const candidate of mappedCandidates) {
      const key = `${candidate.canonicalSeasonNumber}:${candidate.row.episode_number}`;
      const group = grouped.get(key) ?? [];
      group.push(candidate);
      grouped.set(key, group);
    }
    const winners: Array<{
      canonicalSeasonNumber: number;
      episodeNumber: number;
      row: CoverageMergeRow;
    }> = [];
    for (const group of grouped.values()) {
      const kept = pickPreferredCandidate(group);
      if (kept) {
        winners.push({
          canonicalSeasonNumber: kept.canonicalSeasonNumber,
          episodeNumber: kept.row.episode_number,
          row: kept.row
        });
      }
    }

    await client.query(
      `delete from coverage_record
       where (metadata_source = $1 and media_type = $2 and external_id = $3)
          or (metadata_source = $4 and media_type = $5 and external_id = $6)`,
      [
        sourceItem.metadata_source,
        sourceItem.media_type,
        sourceItem.external_id,
        "tmdb",
        canonicalIdentity.mediaType,
        canonicalIdentity.externalId
      ]
    );
    for (const winner of winners) {
      await client.query(
        `insert into coverage_record (
           metadata_source, external_id, media_item_id,
           media_type, season_number, episode_number,
           cloud_account_id, cloud_file_id, state, verified_at
         ) values ('tmdb', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          canonicalIdentity.externalId,
          canonicalId,
          canonicalIdentity.mediaType,
          winner.canonicalSeasonNumber,
          winner.episodeNumber,
          winner.row.cloud_account_id,
          winner.row.cloud_file_id,
          winner.row.state,
          winner.row.verified_at
        ]
      );
    }

    const filesBySource = await client.query<{
      id: number;
      season_number: number;
      episode_number: number;
    }>(
      `select id, season_number, episode_number
       from cloud_file
       where media_item_id = $1`,
      [sourceItem.id]
    );
    for (const file of filesBySource.rows) {
      const mappedSeason =
        link.media_type === "movie" || file.season_number <= 0
          ? file.season_number
          : mappings.get(file.season_number);
      if (mappedSeason === undefined) {
        throw new Error("Cloud file season mapping changed during merge.");
      }
      await client.query(
        `update cloud_file
         set media_item_id = $1, season_number = $2
         where id = $3`,
        [canonicalId, mappedSeason, file.id]
      );
    }
    await client.query(
      `update media_task
       set media_item_id = $1,
           metadata_source = 'tmdb',
           external_id = $2
       where media_item_id = $3`,
      [canonicalId, canonicalIdentity.externalId, sourceItem.id]
    );
    await client.query(
      `update organize_task
       set media_item_id = $1,
           metadata_source = 'tmdb',
           external_id = $2
       where media_item_id = $3`,
      [canonicalId, canonicalIdentity.externalId, sourceItem.id]
    );
    await client.query(
      `update reconcile_task
       set media_item_id = $1,
           metadata_source = 'tmdb',
           external_id = $2
       where media_item_id = $3`,
      [canonicalId, canonicalIdentity.externalId, sourceItem.id]
    );
    await canonicalSubscriptionService.attachMediaItemToSubscriptions(
      client,
      {
        metadataSource: sourceItem.metadata_source,
        mediaType: sourceItem.media_type,
        externalId: sourceItem.external_id,
        mediaItemId: canonicalId
      }
    );
    await canonicalSubscriptionService.attachMediaItemToSubscriptions(
      client,
      {
        metadataSource: "tmdb",
        mediaType: canonicalIdentity.mediaType,
        externalId: canonicalIdentity.externalId,
        mediaItemId: canonicalId
      }
    );
    await client.query(
      `update media_external_link
       set canonical_media_item_id = $1,
           link_status = case
             when exists (
               select 1
               from link_conflict c
               where c.media_external_link_id = media_external_link.id
                 and c.status = 'open'
             ) then 'conflict'
             else 'linked'
           end
       where id = $2`,
      [canonicalId, link.id]
    );

    const remainingRefs = await client.query<{ exists: boolean }>(
      `select (
         exists (select 1 from cloud_file where media_item_id = $1)
         or exists (select 1 from media_task where media_item_id = $1)
         or exists (select 1 from organize_task where media_item_id = $1)
         or exists (select 1 from reconcile_task where media_item_id = $1)
         or exists (select 1 from coverage_record where media_item_id = $1)
         or exists (select 1 from subscription where media_item_id = $1)
       ) as exists`,
      [sourceItem.id]
    );
    if (!remainingRefs.rows[0]?.exists) {
      await client.query(
        `delete from episode
         where metadata_source = $1 and external_id = $2`,
        [sourceItem.metadata_source, sourceItem.external_id]
      );
      await client.query("delete from media_item where id = $1", [
        sourceItem.id
      ]);
    }

    await writeAuditLog(client, {
      entityType: "media_external_link",
      entityId: link.id,
      action: "merge",
      actor: input.actor,
      detail: {
        sourceIdentity: {
          metadataSource: sourceItem.metadata_source,
          mediaType: sourceItem.media_type,
          externalId: sourceItem.external_id
        },
        canonicalIdentity,
        sourceMediaItemId: sourceItem.id,
        canonicalMediaItemId: canonicalId,
        filesMoved: lockedFiles.rows.filter(
          (row) => row.media_item_id === sourceItem.id
        ).length,
        coverageBefore: lockedCoverage.rows.length,
        coverageKept: winners.length,
        cloudFileIds: lockedFiles.rows.map((row) => row.id)
      }
    });
    return {
      status: "merged",
      linkId: link.id,
      sourceMediaItemId: sourceItem.id,
      canonicalMediaItemId: canonicalId,
      filesMoved: lockedFiles.rows.filter(
        (row) => row.media_item_id === sourceItem.id
      ).length,
      coverageKept: winners.length
    } satisfies LibraryMergeResult;
  });
}

async function loadMergeLink(linkId: number): Promise<LinkMergeRow | null> {
  const link = await query<{
    id: number;
    metadata_source: string;
    media_type: MediaType;
    external_id: string;
    canonical_metadata_source: string | null;
    canonical_external_id: string | null;
    canonical_media_item_id: number | null;
    link_status: string;
  }>(
    `select id, metadata_source, media_type, external_id,
            canonical_metadata_source, canonical_external_id,
            canonical_media_item_id, link_status
     from media_external_link
     where id = $1`,
    [linkId]
  );
  const row = link.rows[0];
  if (!row) {
    return null;
  }
  const seasons = await query<{
    source_season_number: number;
    canonical_season_number: number;
  }>(
    `select source_season_number, canonical_season_number
     from media_season_link
     where media_external_link_id = $1
     order by source_season_number, canonical_season_number`,
    [linkId]
  );
  const grouping = new Map<number, number[]>();
  for (const season of seasons.rows) {
    const values = grouping.get(season.source_season_number) ?? [];
    values.push(season.canonical_season_number);
    grouping.set(season.source_season_number, values);
  }
  return {
    ...row,
    season_mappings: [...grouping.entries()].map(
      ([sourceSeasonNumber, canonicalSeasonNumbers]) => ({
        sourceSeasonNumber,
        canonicalSeasonNumbers
      })
    )
  };
}

async function loadEpisodeCounts(
  metadataSource: string,
  externalId: string
): Promise<Map<number, number>> {
  const result = await query<{ season_number: number; count: number }>(
    `select season_number, count(*)::int as count
     from episode
     where metadata_source = $1 and external_id = $2
     group by season_number`,
    [metadataSource, externalId]
  );
  return new Map(
    result.rows.map((row) => [row.season_number, row.count])
  );
}

async function loadCoverageRows(
  metadataSource: string,
  mediaType: MediaType,
  externalId: string
): Promise<Array<{ season_number: number }>> {
  const result = await query<{ season_number: number }>(
    `select season_number from coverage_record
     where metadata_source = $1 and media_type = $2 and external_id = $3`,
    [metadataSource, mediaType, externalId]
  );
  return result.rows;
}

async function recordSeasonMappingConflict(input: {
  link: LinkMergeRow;
  canonicalExternalId: string;
  sourceItem: MediaItemMergeRow;
  canonicalItem: MediaItemMergeRow | null;
  details: Record<string, unknown>;
}): Promise<void> {
  const detail = {
    sourceIdentity: {
      metadataSource: input.sourceItem.metadata_source,
      mediaType: input.sourceItem.media_type,
      externalId: input.sourceItem.external_id
    },
    canonicalIdentity: {
      metadataSource: "tmdb",
      mediaType: input.link.media_type,
      externalId: input.canonicalExternalId
    },
    sourceMediaItemId: input.sourceItem.id,
    canonicalMediaItemId: input.canonicalItem?.id ?? null,
    ...input.details
  };
  await withTransaction(async (client) => {
    const existing = await client.query<{ id: number }>(
      `select id from link_conflict
       where media_external_link_id = $1 and status = 'open'
         and kind = 'season_mapping'
       order by id
       limit 1
       for update`,
      [input.link.id]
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
         ) values ($1, 'season_mapping', 'open', $2::jsonb)`,
        [input.link.id, JSON.stringify(detail)]
      );
    }
    await client.query(
      `update media_external_link
       set link_status = 'conflict'
       where id = $1`,
      [input.link.id]
    );
  });
}

async function loadTargetAccounts(input: {
  link: LinkMergeRow;
  canonicalIdentity: {
    metadataSource: "tmdb";
    mediaType: MediaType;
    externalId: string;
  };
  mappings: Map<number, number>;
}): Promise<Map<number, number | null>> {
  const map = new Map<number, number | null>();
  const canonicalRows = await query<{
    season_number: number;
    target_cloud_account_id: number | null;
  }>(
    `select distinct on (season_number)
            season_number, target_cloud_account_id
     from subscription
     where metadata_source = $1 and media_type = $2 and external_id = $3
       and status in ('active', 'completed')
     order by season_number,
              case when status = 'active' then 0 else 1 end,
              updated_at desc, id desc`,
    [
      input.canonicalIdentity.metadataSource,
      input.canonicalIdentity.mediaType,
      input.canonicalIdentity.externalId
    ]
  );
  for (const row of canonicalRows.rows) {
    map.set(row.season_number, row.target_cloud_account_id);
  }
  const sourceRows = await query<{
    season_number: number;
    target_cloud_account_id: number | null;
  }>(
    `select distinct on (season_number)
            season_number, target_cloud_account_id
     from subscription
     where metadata_source = $1 and media_type = $2 and external_id = $3
       and status in ('active', 'completed')
     order by season_number,
              case when status = 'active' then 0 else 1 end,
              updated_at desc, id desc`,
    [input.link.metadata_source, input.link.media_type, input.link.external_id]
  );
  for (const row of sourceRows.rows) {
    const canonicalSeason =
      input.link.media_type === "movie"
        ? 0
        : input.mappings.get(row.season_number);
    if (
      canonicalSeason !== undefined &&
      !map.has(canonicalSeason)
    ) {
      map.set(canonicalSeason, row.target_cloud_account_id);
    }
  }
  return map;
}

function accountRank(order: DriveOrder, accountId: number): number {
  const index = order.accountOrder.indexOf(accountId);
  return index >= 0 ? index : Number.MAX_SAFE_INTEGER;
}
