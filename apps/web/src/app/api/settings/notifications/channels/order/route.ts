import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  notificationChannelOrderSchema,
  reorderNotificationChannels
} from "@/lib/notifications.server";

export async function PATCH(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) =>
      notificationChannelOrderSchema.parse(value)
    );
    await reorderNotificationChannels(input);
    return ok({ reordered: true });
  } catch (error) {
    return fail(error);
  }
}
