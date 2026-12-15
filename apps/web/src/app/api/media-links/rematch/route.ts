import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { rematchMediaIdentity } from "@/lib/media-links.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";
import { getSettings } from "@/lib/settings.server";

const schema = z.object({
  metadataSource: z.string().trim().min(1).max(64),
  externalId: z.string().trim().min(1).max(200),
  mediaType: z.enum(["movie", "tv"]),
  canonicalExternalId: z
    .string()
    .trim()
    .regex(/^\d+$/, "TMDB ID 无效。"),
  seasonMappings: z
    .array(
      z.object({
        sourceSeasonNumber: z.number().int().positive(),
        canonicalSeasonNumbers: z
          .array(z.number().int().positive())
          .min(1)
      })
    )
    .max(100)
    .default([])
});

export async function POST(request: Request) {
  const session = await requireApiSession();
  const actor = session.sub.trim() || "管理员";
  try {
    const input = await parseJson(request, (value) => schema.parse(value));
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType: input.mediaType,
      metadataSource: input.metadataSource,
      externalId: input.externalId
    });
    return ok(
      await rematchMediaIdentity({
        settings,
        identity: {
          metadataSource: identity.source,
          mediaType: identity.mediaType,
          externalId: identity.externalId
        },
        canonicalExternalId: input.canonicalExternalId,
        seasonMappings: input.seasonMappings,
        actor
      })
    );
  } catch (error) {
    return fail(error);
  }
}
