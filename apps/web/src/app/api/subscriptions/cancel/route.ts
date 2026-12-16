import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { cancelSubscriptions } from "@/lib/subscription-write.server";

const schema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumber: z.number().int().min(0).optional(),
    seasonNumbers: z.array(z.number().int().min(0)).min(1).max(100).optional()
  })
  .refine(
    (value) => !(value.seasonNumber !== undefined && value.seasonNumbers),
    { message: "seasonNumber 和 seasonNumbers 不能同时提供。" }
  );

export async function POST(request: Request) {
  const session = await requireApiSession();
  const actor = session.sub.trim() || "管理员";
  const logger = createLogger("subscription");
  try {
    const input = await parseJson(request, (value) => schema.parse(value));
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: input.mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    const { deletedSeasons } = await cancelSubscriptions({
      settings,
      identity: {
        source: identity.source,
        externalId: identity.externalId,
        mediaType: input.mediaType
      },
      seasonNumbers:
        input.seasonNumbers ??
        (input.seasonNumber !== undefined ? [input.seasonNumber] : undefined),
      actor
    });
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
