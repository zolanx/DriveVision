import { getSettingsView } from "@/lib/settings.server";
import { getNotificationSettingsView } from "@/lib/notifications.server";
import { SettingsForm } from "@/components/settings-form";

export const metadata = { title: "设置" };

export default async function SettingsPage() {
  const [settings, notificationSettings] = await Promise.all([
    getSettingsView(),
    getNotificationSettingsView()
  ]);
  return (
    <div className="card settings-card">
      <SettingsForm
        initial={settings}
        notificationSettings={notificationSettings}
      />
    </div>
  );
}
