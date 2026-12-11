import "server-only";
import {
  AppError,
  type MetadataEpisode,
  type PluginMetadataService,
  type PluginSubscriptionIdentity,
  type PluginSubscriptionResult,
  type PluginSubscriptionService,
  type PluginSubscriptionSubscriber
} from "@drivevision/core";
import { queryOne, withTransaction } from "./db.server";
import {
  getCachedMetadataDetail,
  getCachedMetadataSeason
} from "./metadata-cache.server";
import { createMetadataRuntime } from "./metadata.server";
import { syncEpisodes } from "./media.server";
import type { AppSettings } from "./settings.server";

export function createPluginMetadataService(
  settings: AppSettings
): PluginMetadataService {
  return {
    async search(source, query, page = 1) {
      const runtime = createMetadataRuntime(settings, source);
      if (!runtime.client.search) {
        throw new AppError(
          "PROVIDER_NOT_SUPPORTED",
          `${runtime.manifest.name}暂不支持搜索。`
        );
      }
      return runtime.client.search(query, page);
    },
    async detail(source, mediaType, externalId) {
      return (
        await getCachedMetadataDetail(settings, mediaType, externalId, {
          source
        })
      ).data;
    },
    async season(source, externalId, seasonNumber) {
      return (
        await getCachedMetadataSeason(settings, externalId, seasonNumber, {
          source
        })
      ).data;
    }
  };
}

export function createPluginSubscriptionService(): PluginSubscriptionService {
  return {
    find: findExistingSubscription,
    async ensureMovie(input) {
      const existing = await findExistingSubscription(input);
      if (existing) {
        return { status: "existing", subscriptionId: existing };
      }
      const inserted = await queryOne<{ id: number }>(
        `insert into subscription (
           metadata_source, external_id, media_type, season_number,
           title, year, target_cloud_account_id, drive_order,
           subscriber_source, subscriber_name, status
         ) values ($1, $2, 'movie', 0, $3, $4, null, null, $5, $6, 'active')
         on conflict do nothing
         returning id`,
        [
          input.metadataSource,
          input.externalId,
          input.title,
          input.year,
          input.subscriber.source,
          input.subscriber.name
        ]
      );
      if (inserted) {
        return { status: "subscribed", subscriptionId: inserted.id };
      }
      const concurrent = await findExistingSubscription(input);
      if (concurrent) {
        return { status: "existing", subscriptionId: concurrent };
      }
      throw new AppError("INTERNAL_ERROR", "电影订阅创建失败。");
    },
    async ensureTv(input) {
      const existing = await findExistingSubscription(input);
      if (existing) {
        return { status: "existing", subscriptionId: existing };
      }
      const result = await withTransaction(async (client) => {
        const mediaItem = await client.query<{ id: number }>(
          `select id from media_item
           where metadata_source = $1 and external_id = $2 and media_type = 'tv'`,
          [input.metadataSource, input.externalId]
        );
        await syncEpisodes(
          client,
          { source: input.metadataSource, externalId: input.externalId },
          input.episodes,
          mediaItem.rows[0]?.id ?? null
        );
        const inserted = await client.query<{ id: number }>(
          `insert into subscription (
             metadata_source, external_id, media_type, season_number,
             title, year, target_cloud_account_id, drive_order,
             subscriber_source, subscriber_name, status
           ) values ($1, $2, 'tv', $3, $4, $5, null, null, $6, $7, 'active')
           on conflict do nothing
           returning id`,
          [
            input.metadataSource,
            input.externalId,
            input.seasonNumber,
            input.title,
            input.year,
            input.subscriber.source,
            input.subscriber.name
          ]
        );
        if (inserted.rows[0]) {
          return {
            status: "subscribed" as const,
            subscriptionId: inserted.rows[0].id
          };
        }
        const concurrent = await client.query<{ id: number }>(
          `select id from subscription
           where metadata_source = $1 and external_id = $2
             and media_type = 'tv' and season_number = $3
             and status in ('active', 'completed')
           order by case when status = 'active' then 0 else 1 end, id
           limit 1`,
          [input.metadataSource, input.externalId, input.seasonNumber]
        );
        if (concurrent.rows[0]) {
          return {
            status: "existing" as const,
            subscriptionId: concurrent.rows[0].id
          };
        }
        throw new AppError("INTERNAL_ERROR", "剧集订阅创建失败。");
      });
      return result;
    }
  };
}

async function findExistingSubscription(
  input: PluginSubscriptionIdentity
): Promise<number | null> {
  const row = await queryOne<{ id: number }>(
    `select id from subscription
     where metadata_source = $1 and external_id = $2
       and media_type = $3 and season_number = $4
       and status in ('active', 'completed')
     order by case when status = 'active' then 0 else 1 end, id
     limit 1`,
    [
      input.metadataSource,
      input.externalId,
      input.mediaType,
      input.seasonNumber
    ]
  );
  return row?.id ?? null;
}
