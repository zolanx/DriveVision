import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, CheckCheck, LoaderCircle, Trash2 } from "lucide-react";
import {
  deleteNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  type NotificationRow,
  type NotificationSeverity
} from "../api";
import { ErrorBox, formatDate } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import {
  notificationSeverityBadgeVariant,
  notificationSeverityLabels
} from "@/lib/notifications";

type NotificationFilter = "all" | "unread";
type ActionPending = "read" | "clear" | null;

export default function NotificationsPage() {
  const toast = useToast();
  const requestId = useRef(0);
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [unread, setUnread] = useState(0);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [severity, setSeverity] = useState<NotificationSeverity | "all">("all");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionPending, setActionPending] = useState<ActionPending>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, severity]);

  async function load(reset: boolean) {
    const currentRequest = ++requestId.current;
    if (reset) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setError("");
    try {
      const result = await listNotifications({
        limit: 30,
        unread: filter === "unread",
        severity: severity === "all" ? undefined : severity,
        cursor: reset ? undefined : nextCursor
      });
      if (currentRequest !== requestId.current) return;
      setItems((current) =>
        reset ? result.items : [...current, ...result.items]
      );
      setNextCursor(result.nextCursor);
      setUnread(result.unreadCount);
    } catch (caught) {
      if (currentRequest === requestId.current) {
        setError(caught instanceof Error ? caught.message : "通知加载失败。");
      }
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  async function markAllRead() {
    if (unread === 0 || actionPending) return;
    setActionPending("read");
    setError("");
    try {
      await markAllNotificationsRead();
      setItems((current) =>
        filter === "unread"
          ? []
          : current.map((item) => ({
              ...item,
              readAt: item.readAt ?? new Date().toISOString()
            }))
      );
      if (filter === "unread") setNextCursor(null);
      setUnread(0);
      toast.success("已将全部通知标记为已读。");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "标记已读失败。");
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
      setItems([]);
      setNextCursor(null);
      setUnread(0);
      setClearOpen(false);
      toast.success(`已从数据库删除 ${result.deleted} 条通知。`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "清除通知失败。");
    } finally {
      setActionPending(null);
    }
  }

  function markOne(notification: NotificationRow) {
    if (notification.readAt) return;
    setItems((current) =>
      filter === "unread"
        ? current.filter((item) => item.id !== notification.id)
        : current.map((item) =>
            item.id === notification.id
              ? { ...item, readAt: new Date().toISOString() }
              : item
          )
    );
    setUnread((current) => Math.max(0, current - 1));
    void markNotificationsRead([notification.id]).catch(() => {
      toast.error("标记通知已读失败。");
      void load(true);
    });
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="通知筛选">
            <Button
              variant={filter === "all" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setFilter("all")}
            >
              全部
            </Button>
            <Button
              variant={filter === "unread" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setFilter("unread")}
            >
              未读
              {unread > 0 ? (
                <span className="rounded-full bg-surface-raised px-1.5 text-[10px] tabular-nums">
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </Button>
          </div>
          <Select
            value={severity}
            onValueChange={(value) =>
              setSeverity(value as NotificationSeverity | "all")
            }
          >
            <SelectTrigger className="h-8 w-[128px] text-xs" aria-label="按级别筛选">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部级别</SelectItem>
              <SelectItem value="info">信息</SelectItem>
              <SelectItem value="warning">警告</SelectItem>
              <SelectItem value="error">错误</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void markAllRead()}
            disabled={loading || actionPending !== null || unread === 0}
          >
            {actionPending === "read" ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <CheckCheck />
            )}
            全部已读
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => setClearOpen(true)}
            disabled={loading || actionPending !== null}
          >
            {actionPending === "clear" ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <Trash2 />
            )}
            清除通知
          </Button>
        </div>
      </div>

      <ErrorBox message={error} />

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-muted">
          <LoaderCircle className="size-4 animate-spin" />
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
          <div className="space-y-2">
            {items.map((notification) => (
              <Card
                key={notification.id}
                className={`p-4 ${
                  notification.readAt ? "" : "border-l-2 border-l-accent"
                }`}
              >
                <div className="min-w-0">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          notificationSeverityBadgeVariant[notification.severity]
                        }
                      >
                        {notificationSeverityLabels[notification.severity]}
                      </Badge>
                      <span className="text-xs text-ink-muted">
                        {notification.eventLabel}
                      </span>
                    </div>
                    <time className="text-[11px] text-ink-muted">
                      {formatDate(notification.createdAt)}
                    </time>
                  </div>
                  <h2 className="m-0 text-[14px] font-semibold">
                    {notification.title}
                  </h2>
                  <p className="mb-0 mt-1 text-[13px] text-ink-secondary">
                    {notification.body}
                  </p>
                  {notification.linkPath ? (
                    <Button asChild variant="link" size="sm" className="mt-2">
                      <Link
                        to={notification.linkPath}
                        onClick={() => markOne(notification)}
                      >
                        查看详情
                      </Link>
                    </Button>
                  ) : null}
                </div>
              </Card>
            ))}
          </div>
          {nextCursor ? (
            <div className="mt-5 flex justify-center">
              <Button
                variant="default"
                onClick={() => void load(false)}
                disabled={loadingMore}
              >
                {loadingMore ? (
                  <LoaderCircle className="animate-spin" />
                ) : null}
                {loadingMore ? "加载中" : "加载更多"}
              </Button>
            </div>
          ) : null}
        </>
      )}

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
