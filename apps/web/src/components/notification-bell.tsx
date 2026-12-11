"use client";

import * as Popover from "@radix-ui/react-popover";
import Link from "next/link";
import { Bell, CheckCheck, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { formatDateTime } from "@/lib/format";
import type {
  NotificationListResult,
  NotificationView
} from "@/lib/notifications.server";

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [recent, setRecent] = useState<NotificationView[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionPending, setActionPending] = useState<
    "read" | "clear" | null
  >(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function loadUnreadCount() {
      try {
        const response = await fetch("/api/notifications/unread-count");
        const payload = (await response.json()) as {
          ok: boolean;
          data?: { count: number };
        };
        if (!cancelled && response.ok && payload.ok) {
          setUnreadCount(payload.data?.count ?? 0);
        }
      } catch {
        // Keep the previous count when the app is offline.
      }
    }
    void loadUnreadCount();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void loadUnreadCount();
      }
    }, 60_000);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void loadUnreadCount();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  async function loadRecent() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/notifications?limit=6");
      const payload = (await response.json()) as {
        ok: boolean;
        data?: NotificationListResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setError(payload.error?.message ?? "通知加载失败。");
        return;
      }
      setRecent(payload.data.items);
      setUnreadCount(payload.data.unreadCount);
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }

  function markRead(notification: NotificationView) {
    if (notification.readAt) {
      return;
    }
    setUnreadCount((count) => Math.max(0, count - 1));
    setRecent((items) =>
      items.map((item) =>
        item.id === notification.id
          ? { ...item, readAt: new Date().toISOString() }
          : item
      )
    );
    void fetch("/api/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [notification.id] })
    }).catch(() => undefined);
  }

  async function markAllRead() {
    if (unreadCount === 0 || actionPending) {
      return;
    }
    setActionPending("read");
    setError("");
    try {
      const response = await fetch("/api/notifications/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ all: true })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "标记已读失败。");
        return;
      }
      const readAt = new Date().toISOString();
      setRecent((items) =>
        items.map((item) => ({ ...item, readAt: item.readAt ?? readAt }))
      );
      setUnreadCount(0);
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setActionPending(null);
    }
  }

  async function clearAll() {
    if (actionPending) {
      return;
    }
    setActionPending("clear");
    setError("");
    try {
      const response = await fetch("/api/notifications", { method: "DELETE" });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "清除通知失败。");
        return;
      }
      setRecent([]);
      setUnreadCount(0);
      setClearOpen(false);
    } catch {
      setError("网络请求失败，请稍后重试。");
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
          if (nextOpen) {
            void loadRecent();
          }
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className="icon-button notification-bell"
            aria-label={
              unreadCount > 0 ? `通知，${unreadCount} 条未读` : "通知"
            }
          >
            <Bell size={17} />
            {unreadCount > 0 ? (
              <span className="notification-badge" aria-hidden="true">
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            ) : null}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="notification-popover"
            sideOffset={8}
            align="end"
            onPointerDownOutside={(event) => {
              if (clearOpen) {
                event.preventDefault();
              }
            }}
            onFocusOutside={(event) => {
              if (clearOpen) {
                event.preventDefault();
              }
            }}
            onEscapeKeyDown={(event) => {
              if (clearOpen) {
                event.preventDefault();
              }
            }}
          >
            <div className="notification-popover-head">
              <strong>通知</strong>
              <div className="notification-popover-actions">
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => void markAllRead()}
                  disabled={
                    loading || actionPending !== null || unreadCount === 0
                  }
                  aria-label="全部标记为已读"
                  title="全部已读"
                >
                  {actionPending === "read" ? (
                    <LoaderCircle className="spinner" size={14} />
                  ) : (
                    <CheckCheck size={15} />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-button is-danger"
                  onClick={() => setClearOpen(true)}
                  disabled={
                    loading || actionPending !== null || recent.length === 0
                  }
                  aria-label="清除全部通知"
                  title="清除通知"
                >
                  {actionPending === "clear" ? (
                    <LoaderCircle className="spinner" size={14} />
                  ) : (
                    <Trash2 size={15} />
                  )}
                </button>
              </div>
            </div>
            {loading ? (
              <div className="notification-popover-status">
                <LoaderCircle className="spinner" size={15} />
                正在加载
              </div>
            ) : error ? (
              <div className="notification-popover-status is-error">
                {error}
              </div>
            ) : recent.length === 0 ? (
              <div className="notification-popover-status">暂无通知</div>
            ) : (
              <div className="notification-popover-list">
                {recent.map((notification) => (
                  <Link
                    key={notification.id}
                    href={notification.linkPath ?? "/notifications"}
                    className={`notification-popover-item${
                      notification.readAt ? "" : " is-unread"
                    }`}
                    onClick={() => {
                      markRead(notification);
                      setOpen(false);
                    }}
                  >
                    <span
                      className={`notification-severity is-${notification.severity}`}
                      aria-hidden="true"
                    />
                    <span className="notification-popover-copy">
                      <strong>{notification.title}</strong>
                      <span>{notification.eventLabel}</span>
                      <time>{formatDateTime(notification.createdAt)}</time>
                    </span>
                  </Link>
                ))}
              </div>
            )}
            <div className="notification-popover-footer">
              <Link href="/notifications" onClick={() => setOpen(false)}>
                查看全部通知
              </Link>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(nextOpen) => {
          if (!actionPending) {
            setClearOpen(nextOpen);
          }
        }}
        title="清除全部通知？"
        description="通知会从数据库中物理删除，投递记录也会一并删除，无法恢复。"
        confirmLabel="清除通知"
        cancelLabel="取消"
        destructive
        onConfirm={() => void clearAll()}
      />
    </>
  );
}
