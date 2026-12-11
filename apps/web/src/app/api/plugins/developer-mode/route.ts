import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  isPluginDeveloperModeEnabled,
  setPluginDeveloperMode
} from "@/lib/plugin-developer-mode.server";

const updateSchema = z.object({
  enabled: z.boolean()
});

export async function GET() {
  await requireApiSession();
  try {
    return ok({ enabled: await isPluginDeveloperModeEnabled() });
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) => updateSchema.parse(value));
    return ok({ enabled: await setPluginDeveloperMode(input.enabled) });
  } catch (error) {
    return fail(error);
  }
}
