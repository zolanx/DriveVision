import { z } from "zod";
import { AppError, type MediaType } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { getSubscriptionOptions } from "@/lib/subscription-options.server";

const querySchema = z.object({
  media_source: z.string().trim().min(1).max(64),
  media_type: z.enum(["movie", "tv"]),
  media_id: z.string().trim().min(1).max(200)
});

export async function GET(request: Request) {
  await requireApiSession();
  try {
    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      media_source: url.searchParams.get("media_source") ?? "",
      media_type: url.searchParams.get("media_type") ?? "",
      media_id: url.searchParams.get("media_id") ?? ""
    });
    if (!parsed.success) {
      throw new AppError(
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "缺少作品身份参数。"
      );
    }
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: parsed.data.media_type as MediaType,
      metadataSource: parsed.data.media_source,
      externalId: parsed.data.media_id
    });
    return ok(await getSubscriptionOptions(settings, identity));
  } catch (error) {
    return fail(error);
  }
}
