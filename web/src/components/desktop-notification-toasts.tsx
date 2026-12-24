import { useEffect } from "react";
import { desktopForegroundNotifications } from "@/api";
import { useToast } from "@/components/ui/toast";

const pollIntervalMs = 3000;

export function DesktopNotificationToasts() {
  const toast = useToast();

  useEffect(() => {
    let cancelled = false;
    let cursor: number | null = null;
    let polling = false;

    async function poll() {
      if (cancelled || polling) return;
      if (document.visibilityState !== "visible") return;
      polling = true;
      try {
        const result = await desktopForegroundNotifications(cursor ?? -1);
        if (cancelled) return;
        cursor = result.cursor;
        for (const item of result.items) {
          const message = item.body.trim() ? `${item.title}：${item.body}` : item.title;
          if (item.severity === "error") toast.error(message);
          else if (item.severity === "warning") toast.warning(message);
          else toast.info(message);
        }
      } catch {
        // Keep polling. Network and session errors stay with the notification bell.
      } finally {
        polling = false;
      }
    }

    void poll();
    const timer = window.setInterval(() => void poll(), pollIntervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [toast]);

  return null;
}
