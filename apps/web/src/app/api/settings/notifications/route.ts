import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { getNotificationSettingsView } from "@/lib/notifications.server";

export async function GET() {
  await requireApiSession();
  try {
    return ok(await getNotificationSettingsView());
  } catch (error) {
    return fail(error);
  }
}
