import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell } from "lucide-react";
import { deleteNotifications, listNotifications, markRead, type NotificationRow } from "../api";
import { ErrorBox, Loading, PageHeader, StatusBadge, SuccessBox, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";

export default function NotificationsPage() {
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    listNotifications(unreadOnly)
      .then((rows) => {
        setItems(rows);
        setSelected([]);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [unreadOnly]);

  const toggle = (id: number) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
    );
  };

  return (
    <section>
      <PageHeader
        title="通知"
        description="系统事件与巡检结果。"
        actions={
          <>
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              <Checkbox checked={unreadOnly} onCheckedChange={(checked) => setUnreadOnly(checked === true)} />
              只看未读
            </label>
            <Button
              size="sm"
              disabled={selected.length === 0}
              onClick={async () => {
                try {
                  await markRead(selected);
                  setMessage("已标记为已读");
                  load();
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "操作失败");
                }
              }}
            >
              标记已读
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={selected.length === 0}
              onClick={async () => {
                if (!confirm(`删除 ${selected.length} 条通知？`)) return;
                try {
                  await deleteNotifications(selected);
                  setMessage("已删除");
                  load();
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "删除失败");
                }
              }}
            >
              删除
            </Button>
          </>
        }
      />
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <Bell className="size-5 text-ink-muted" />
          <h2 className="m-0 text-base font-semibold">没有通知</h2>
          <p className="m-0 text-[13px] text-ink-muted">巡检成功、失败或插件事件会在这里出现。</p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <Card
              key={item.id}
              className={`p-4 ${item.readAt ? "" : "border-l-2 border-l-accent"}`}
            >
              <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                <label className="flex items-center gap-2">
                  <Checkbox checked={selected.includes(item.id)} onCheckedChange={() => toggle(item.id)} />
                  <strong className="text-[14px] font-semibold">{item.title}</strong>
                </label>
                <StatusBadge status={item.severity === "error" ? "failed" : item.severity === "warning" ? "pending" : "completed"} />
              </div>
              <p className="mb-2 mt-0 text-[13px] text-ink-secondary">{item.body}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                <span className="font-mono">
                  {item.eventCode} · {formatDate(item.createdAt)}
                  {item.readAt ? " · 已读" : ""}
                </span>
                {item.linkPath ? (
                  <Button asChild variant="link" size="sm">
                    <Link to={item.linkPath}>查看</Link>
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
