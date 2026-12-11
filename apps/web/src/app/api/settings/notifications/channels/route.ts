import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  createNotificationChannel,
  getNotificationSettingsView,
  notificationChannelCreateSchema
} from "@/lib/notifications.server";

export async function GET() {
  await requireApiSession();
  try {
    return ok(await getNotificationSettingsView());
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) =>
      notificationChannelCreateSchema.parse(value)
    );
    return ok(await createNotificationChannel(input));
  } catch (error) {
    return fail(error);
  }
}
