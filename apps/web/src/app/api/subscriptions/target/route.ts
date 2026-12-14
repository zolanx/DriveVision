import { z } from "zod";
import {
  AppError,
  isCloudClientId
} from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { query, queryOne } from "@/lib/db.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { loadCloudClientDefinitions } from "@/lib/cloud-client-registry.server";

const schema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    targetCloudAccountId: z.number().int().positive().nullable()
  });

export async function PATCH(request: Request) {
  await requireApiSession();
  const logger = createLogger("subscription");
  try {
    const cloudClients = await loadCloudClientDefinitions();
    const input = await parseJson(request, (value) => schema.parse(value));
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: input.mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    if (input.targetCloudAccountId !== null) {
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
        [input.targetCloudAccountId]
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
    const result = await query(
      `update subscription
       set target_cloud_account_id = $1
       where metadata_source = $2 and external_id = $3
         and media_type = $4 and status = 'active'
       returning id, season_number`,
      [
        input.targetCloudAccountId,
        identity.source,
        identity.externalId,
        input.mediaType
      ]
    );
    if (result.rowCount === 0) {
      throw new AppError("VALIDATION_ERROR", "没有可修改的活跃订阅。");
    }
    const updatedSeasons = result.rows.map((row) => row.season_number);
    await logger.info("订阅目标账号已更新。", {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType,
      targetCloudAccountId: input.targetCloudAccountId,
      updatedSeasons
    });
    return ok({ updatedSeasons });
  } catch (error) {
    await logFailure({
      scope: "subscription",
      message: "更新订阅目标账号失败。",
      error
    });
    return fail(error);
  }
}
