import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { testModelConnection } from "@/lib/model-test.server";
import {
  modelConnectionTestSchema,
  resolveModelConnectionTarget
} from "@/lib/settings.server";

export async function POST(request: Request) {
  try {
    await requireApiSession();
    const input = await parseJson(request, (value) =>
      modelConnectionTestSchema.parse(value)
    );
    const target = await resolveModelConnectionTarget(input);
    return ok(await testModelConnection(target));
  } catch (error) {
    return fail(error);
  }
}
