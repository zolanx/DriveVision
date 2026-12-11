import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { testNotificationChannel } from "@/lib/notifications.server";
import { AppError } from "@drivevision/core";

function parseId(value: string): number {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("VALIDATION_ERROR", "通知渠道 ID 不合法。");
  }
  return id;
}

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const id = parseId((await context.params).id);
    return ok(await testNotificationChannel(id));
  } catch (error) {
    return fail(error);
  }
}
