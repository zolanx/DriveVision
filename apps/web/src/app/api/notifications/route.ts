import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import {
  clearNotifications,
  listNotifications
} from "@/lib/notifications.server";
import { AppError, isNotificationSeverity } from "@drivevision/core";

export async function GET(request: Request) {
  await requireApiSession();
  try {
    const params = new URL(request.url).searchParams;
    const cursorValue = params.get("cursor");
    const cursor = cursorValue
      ? Math.max(1, Number.parseInt(cursorValue, 10) || 0)
      : null;
    const severity = params.get("severity");
    return ok(
      await listNotifications({
        cursor,
        limit: Number.parseInt(params.get("limit") ?? "30", 10) || 30,
        unread: params.get("unread") === "true",
        severity: isNotificationSeverity(severity) ? severity : null
      })
    );
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: Request) {
  await requireApiSession();
  try {
    const idsValue = new URL(request.url).searchParams.get("ids");
    const ids =
      idsValue === null
        ? undefined
        : idsValue
            .split(",")
            .map((value) => Number.parseInt(value.trim(), 10))
            .filter((value) => Number.isInteger(value) && value > 0);
    if (ids !== undefined && ids.length === 0) {
      throw new AppError("VALIDATION_ERROR", "请选择要清除的通知。");
    }
    return ok({ deleted: await clearNotifications(ids) });
  } catch (error) {
    return fail(error);
  }
}
