import { z } from "zod";
import {
  AppError,
  assertValidSeasonNumbers,
  assertValidSeasonToggles,
  isCloudClientId,
  SYSTEM_SUBSCRIPTION_SOURCE,
  type DriveOrder,
  type SeasonSubscriptionToggle,
  type MediaType
} from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { queryOne } from "@/lib/db.server";
import { getSettings } from "@/lib/settings.server";
import { getCatalogEntries } from "@/lib/catalog.server";
import { driveOrderSchema } from "@/lib/drive-order.server";
import { loadCloudClientDefinitions } from "@/lib/cloud-client-registry.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import {
  createSubscriptionsForSeasons,
  reconcileSubscriptionSeasons
} from "@/lib/subscription-write.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const seasonToggleSchema = z.object({
  seasonNumber: z.number().int().min(1).max(100),
  subscribed: z.boolean()
});

const requestSchema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumbers: z
      .array(z.number().int().min(0))
      .min(1)
      .max(100)
      .optional(),
    seasons: z.array(seasonToggleSchema).min(1).max(100).optional(),
    targetCloudAccountId: z.number().int().positive().nullable().optional(),
    driveOrder: driveOrderSchema.nullable().optional()
  })
  .superRefine((value, context) => {
    if (!value.seasonNumbers && !value.seasons) {
      context.addIssue({
        code: "custom",
        message: "请提供 seasonNumbers 或 seasons。"
      });
    }
    if (value.seasonNumbers && value.seasons) {
      context.addIssue({
        code: "custom",
        message: "seasonNumbers 和 seasons 不能同时提供。"
      });
    }
    if (value.seasons && value.mediaType !== "tv") {
      context.addIssue({
        code: "custom",
        message: "电影订阅不支持按季对账。"
      });
    }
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
  const actor = session.sub.trim() || "管理员";
  const subscriberName = actor;
  const logger = createLogger("subscription");
  try {
    const cloudClients = await loadCloudClientDefinitions();
    const input = await parseJson(request, (value) =>
      requestSchema.parse(value)
    );
    const mediaType = input.mediaType as MediaType;
    if (input.seasonNumbers) {
      assertValidSeasonNumbers(mediaType, input.seasonNumbers);
    }
    if (input.seasons) {
      assertValidSeasonToggles(input.seasons);
    }

    const targetId = input.seasonNumbers
      ? input.targetCloudAccountId ?? null
      : null;
    const driveOrder = input.seasonNumbers
      ? input.driveOrder ?? null
      : null;
    if (input.seasonNumbers && targetId !== null) {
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

    if (input.seasons) {
      const result = await reconcileSubscriptionSeasons({
        settings,
        identity: {
          source: identity.source,
          externalId: identity.externalId,
          mediaType
        },
        seasons: input.seasons as SeasonSubscriptionToggle[],
        subscriberName,
        actor
      });
      await logger.info("订阅开关状态已更新。", {
        metadataSource: identity.source,
        externalId: identity.externalId,
        mediaType,
        createdSeasons: result.createdSeasons,
        removedSeasons: result.removedSeasons,
        unchangedSeasons: result.unchangedSeasons
      });
      return ok(result);
    }

    const seasonNumbers = input.seasonNumbers ?? [];
    const result = await createSubscriptionsForSeasons({
      settings,
      identity: {
        source: identity.source,
        externalId: identity.externalId,
        mediaType
      },
      seasonNumbers,
      targetCloudAccountId: targetId,
      driveOrder: driveOrder as DriveOrder | null,
      subscriberSource: SYSTEM_SUBSCRIPTION_SOURCE,
      subscriberName,
      actor
    });
    await logger.info(
      `已创建订阅《${result.subscriptions[0]?.title ?? identity.externalId}》。`,
      {
        metadataSource: identity.source,
        externalId: identity.externalId,
        mediaType,
        seasonNumbers,
        targetCloudAccountId: targetId,
        driveOrder
      }
    );
    return ok(result);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const duplicate = new AppError(
        "DUPLICATE_SUBSCRIPTION",
        "该作品季已存在订阅，请修改现有订阅。"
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
