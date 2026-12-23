import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ListChecks } from "lucide-react";
import { listTasks, type TaskItem, type TaskListResponse } from "../api";
import { ErrorBox, Loading } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pagination } from "@/components/pagination";
import { TaskStatusBadge } from "@/components/task-status-badge";
import { cn } from "@/lib/utils";
import {
  TASK_KINDS,
  formatShortDateTime,
  taskDisplayTitle,
  taskKindLabel,
  taskResultText,
  taskTriggerLabel
} from "@/lib/task-format";

const KIND_FILTERS: Array<{ value: string | null; label: string }> = [
  { value: null, label: "全部类型" },
  ...TASK_KINDS.map((item) => ({ value: item.value as string, label: item.label }))
];

const STATUS_FILTERS: Array<{ value: string | null; label: string }> = [
  { value: null, label: "全部状态" },
  { value: "running", label: "运行中" },
  { value: "succeeded", label: "成功" },
  { value: "partial_failed", label: "部分失败" },
  { value: "failed", label: "失败" },
  { value: "cancelled", label: "已停止" },
  { value: "interrupted", label: "已中断" }
];

export default function TasksPage() {
  const [searchParams] = useSearchParams();
  const kind = parseKind(searchParams.get("kind"));
  const status = parseStatus(searchParams.get("status"));
  const page = parsePage(searchParams.get("page"));
  const [data, setData] = useState<TaskListResponse>({
    items: [],
    totalCount: 0,
    page: 1,
    totalPages: 1
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    listTasks(kind ?? "", status ?? "", page)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, status, page]);

  return (
    <section>
      <ErrorBox message={error} />
      <nav className="mb-4 flex flex-wrap items-center gap-2" aria-label="任务筛选">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="任务类型">
          {KIND_FILTERS.map((item) => (
            <Link
              key={item.value ?? "all"}
              to={buildHref(1, item.value, status)}
              aria-current={kind === item.value ? "true" : undefined}
              className={cn(
                "rounded-control border px-3 py-1.5 text-xs transition-colors",
                kind === item.value
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
              )}
            >
              {item.label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="任务状态">
          {STATUS_FILTERS.map((item) => (
            <Link
              key={item.value ?? "all"}
              to={buildHref(1, kind, item.value)}
              aria-current={status === item.value ? "true" : undefined}
              className={cn(
                "rounded-control border px-3 py-1.5 text-xs transition-colors",
                status === item.value
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
              )}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </nav>

      {loading ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={<ListChecks className="size-5" />}
          title="还没有任务记录"
          description="在媒体库执行从现有文件导入，或在媒体详情执行扫描入库、媒体清理、文件去重、重命名或作品整理后，任务会出现在这里。"
          action={
            <Button asChild size="sm">
              <Link to="/subscriptions">查看订阅</Link>
            </Button>
          }
        />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span>共 {data.totalCount} 条任务记录</span>
            {data.totalPages > 1 ? (
              <span>
                第 {data.page} / {data.totalPages} 页
              </span>
            ) : null}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>任务</TableHead>
                <TableHead>结果</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>触发方式</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>触发时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((item) => (
                <TaskRow key={`${item.kind}-${item.id}`} item={item} />
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            hrefForPage={(target) => buildHref(target, kind, status)}
            ariaLabel="任务分页"
          />
        </>
      )}
    </section>
  );
}

function TaskRow({ item }: { item: TaskItem }) {
  return (
    <TableRow>
      <TableCell>
        <Link
          to={`/tasks/${item.kind}/${item.id}`}
          className="font-medium text-ink hover:text-accent"
        >
          {taskDisplayTitle(item)}
        </Link>
      </TableCell>
      <TableCell className="max-w-[360px] text-ink-secondary">{taskResultText(item)}</TableCell>
      <TableCell>
        <Badge variant="default">{taskKindLabel(item.kind)}</Badge>
      </TableCell>
      <TableCell>{taskTriggerLabel(item.trigger)}</TableCell>
      <TableCell>
        <TaskStatusBadge status={item.status} />
      </TableCell>
      <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums text-ink-muted">
        {formatShortDateTime(item.createdAt)}
      </TableCell>
    </TableRow>
  );
}

function parseKind(value: string | null): string | null {
  return TASK_KINDS.some((item) => item.value === value) ? value : null;
}

function parseStatus(value: string | null): string | null {
  return STATUS_FILTERS.some((item) => item.value === value && value !== null) ? value : null;
}

function parsePage(value: string | null): number {
  return Math.max(1, Number.parseInt(value ?? "1", 10) || 1);
}

function buildHref(page: number, kind: string | null, status: string | null): string {
  const params = new URLSearchParams();
  if (kind) params.set("kind", kind);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/tasks?${query}` : "/tasks";
}
