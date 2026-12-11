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
    const result = await query<{ season_number: number }>(
      `delete from subscription
       where metadata_source = $1 and external_id = $2 and media_type = $3
       ${seasonClause}
       returning season_number`,
      params
    );
    if (result.rowCount === 0) {
      throw new AppError("VALIDATION_ERROR", "没有可取消的订阅。");
    }
    const deletedSeasons = result.rows.map((row) => row.season_number);
    await logger.info("订阅已删除。", {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType,
      deletedSeasons
    });
    return ok({ deletedSeasons });
  } catch (error) {
    await logFailure({
      scope: "subscription",
      message: "删除订阅失败。",
      error
    });
    return fail(error);
  }
}
