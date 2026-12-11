import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  markNotificationsRead,
  notificationReadSchema
} from "@/lib/notifications.server";

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) =>
      notificationReadSchema.parse(value)
    );
    return ok({ updated: await markNotificationsRead(input) });
  } catch (error) {
    return fail(error);
  }
}
