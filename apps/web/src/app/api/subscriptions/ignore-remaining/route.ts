import { z } from "zod";
import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { query } from "@/lib/db.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";

const schema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumber: z.number().int().min(0).optional()
  });

export async function POST(request: Request) {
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
    const params: unknown[] = [
      identity.source,
      identity.externalId,
      input.mediaType
    ];
    let seasonClause = "";
    if (input.seasonNumber !== undefined) {
      params.push(input.seasonNumber);
      seasonClause = " and season_number = $4";
    }
    const result = await query(
      `update subscription
       set status = 'completed', completion_mode = 'manual'
       where metadata_source = $1 and external_id = $2 and media_type = $3
         and status = 'active'${seasonClause}
       returning id, season_number`,
      params
    );
    if (result.rowCount === 0) {
      throw new AppError("VALIDATION_ERROR", "没有可忽略剩余的活跃订阅。");
    }
    const ignoredSeasons = result.rows.map((row) => row.season_number);
    await logger.info("已忽略剩余未入库剧集，订阅已完成。", {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType,
      ignoredSeasons
    });
    return ok({ ignoredSeasons });
  } catch (error) {
    await logFailure({
      scope: "subscription",
      message: "忽略剩余失败。",
      error
    });
    return fail(error);
  }
}
