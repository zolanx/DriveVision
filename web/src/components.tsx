import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { imageUrl, type MetadataSummary } from "./api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";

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

const statusLabels: Record<string, string> = {
  running: "运行中",
  queued: "排队中",
  succeeded: "已完成",
  partial: "部分完成",
  failed: "失败",
  error: "失败",
  retry_wait: "等待重试",
  cancelled: "已取消",
  completed: "已完成",
  active: "生效中",
  ignored: "已忽略",
  pending: "等待中",
  generated: "已生成",
  present: "可用",
  missing: "缺失",
  connected: "已连接",
  expired: "登录失效"
};

export function statusLabel(status: string) {
  return statusLabels[status] ?? status;
}

export function statusTone(status: string) {
  if (["succeeded", "completed", "active", "generated", "present", "connected"].includes(status)) {
    return "success" as const;
  }
  if (["failed", "error", "expired"].includes(status)) {
    return "danger" as const;
  }
  if (["running", "queued", "retry_wait"].includes(status)) {
    return "info" as const;
  }
  if (["warning", "partial", "pending"].includes(status)) {
    return "warning" as const;
  }
  return "default" as const;
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge variant={statusTone(status)}>{statusLabel(status)}</Badge>;
}

export function PageHeader({
  title,
  description,
  actions
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-tight">{title}</h1>
        {description ? <p className="mb-0 mt-1 text-[13px] text-ink-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Loading({ label = "加载中…" }: { label?: string }) {
  return <div className="py-10 text-center text-[13px] text-ink-muted">{label}</div>;
}

export function ErrorBox({ message }: { message: string }) {
  return message ? (
    <div className="mb-4 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2.5 text-[13px] text-danger">
      {message}
    </div>
  ) : null;
}

export function SuccessBox({ message }: { message: string }) {
  return message ? (
    <div className="mb-4 rounded-panel border border-success/30 bg-success/10 px-3 py-2.5 text-[13px] text-success">
      {message}
    </div>
  ) : null;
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
    <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
      <h2 className="m-0 text-base font-semibold">{title}</h2>
      {description ? <p className="m-0 max-w-lg text-[13px] text-ink-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return <Progress value={value} className={className} />;
}

export function MediaCard({
  item,
  href,
  action,
  progress
}: {
  item: MetadataSummary;
  href?: string;
  action?: ReactNode;
  progress?: { covered: number; total: number };
}) {
  const poster = imageUrl(item.source, item.posterPath, "w342");
  const content = (
    <>
      <div className="poster-wrap">
        {poster ? <img src={poster} alt={item.title} loading="lazy" /> : <span className="poster-placeholder">{item.title.slice(0, 1)}</span>}
        <span className="absolute left-2 top-2 rounded-[4px] bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {item.mediaType === "tv" ? "剧集" : "电影"}
        </span>
      </div>
      <div className="mt-2 min-w-0">
        <strong className="line-clamp-2 text-[13px] font-medium leading-snug text-ink">{item.title}</strong>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span>{item.year ?? "未知年份"}</span>
          {progress ? <span className="font-mono tabular-nums">{progress.covered}/{progress.total}</span> : null}
        </div>
        {progress && progress.total > 0 ? <Progress value={(progress.covered / progress.total) * 100} className="mt-1.5 h-1" /> : null}
      </div>
    </>
  );
  return (
    <article className="poster-card min-w-0">
      {href ? (
        <Link to={href} className="block">
          {content}
        </Link>
      ) : (
        <div>{content}</div>
      )}
      {action ? <div className="mt-2 flex flex-wrap gap-1.5">{action}</div> : null}
    </article>
  );
}

export function LinkButton({
  to,
  children,
  primary,
  variant,
  size
}: {
  to: string;
  children: ReactNode;
  primary?: boolean;
  variant?: "default" | "primary" | "secondary" | "ghost" | "danger" | "link";
  size?: "default" | "sm" | "lg" | "icon" | "icon-sm";
}) {
  return (
    <Button asChild variant={variant ?? (primary ? "primary" : "default")} size={size}>
      <Link to={to}>{children}</Link>
    </Button>
  );
}

export function StatCard({
  label,
  value,
  hint,
  to
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  to?: string;
}) {
  const body = (
    <Card className="h-full p-4">
      <div className="text-xs text-ink-muted">{label}</div>
      <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-ink">{value}</div>
      {hint ? <div className="mt-1 text-[11px] text-ink-muted">{hint}</div> : null}
    </Card>
  );
  return to ? (
    <Link to={to} className="block transition-colors hover:text-accent">
      {body}
    </Link>
  ) : (
    body
  );
}
