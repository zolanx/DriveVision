import type { LogEntry } from "@/api";
import { cn } from "@/lib/utils";

export function LogList({
  entries,
  emptyText = "当前筛选条件下没有日志。"
}: {
  entries: LogEntry[];
  emptyText?: string;
}) {
  if (entries.length === 0) {
    return (
      <div className="flex min-h-32 items-center gap-2 rounded-control border border-dashed border-line-strong bg-surface/60 px-4 text-[13px] text-ink-muted">
        {emptyText}
      </div>
    );
  }
  return (
    <pre
      aria-label="日志文本"
      className={cn(
        "m-0 max-h-[62vh] overflow-auto rounded-control border border-line bg-surface-inset p-3",
        "whitespace-pre-wrap break-words font-mono text-[12px] leading-6 text-ink"
      )}
    >
      {entries.map((entry) => entry.line).join("\n")}
    </pre>
  );
}
