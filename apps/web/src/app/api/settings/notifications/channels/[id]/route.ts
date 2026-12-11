import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  deleteNotificationChannel,
  notificationChannelUpdateSchema,
  updateNotificationChannel
} from "@/lib/notifications.server";
import { AppError } from "@drivevision/core";

function parseId(value: string): number {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError("VALIDATION_ERROR", "通知渠道 ID 不合法。");
  }
  return id;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const id = parseId((await context.params).id);
    const input = await parseJson(request, (value) =>
      notificationChannelUpdateSchema.parse(value)
    );
    return ok(await updateNotificationChannel(id, input));
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const id = parseId((await context.params).id);
    await deleteNotificationChannel(id);
    return ok({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
