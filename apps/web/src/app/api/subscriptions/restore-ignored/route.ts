import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { restoreIgnoredSubscriptions } from "@/lib/subscription-write.server";

const schema = z.object({
  metadataSource: z.string().trim().min(1).max(64),
  externalId: z.string().trim().min(1).max(200),
  mediaType: z.enum(["movie", "tv"])
});

export async function POST(request: Request) {
  const session = await requireApiSession();
  const actor = session.sub.trim() || "管理员";
  const logger = createLogger("subscription");
  try {
    const input = await parseJson(request, (value) =>
      schema.parse(value)
    );
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: input.mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    const { restoredSeasons } = await restoreIgnoredSubscriptions({
      settings,
      identity: {
        source: identity.source,
        externalId: identity.externalId,
        mediaType: input.mediaType
      },
      actor
    });
    await logger.info("已撤回忽略，订阅恢复为订阅中。", {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType,
      restoredSeasons
    });
    return ok({ restoredSeasons });
  } catch (error) {
    await logFailure({
      scope: "subscription",
      message: "撤回忽略失败。",
      error
    });
    return fail(error);
  }
}
