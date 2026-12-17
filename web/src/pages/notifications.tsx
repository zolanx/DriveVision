import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  deleteNotifications,
  listNotifications,
  markRead,
  type NotificationRow
} from "../api";
import { ErrorBox, Loading, formatDate } from "../ui";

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
      <header className="page-header">
        <div>
          <h1>通知</h1>
          <p className="muted">系统事件与巡检结果。</p>
        </div>
        <div className="actions">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(event) => setUnreadOnly(event.target.checked)}
            />
            只看未读
          </label>
          <button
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
          </button>
          <button
            className="danger"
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
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="card empty">
          <h2>没有通知</h2>
          <p className="muted">巡检成功、失败或插件事件会在这里出现。</p>
        </div>
      ) : (
        <div className="stack">
          {items.map((item) => (
            <article className={`card notification ${item.readAt ? "" : "unread"}`} key={item.id}>
              <div className="section-head">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selected.includes(item.id)}
                    onChange={() => toggle(item.id)}
                  />
                  <strong>{item.title}</strong>
                </label>
                <span className={`badge ${item.severity === "error" ? "danger" : item.severity === "warning" ? "warn" : ""}`}>
                  {item.severity}
                </span>
              </div>
              <p>{item.body}</p>
              <p className="muted">
                {item.eventCode} · {formatDate(item.createdAt)}
                {item.readAt ? " · 已读" : ""}
              </p>
              {item.linkPath ? (
                <Link className="button" to={item.linkPath}>
                  查看
                </Link>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
