import { Link } from "react-router-dom";
import { imageUrl, type MetadataSummary } from "./api";
import type { ReactNode } from "react";

export function formatBytes(value: number | null | undefined) {
  if (value === null || value === undefined || value <= 0) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

export function formatDate(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function statusLabel(status: string) {
  const labels: Record<string, string> = {
    running: "运行中",
    queued: "排队中",
    succeeded: "已完成",
    partial: "部分完成",
    failed: "失败",
    retry_wait: "等待重试",
    cancelled: "已取消",
    completed: "已完成",
    active: "生效中",
    ignored: "已忽略",
    pending: "等待中",
    generated: "已生成"
  };
  return labels[status] ?? status;
}

export function Loading() {
  return <div className="muted">加载中…</div>;
}

export function ErrorBox({ message }: { message: string }) {
  return message ? <div className="error">{message}</div> : null;
}

export function Empty({
  title,
  description,
  action
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="card empty">
      <h2>{title}</h2>
      {description ? <p className="muted">{description}</p> : null}
      {action ? <div className="actions center">{action}</div> : null}
    </div>
  );
}

export function Progress({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className="progress" aria-label={`进度 ${Math.round(clamped)}%`}>
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function MediaCard({
  item,
  href,
  action
}: {
  item: MetadataSummary;
  href?: string;
  action?: ReactNode;
}) {
  const poster = imageUrl(item.source, item.posterPath, "w342");
  const content = (
    <>
      <div className="poster">
        {poster ? <img src={poster} alt={item.title} loading="lazy" /> : <span>{item.title.slice(0, 1)}</span>}
      </div>
      <div className="media-card-body">
        <strong>{item.title}</strong>
        <span className="muted">
          {item.mediaType === "tv" ? "剧集" : "电影"}
          {item.year ? ` · ${item.year}` : ""}
          {item.voteAverage ? ` · ${item.voteAverage.toFixed(1)}` : ""}
        </span>
      </div>
    </>
  );
  return (
    <article className="media-card">
      {href ? (
        <Link to={href} className="media-card-link">
          {content}
        </Link>
      ) : (
        <div className="media-card-link">{content}</div>
      )}
      {action ? <div className="actions">{action}</div> : null}
    </article>
  );
}

export function LinkButton({ to, children, primary }: { to: string; children: ReactNode; primary?: boolean }) {
  return (
    <Link className={`button${primary ? " primary" : ""}`} to={to}>
      {children}
    </Link>
  );
}
