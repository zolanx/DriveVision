import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { query } from "@/lib/db.server";
import { driveOrderSchema } from "@/lib/drive-order.server";
import { AppError } from "@drivevision/core";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";

const schema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    driveOrder: driveOrderSchema.nullable()
  });

export async function PATCH(request: Request) {
  await requireApiSession();
  const logger = createLogger("subscription");
  try {
    const input = await parseJson(request, (value) => schema.parse(value));
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: input.mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    const result = await query<{ season_number: number }>(
      `update subscription
       set drive_order = $1::jsonb
       where metadata_source = $2 and external_id = $3
         and media_type = $4 and status = 'active'
       returning season_number`,
      [
        input.driveOrder ? JSON.stringify(input.driveOrder) : null,
        identity.source,
        identity.externalId,
        input.mediaType
      ]
    );
    if (result.rowCount === 0) {
      throw new AppError("VALIDATION_ERROR", "没有可修改的活跃订阅。");
    }
    const updatedSeasons = result.rows.map((row) => row.season_number);
    await logger.info(
      input.driveOrder
        ? "订阅巡检顺序已更新。"
        : "订阅已恢复使用全局巡检顺序。",
      {
        metadataSource: identity.source,
        externalId: identity.externalId,
        mediaType: input.mediaType,
        updatedSeasons,
        driveOrder: input.driveOrder
      }
    );
    return ok({ updatedSeasons });
  } catch (error) {
    await logFailure({
      scope: "subscription",
      message: "更新订阅巡检顺序失败。",
      error
    });
    return fail(error);
  }
}
