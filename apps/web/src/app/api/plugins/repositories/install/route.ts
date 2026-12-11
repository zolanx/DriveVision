import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { installPluginFromRepository } from "@/lib/plugin-repositories.server";

const installSchema = z.object({
  repositoryId: z.number().int().positive(),
  pluginId: z.string().trim().min(1).max(64)
});

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) =>
      installSchema.parse(value)
    );
    return ok(await installPluginFromRepository(input));
  } catch (error) {
    return fail(error);
  }
}
