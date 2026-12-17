import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listTasks, type TaskItem } from "../api";
import { ErrorBox, Loading, StatusBadge, formatDate } from "../ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const KINDS = [
  { value: "all", label: "全部" },
  { value: "inspection", label: "巡检" },
  { value: "organize", label: "整理" },
  { value: "reconcile", label: "对账" },
  { value: "scan", label: "扫描" },
  { value: "cleanup", label: "清理" },
  { value: "dedupe", label: "去重" },
  { value: "rename", label: "重命名" },
  { value: "work", label: "作品整理" }
];

export default function TasksPage() {
  const [kind, setKind] = useState("all");
  const status = "all";
  const [items, setItems] = useState<TaskItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    listTasks(kind === "all" ? "" : kind, status === "all" ? "" : status)
      .then((result) => setItems(result.items ?? []))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [kind]);

  return (
    <section>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {KINDS.map((item) => (
          <button
            key={item.value}
            type="button"
            onClick={() => setKind(item.value)}
            className={cn(
              "rounded-control border px-3 py-1.5 text-xs transition-colors",
              kind === item.value
                ? "border-accent bg-accent/10 text-accent"
                : "border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="flex min-h-40 flex-col items-start justify-center gap-1 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">没有任务</h2>
          <p className="m-0 text-[13px] text-ink-muted">触发巡检或整理后，任务会出现在这里。</p>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>任务</TableHead>
              <TableHead>类型</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>进度</TableHead>
              <TableHead>时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={`${item.kind}-${item.id}`}>
                <TableCell>
                  <Link to={`/tasks/${item.kind}/${item.id}`} className="font-medium text-ink hover:text-accent">
                    #{item.id} {item.title}
                  </Link>
                </TableCell>
                <TableCell>{kindLabel(item.kind)}</TableCell>
                <TableCell>
                  <StatusBadge status={item.status} />
                </TableCell>
                <TableCell>{resultText(item)}</TableCell>
                <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums">{formatDate(item.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

function kindLabel(kind: string) {
  return KINDS.find((item) => item.value === kind)?.label ?? kind;
}

function resultText(item: TaskItem) {
  if (item.kind === "inspection") return `${item.succeededCount}/${item.taskCount} 成功 · ${item.failedCount} 失败`;
  if (item.kind === "organize" || item.kind === "reconcile") {
    return `${item.foldersScanned} 个目录 · ${item.renamedVideos} 个重命名`;
  }
  return item.failedCount ? `${item.failedCount} 个错误` : "完成";
}
