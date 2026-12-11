"use client";

import Link from "next/link";
import { Bell, CheckCheck, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import { EmptyState } from "@/components/empty-state";
import { formatDateTime } from "@/lib/format";
import type {
  NotificationListResult,
  NotificationView
} from "@/lib/notifications.server";
import type { NotificationSeverity } from "@drivevision/core";

const severityLabels: Record<NotificationSeverity, string> = {
  info: "信息",
  warning: "警告",
  error: "错误"
};

const severityBadgeClasses: Record<NotificationSeverity, string> = {
  info: "badge-info",
  warning: "badge-warning",
  error: "badge-danger"
};

type Filter = "all" | "unread";

export function NotificationCenter({
  initial
}: {
  initial: NotificationListResult;
}) {
  const toast = useToast();
  const [items, setItems] = useState(initial.items);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [unreadCount, setUnreadCount] = useState(initial.unreadCount);
  const [filter, setFilter] = useState<Filter>("all");
  const [severity, setSeverity] = useState<NotificationSeverity | "all">("all");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState("");
  const [didLoad, setDidLoad] = useState(false);

  useEffect(() => {
    if (!didLoad && filter === "all" && severity === "all") {
      setDidLoad(true);
      return;
    }
    void loadNotifications(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, severity]);

  async function loadNotifications(reset: boolean) {
    if (reset) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setError("");
    try {
      const params = new URLSearchParams({ limit: "30" });
      if (filter === "unread") {
        params.set("unread", "true");
      }
      if (severity !== "all") {
        params.set("severity", severity);
      }
      if (!reset && nextCursor) {
        params.set("cursor", String(nextCursor));
      }
      const response = await fetch(`/api/notifications?${params.toString()}`);
      const payload = (await response.json()) as {
        ok: boolean;
        data?: NotificationListResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setError(payload.error?.message ?? "通知加载失败。");
        return;
      }
      setItems((current) =>
        reset ? payload.data!.items : [...current, ...payload.data!.items]
      );
      setNextCursor(payload.data.nextCursor);
      setUnreadCount(payload.data.unreadCount);
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  async function markAllRead() {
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
        toast.error(payload.error?.message ?? "标记已读失败。");
        return;
      }
      setItems((current) =>
        filter === "unread"
          ? []
          : current.map((item) => ({
              ...item,
              readAt: item.readAt ?? new Date().toISOString()
            }))
      );
      if (filter === "unread") {
        setNextCursor(null);
      }
      setUnreadCount(0);
      toast.success("已将全部通知标记为已读。");
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    }
  }

  async function clearAll() {
    setError("");
    try {
      const response = await fetch("/api/notifications", { method: "DELETE" });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { deleted: number };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "清除通知失败。");
        return;
      }
      setItems([]);
      setNextCursor(null);
      setUnreadCount(0);
      toast.success(`已从数据库删除 ${payload.data?.deleted ?? 0} 条通知。`);
      setClearOpen(false);
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    }
  }

  function markRead(notification: NotificationView) {
    if (notification.readAt) {
      return;
    }
    setItems((current) =>
      filter === "unread"
        ? current.filter((item) => item.id !== notification.id)
        : current.map((item) =>
            item.id === notification.id
              ? { ...item, readAt: new Date().toISOString() }
              : item
          )
    );
    setUnreadCount((count) => Math.max(0, count - 1));
    void fetch("/api/notifications/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [notification.id] })
    }).catch(() => undefined);
  }

  return (
    <>
      <div className="notification-toolbar">
        <div className="notification-filters" role="group" aria-label="通知筛选">
          <button
            type="button"
            className={`filter-chip${filter === "all" ? " is-active" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部
          </button>
          <button
            type="button"
            className={`filter-chip${filter === "unread" ? " is-active" : ""}`}
            onClick={() => setFilter("unread")}
          >
            未读
            {unreadCount > 0 ? <span>{unreadCount}</span> : null}
          </button>
          <select
            className="notification-severity-filter"
            value={severity}
            onChange={(event) =>
              setSeverity(event.target.value as NotificationSeverity | "all")
            }
            aria-label="按级别筛选"
          >
            <option value="all">全部级别</option>
            <option value="info">信息</option>
            <option value="warning">警告</option>
            <option value="error">错误</option>
          </select>
        </div>
        <div className="notification-toolbar-actions">
          <button
            type="button"
            className="button-secondary"
            onClick={markAllRead}
            disabled={unreadCount === 0}
          >
            <CheckCheck size={15} />
            全部已读
          </button>
          <button
            type="button"
            className="button-danger"
            onClick={() => setClearOpen(true)}
            disabled={loading}
          >
            <Trash2 size={15} />
            清除通知
          </button>
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      {loading ? (
        <div className="notification-page-status">
          <LoaderCircle className="spinner" size={16} />
          正在加载通知
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell size={25} />}
          title={filter === "unread" ? "没有未读通知" : "暂无通知"}
          description="巡检完成、网盘登录失效和手动任务结束后，通知会出现在这里。"
        />
      ) : (
        <>
          <div className="notification-list">
            {items.map((notification) => (
              <article
                key={notification.id}
                className={`notification-item${
                  notification.readAt ? "" : " is-unread"
                }`}
              >
                <span
                  className={`notification-severity is-${notification.severity}`}
                  aria-hidden="true"
                />
                <div className="notification-item-main">
                  <div className="notification-item-head">
                    <div>
                      <span
                        className={`badge ${severityBadgeClasses[notification.severity]}`}
                      >
                        {severityLabels[notification.severity]}
                      </span>
                      <span className="notification-event-label">
                        {notification.eventLabel}
                      </span>
                    </div>
                    <time>{formatDateTime(notification.createdAt)}</time>
                  </div>
                  <h2>{notification.title}</h2>
                  <p>{notification.body}</p>
                  {notification.linkPath ? (
                    <Link
                      href={notification.linkPath}
                      className="notification-link"
                      onClick={() => markRead(notification)}
                    >
                      查看详情
                    </Link>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
          {nextCursor ? (
            <button
              type="button"
              className="button-secondary notification-load-more"
              onClick={() => void loadNotifications(false)}
              disabled={loadingMore}
            >
              {loadingMore ? (
                <LoaderCircle className="spinner" size={15} />
              ) : null}
              {loadingMore ? "加载中" : "加载更多"}
            </button>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="清除全部通知？"
        description="通知会从数据库中物理删除，投递记录也会一并删除，无法恢复。"
        confirmLabel="清除通知"
        cancelLabel="取消"
        destructive
        onConfirm={clearAll}
      />
    </>
  );
}
