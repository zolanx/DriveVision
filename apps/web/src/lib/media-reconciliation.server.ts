import "server-only";
import { type MediaType } from "@drivevision/core";
import { query } from "./db.server";
import { mergeLinkedMediaLibrary } from "./library-merge.server";
import {
  resolveMediaIdentity,
  type CrossSourceIdentity
} from "./media-links.server";
import { canonicalSubscriptionService } from "./canonical-subscription-service.server";
import { getSettings } from "./settings.server";

export interface CrossSourceReconcileResult {
  processed: number;
  linked: number;
  subscriptionsMerged: number;
  librariesMerged: number;
  conflicts: number;
  skipped: number;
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
      const subscriptionResult =
        await canonicalSubscriptionService.reconcileLegacySourceSubscriptions(
          {
            resolution,
            actor
          }
        );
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
