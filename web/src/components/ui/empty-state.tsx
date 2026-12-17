import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon,
  title,
  description,
  action,
  className
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-48 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6",
        className
      )}
    >
      {icon ? <div className="grid size-10 place-items-center rounded-control border border-line bg-surface text-ink-muted">{icon}</div> : null}
      <h2 className="m-0 text-base font-semibold">{title}</h2>
      {description ? <p className="m-0 max-w-lg text-[13px] text-ink-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
