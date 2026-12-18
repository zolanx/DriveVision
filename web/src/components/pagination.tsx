import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function Pagination({
  page,
  totalPages,
  hrefForPage,
  ariaLabel = "分页"
}: {
  page: number;
  totalPages: number;
  hrefForPage: (page: number) => string;
  ariaLabel?: string;
}) {
  if (totalPages <= 1) return null;
  const pages = visiblePages(page, totalPages);
  return (
    <nav className="mt-4 flex flex-wrap items-center justify-between gap-3" aria-label={ariaLabel}>
      <span className="text-xs text-ink-muted">
        第 <span className="font-mono tabular-nums">{page}</span> /{" "}
        <span className="font-mono tabular-nums">{totalPages}</span> 页
      </span>
      <div className="flex items-center gap-1">
        <PageLink to={hrefForPage(page - 1)} disabled={page <= 1} label="上一页">
          <ChevronLeft className="size-4" />
          上一页
        </PageLink>
        {pages.map((item, index) =>
          item === null ? (
            <span key={`gap-${index}`} className="px-1.5 text-xs text-ink-muted">
              …
            </span>
          ) : (
            <Link
              key={item}
              to={hrefForPage(item)}
              aria-current={item === page ? "page" : undefined}
              className={cn(
                "grid h-8 min-w-8 place-items-center rounded-control border px-2 font-mono text-xs tabular-nums transition-colors",
                item === page
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
              )}
            >
              {item}
            </Link>
          )
        )}
        <PageLink to={hrefForPage(page + 1)} disabled={page >= totalPages} label="下一页">
          下一页
          <ChevronRight className="size-4" />
        </PageLink>
      </div>
    </nav>
  );
}

function PageLink({
  to,
  disabled,
  label,
  children
}: {
  to: string;
  disabled: boolean;
  label: string;
  children: ReactNode;
}) {
  if (disabled) {
    return (
      <Button type="button" variant="ghost" size="sm" disabled aria-label={label}>
        {children}
      </Button>
    );
  }
  return (
    <Button asChild variant="ghost" size="sm">
      <Link to={to} aria-label={label}>
        {children}
      </Link>
    </Button>
  );
}

function visiblePages(page: number, totalPages: number): Array<number | null> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  const pages: Array<number | null> = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(totalPages - 1, page + 1);
  if (start > 2) pages.push(null);
  for (let current = start; current <= end; current += 1) pages.push(current);
  if (end < totalPages - 1) pages.push(null);
  pages.push(totalPages);
  return pages;
}
