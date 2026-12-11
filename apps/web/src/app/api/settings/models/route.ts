import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  modelsUpdateSchema,
  saveManagedModels
} from "@/lib/settings.server";

export async function PUT(request: Request) {
  try {
    await requireApiSession();
    const input = await parseJson(request, (value) =>
      modelsUpdateSchema.parse(value)
    );
    return ok(await saveManagedModels(input.modelConfigs));
  } catch (error) {
    return fail(error);
  }
}
