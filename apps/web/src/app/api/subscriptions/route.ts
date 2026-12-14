import { z } from "zod";
import {
  AppError,
  assertValidSeasonNumbers,
  isCloudClientId,
  metadataProviderRegistry,
  SYSTEM_SUBSCRIPTION_SOURCE,
  type MediaType
} from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { withTransaction, queryOne } from "@/lib/db.server";
import { getSettings } from "@/lib/settings.server";
import { syncEpisodes } from "@/lib/media.server";
import { getCatalogEntries } from "@/lib/catalog.server";
import { driveOrderSchema } from "@/lib/drive-order.server";
import { loadCloudClientDefinitions } from "@/lib/cloud-client-registry.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import {
  getCachedMetadataDetail,
  getCachedMetadataSeason
} from "@/lib/metadata-cache.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";

const createSchema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumbers: z.array(z.number().int().min(0)).min(1).max(100),
    targetCloudAccountId: z.number().int().positive().nullable().optional(),
    driveOrder: driveOrderSchema.nullable().optional()
  });

export async function GET() {
  await requireApiSession();
  try {
    return ok(await getCatalogEntries({ onlySubscribed: true }));
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  const session = await requireApiSession();
  const subscriberName = session.sub.trim() || "管理员";
  const logger = createLogger("subscription");
  try {
    const cloudClients = await loadCloudClientDefinitions();
    const input = await parseJson(request, (value) => createSchema.parse(value));
    const mediaType = input.mediaType as MediaType;
    assertValidSeasonNumbers(mediaType, input.seasonNumbers);

    const targetId = input.targetCloudAccountId ?? null;
    const driveOrder = input.driveOrder ?? null;
    if (targetId !== null) {
      const account = await queryOne<{
        id: number;
        cloud_client_id: string;
        client_enabled: boolean;
      }>(
        `select ca.id, ca.cloud_client_id,
                coalesce(pi.enabled, false) as client_enabled
         from cloud_account ca
         left join plugin_installation pi on pi.plugin_id = ca.cloud_client_id
         where ca.id = $1 and ca.status = 'connected'`,
        [targetId]
      );
      if (
        !account ||
        !isCloudClientId(account.cloud_client_id) ||
        !account.client_enabled
      ) {
        throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。");
      }
      const definition = cloudClients.find(
        (item) => item.id === account.cloud_client_id
      );
      if (!definition || !definition.available) {
        throw new AppError(
          "NO_COMPATIBLE_CLOUD_ACCOUNT",
          `${definition?.name ?? account.cloud_client_id}账号暂不支持转存。`
        );
      }
    }

    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    if (
      mediaType === "tv" &&
      !metadataProviderRegistry.require(identity.source).manifest.capabilities
        .season
    ) {
      throw new AppError(
        "VALIDATION_ERROR",
        "该元数据源不提供分集数据，暂不支持直接订阅剧集。"
      );
    }
    const detail = (
      await getCachedMetadataDetail(
        settings,
        mediaType,
        identity.externalId,
        { source: identity.source }
      )
    ).data;
    if (mediaType === "tv") {
      const availableSeasons = new Set(detail.seasons.map((season) => season.seasonNumber));
      const invalid = input.seasonNumbers.find((season) => !availableSeasons.has(season));
      if (invalid !== undefined) {
        throw new AppError("VALIDATION_ERROR", `第 ${invalid} 季不存在。`);
      }
    }

    const episodeSets = await Promise.all(
      mediaType === "tv"
        ? input.seasonNumbers.map(async (seasonNumber) => ({
            seasonNumber,
            episodes: (
              await getCachedMetadataSeason(
                settings,
                identity.externalId,
                seasonNumber,
                { source: identity.source }
              )
            ).data
          }))
        : []
    );

    const result = await withTransaction(async (client) => {
      const duplicates = await client.query<{ season_number: number }>(
        `select season_number from subscription
         where metadata_source = $1 and external_id = $2
           and media_type = $3 and status = 'active'
           and season_number = any($4::int[])`,
        [
          identity.source,
          identity.externalId,
          mediaType,
          input.seasonNumbers
        ]
      );
      if (duplicates.rowCount && duplicates.rowCount > 0) {
        throw new AppError("DUPLICATE_SUBSCRIPTION", "该作品季已存在活跃订阅，请修改现有订阅。", {
          details: { seasonNumbers: duplicates.rows.map((row) => row.season_number) }
        });
      }

      const mediaItem = await client.query<{ id: number }>(
        `select id from media_item
         where metadata_source = $1 and external_id = $2 and media_type = $3`,
        [identity.source, identity.externalId, mediaType]
      );
      const mediaItemId = mediaItem.rows[0]?.id ?? null;

      for (const episodeSet of episodeSets) {
        await syncEpisodes(
          client,
          identity,
          episodeSet.episodes,
          mediaItemId
        );
      }
      const created = [];
      for (const seasonNumber of input.seasonNumbers) {
        const inserted = await client.query(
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
            identity.source,
            identity.externalId,
            mediaItemId,
            mediaType,
            seasonNumber,
            detail.title,
            detail.year,
            targetId,
            driveOrder ? JSON.stringify(driveOrder) : null,
            SYSTEM_SUBSCRIPTION_SOURCE,
            subscriberName
          ]
        );
        created.push(inserted.rows[0]);
      }
      return { subscriptions: created };
    });

    await logger.info(`已创建订阅《${detail.title}》。`, {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType,
      seasonNumbers: input.seasonNumbers,
      targetCloudAccountId: targetId,
      driveOrder
    });
    return ok(result);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const duplicate = new AppError(
        "DUPLICATE_SUBSCRIPTION",
        "该作品季已存在活跃订阅，请修改现有订阅。"
      );
      await logFailure({
        scope: "subscription",
        message: "创建订阅失败：已存在活跃订阅。",
        error: duplicate
      });
      return fail(duplicate);
    }
    await logFailure({
      scope: "subscription",
      message: "创建订阅失败。",
      error
    });
    return fail(error);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}
