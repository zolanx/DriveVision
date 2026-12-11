import { NotificationCenter } from "@/components/notification-center";
import {
  listNotifications,
  type NotificationListResult
} from "@/lib/notifications.server";

export const metadata = { title: "通知" };

export default async function NotificationsPage() {
  let initial: NotificationListResult = {
    items: [],
    nextCursor: null,
    unreadCount: 0
  };
  let loadError = "";
  try {
    initial = await listNotifications({ limit: 30 });
  } catch {
    loadError = "通知暂时无法加载，请确认数据库迁移已执行。";
  }
  return (
    <>
      {loadError ? <div className="error-box page-alert">{loadError}</div> : null}
      <NotificationCenter initial={initial} />
    </>
  );
}
