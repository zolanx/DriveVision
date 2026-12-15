import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { ignoreRemainingSubscriptions } from "@/lib/subscription-write.server";

const schema = z
  .object({
    metadataSource: z.string().trim().min(1).max(64),
    externalId: z.string().trim().min(1).max(200),
    mediaType: z.enum(["movie", "tv"]),
    seasonNumber: z.number().int().min(0).optional()
  });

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
    const { ignoredSeasons } = await ignoreRemainingSubscriptions({
      settings,
      identity: {
        source: identity.source,
        externalId: identity.externalId,
        mediaType: input.mediaType
      },
      seasonNumber: input.seasonNumber,
      actor
    });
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
