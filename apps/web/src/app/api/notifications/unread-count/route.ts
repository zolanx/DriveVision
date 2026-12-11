import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { getUnreadNotificationCount } from "@/lib/notifications.server";

export async function GET() {
  await requireApiSession();
  try {
    return ok({ count: await getUnreadNotificationCount() });
  } catch (error) {
    return fail(error);
  }
}
