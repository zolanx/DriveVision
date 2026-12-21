import * as Popover from "@radix-ui/react-popover";
import { Link, useLocation } from "react-router-dom";
import { Bell, CheckCheck, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  deleteNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  unreadCount,
  type NotificationRow
} from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/ui";
import {
  notificationSeverityDotClass
} from "@/lib/notifications";
import { cn } from "@/lib/utils";

type ActionPending = "read" | "clear" | null;

export function NotificationBell() {
  const location = useLocation();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [recent, setRecent] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionPending, setActionPending] = useState<ActionPending>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const result = await unreadCount();
        if (!cancelled) setUnread(result.count ?? 0);
      } catch {
        // Keep the previous count while offline.
      }
    }
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 60_000);
    const onVisibilityChange = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [location.pathname]);

  async function loadRecent() {
    setLoading(true);
    setError("");
    try {
      const result = await listNotifications({ limit: 6 });
      setRecent(result.items);
      setUnread(result.unreadCount);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "通知加载失败。");
    } finally {
      setLoading(false);
    }
  }

  function markOne(notification: NotificationRow) {
    if (notification.readAt) return;
    setUnread((current) => Math.max(0, current - 1));
    setRecent((current) =>
      current.map((item) =>
        item.id === notification.id
          ? { ...item, readAt: new Date().toISOString() }
          : item
      )
    );
    void markNotificationsRead([notification.id]).catch(() => {
      toast.error("标记通知已读失败。");
    });
  }

  async function markAllRead() {
    if (unread === 0 || actionPending) return;
    setActionPending("read");
    setError("");
    try {
      await markAllNotificationsRead();
      setRecent((current) =>
        current.map((item) => ({
          ...item,
          readAt: item.readAt ?? new Date().toISOString()
        }))
      );
      setUnread(0);
      toast.success("已将全部通知标记为已读。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "标记已读失败。");
    } finally {
      setActionPending(null);
    }
  }

  async function clearAll() {
    if (actionPending) return;
    setActionPending("clear");
    setError("");
    try {
      const result = await deleteNotifications();
      setRecent([]);
      setUnread(0);
      setClearOpen(false);
      toast.success(`已从数据库删除 ${result.deleted} 条通知。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "清除通知失败。");
    } finally {
      setActionPending(null);
    }
  }

  return (
    <>
      <Popover.Root
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) void loadRecent();
        }}
      >
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="relative"
            aria-label={unread > 0 ? `通知，${unread} 条未读` : "通知"}
            title="通知"
          >
            <Bell />
            {unread > 0 ? (
              <span
                className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white"
                aria-hidden="true"
              >
                {unread > 99 ? "99+" : unread}
              </span>
            ) : null}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={8}
            className="z-50 w-[min(360px,calc(100vw-24px))] overflow-hidden rounded-overlay border border-line-strong bg-surface p-0 text-ink shadow-[var(--shadow-overlay)] focus:outline-none"
            onPointerDownOutside={(event) => {
              if (clearOpen) event.preventDefault();
            }}
            onFocusOutside={(event) => {
              if (clearOpen) event.preventDefault();
            }}
            onEscapeKeyDown={(event) => {
              if (clearOpen) event.preventDefault();
            }}
          >
            <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
              <strong className="text-[13px] font-semibold">通知</strong>
              <div className="flex items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void markAllRead()}
                  disabled={loading || actionPending !== null || unread === 0}
                  aria-label="全部标记为已读"
                  title="全部已读"
                >
                  {actionPending === "read" ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <CheckCheck />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-danger hover:bg-danger/10 hover:text-danger"
                  onClick={() => setClearOpen(true)}
                  disabled={loading || actionPending !== null || recent.length === 0}
                  aria-label="清除全部通知"
                  title="清除通知"
                >
                  {actionPending === "clear" ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <Trash2 />
                  )}
                </Button>
              </div>
            </div>
            {loading ? (
              <div className="flex items-center justify-center gap-2 px-3 py-10 text-xs text-ink-muted">
                <LoaderCircle className="size-4 animate-spin" />
                正在加载
              </div>
            ) : error ? (
              <div className="px-3 py-5 text-xs text-danger">{error}</div>
            ) : recent.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-ink-muted">
                暂无通知
              </div>
            ) : (
              <div className="max-h-[360px] divide-y divide-line overflow-y-auto">
                {recent.map((notification) => (
                  <Link
                    key={notification.id}
                    to={notification.linkPath ?? "/notifications"}
                    className={cn(
                      "flex gap-2.5 px-3 py-3 text-inherit transition-colors hover:bg-surface-hover",
                      !notification.readAt && "bg-accent/5"
                    )}
                    onClick={() => {
                      markOne(notification);
                      setOpen(false);
                    }}
                  >
                    <span
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        notificationSeverityDotClass(notification.severity)
                      )}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start justify-between gap-3">
                        <strong
                          className={cn(
                            "min-w-0 truncate text-[13px]",
                            !notification.readAt && "font-semibold"
                          )}
                        >
                          {notification.title}
                        </strong>
                        <time className="shrink-0 text-[11px] text-ink-muted">
                          {formatDate(notification.createdAt)}
                        </time>
                      </span>
                      <span className="mt-1 block truncate text-xs text-ink-muted">
                        {notification.eventLabel}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            )}
            <div className="border-t border-line px-3 py-2 text-center">
              <Link
                to="/notifications"
                className="text-xs text-accent hover:underline"
                onClick={() => setOpen(false)}
              >
                查看全部通知
              </Link>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(nextOpen) => {
          if (!actionPending) setClearOpen(nextOpen);
        }}
        title="清除全部通知？"
        description="通知会从数据库中物理删除，投递记录也会一并删除，无法恢复。"
        confirmLabel="清除通知"
        destructive
        pending={actionPending === "clear"}
        onConfirm={() => void clearAll()}
      />
    </>
  );
}
