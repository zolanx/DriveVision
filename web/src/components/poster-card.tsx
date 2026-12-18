import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

export function PosterCard({
  href,
  title,
  year,
  label,
  posterUrl,
  progress,
  menu
}: {
  href: string;
  title: string;
  year: number | null;
  label?: string;
  posterUrl: string | null;
  progress?: { covered: number; total: number };
  menu?: ReactNode;
}) {
  const percent =
    progress && progress.total > 0
      ? Math.min(100, (progress.covered / progress.total) * 100)
      : 0;
  return (
    <div className="relative min-w-0">
      <Link to={href} className="block min-w-0">
        <div className="poster-wrap border border-line transition-colors hover:border-line-strong">
          {posterUrl ? (
            <img
              src={posterUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{title.slice(0, 1)}</div>
          )}
          {label ? (
            <span
              className="absolute left-1.5 top-1.5 max-w-[calc(100%-12px)] truncate rounded-chip bg-media-overlay px-1.5 py-0.5 text-[11px] font-medium leading-4 text-media-overlay-ink"
              title={label}
            >
              {label}
            </span>
          ) : null}
        </div>
        <div className="mt-2 truncate text-sm font-medium">{title}</div>
        <div className="mt-0.5 flex justify-between gap-2 text-meta tabular-nums text-ink-muted">
          <span>{year ?? "未知年份"}</span>
          {progress ? (
            <span className="font-mono">
              {progress.covered}/{progress.total}
            </span>
          ) : null}
        </div>
        {progress && progress.total > 0 ? (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-raised">
            <span
              className={cn("block h-full rounded-full bg-accent")}
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : null}
      </Link>
      {menu ? <div className="absolute right-1.5 top-1.5 z-10">{menu}</div> : null}
    </div>
  );
}
