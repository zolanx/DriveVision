import Link from "next/link";
import { ListChecks } from "lucide-react";
import { query, queryOne } from "@/lib/db.server";
import { formatDateTime } from "@/lib/format";
import {
  inspectionTaskTitle,
  taskKindLabel,
  taskStatusBadgeClass,
  taskStatusLabel,
  type TaskKind
} from "@/lib/task-format";
import { EmptyState } from "@/components/empty-state";
import { Pagination } from "@/components/pagination";

export const metadata = { title: "任务" };

const PAGE_SIZE = 20;

interface TaskListRow {
  kind: TaskKind;
  id: number;
  status: string;
  created_at: Date | string;
  title: string | null;
  work_titles: string[] | null;
  trigger: "manual" | "scheduled" | null;
  scope: "all" | "target" | null;
  task_count: number;
  succeeded_count: number;
  folders_scanned: number;
  renamed_videos: number;
  renamed_subtitles: number;
  failed_count: number;
  accounts_scanned: number;
  present_files: number;
  removed_files: number;
  coverage_updated: number;
  coverage_removed: number;
  summary: string | null;
}

interface TaskCountsRow {
  total_count: number;
}

interface TaskItem {
  kind: TaskKind;
  id: number;
  title: string;
  trigger: string;
  status: string;
  result: string;
  createdAt: Date | string;
}

export default async function TasksPage({
  searchParams
}: {
  searchParams: Promise<{
    page?: string | string[];
    kind?: string | string[];
    status?: string | string[];
  }>;
}) {
  const filters = await searchParams;
  const requestedPage = parsePage(filters.page);
  const kindFilter = parseKind(filters.kind);
  const statusFilter = parseStatus(filters.status);
  let tasks: TaskItem[] = [];
  let stats = {
    totalCount: 0
  };
  let page = 1;
  let totalPages = 1;
  let loadError = "";

  try {
    const counts = await queryOne<TaskCountsRow>(
      `select count(*)::int as total_count
       from (
         select 'inspection'::text as kind, status from inspection_run
         union all
         select 'organize'::text as kind, status from organize_task
         union all
         select 'reconcile'::text as kind, status from reconcile_task
         union all
         select 'scan'::text as kind, status from media_task where parent_id is null
         union all
         select 'cleanup'::text as kind, status from media_task where parent_id is null
         union all
         select 'dedupe'::text as kind, status from media_task where parent_id is null
         union all
         select 'rename'::text as kind, status from media_task where parent_id is null
         union all
         select 'work'::text as kind, status from media_task where parent_id is null
       ) records
       where ($1::text is null or kind = $1)
         and ($2::text is null or status = $2)`,
      [kindFilter, statusFilter]
    );
    stats = {
      totalCount: counts?.total_count ?? 0
    };
    totalPages = Math.max(1, Math.ceil(stats.totalCount / PAGE_SIZE));
    page = Math.min(requestedPage, totalPages);

    const result = await query<TaskListRow>(
      `with task_rows as (
         select 'inspection'::text as kind, r.id, r.status, r.created_at,
                null::text as title,
                coalesce(task_titles.work_titles, '{}'::text[]) as work_titles,
                r.trigger,
                r.scope,
                coalesce(task_titles.task_count, 0) as task_count,
                coalesce(task_titles.succeeded_count, 0) as succeeded_count,
                0 as folders_scanned,
                0 as renamed_videos,
                0 as renamed_subtitles,
                coalesce(task_titles.failed_count, 0) as failed_count,
                0 as accounts_scanned,
                0 as present_files,
                0 as removed_files,
                0 as coverage_updated,
                0 as coverage_removed,
                null::text as summary
         from inspection_run r
         left join lateral (
           select array_agg(distinct s.title order by s.title) as work_titles,
                  count(*)::int as task_count,
                  count(*) filter (where it.status = 'succeeded')::int as succeeded_count,
                  count(*) filter (where it.status = 'failed')::int as failed_count
           from inspection_task it
           join subscription s on s.id = it.subscription_id
           where it.run_id = r.id
         ) task_titles on true
         union all
         select 'organize'::text, o.id, o.status, o.created_at,
                o.title, array[]::text[], null::text, null::text,
                0, 0, o.folders_scanned, o.renamed_videos,
                o.renamed_subtitles, o.failed_count,
                0, 0, 0, 0, 0, null::text
         from organize_task o
         union all
         select 'reconcile'::text, rt.id, rt.status, rt.created_at,
                rt.title, array[]::text[], null::text, null::text,
                0, 0, rt.folders_scanned, 0, 0, rt.failed_count,
                rt.accounts_scanned, rt.present_files, rt.removed_files,
                rt.coverage_updated, rt.coverage_removed, null::text
         from reconcile_task rt
         union all
         select mt.kind, mt.id, mt.status, mt.created_at,
                mt.title, array[]::text[], 'manual'::text, null::text,
                0, 0, 0, 0, 0, 0,
                0, 0, 0, 0, 0, mt.summary
         from media_task mt
         where mt.parent_id is null
       )
       select kind, id, status, created_at, title, work_titles, trigger, scope,
              task_count, succeeded_count, folders_scanned, renamed_videos,
              renamed_subtitles, failed_count, accounts_scanned, present_files,
              removed_files, coverage_updated, coverage_removed, summary
       from task_rows
       where ($3::text is null or kind = $3)
         and ($4::text is null or status = $4)
       order by created_at desc, kind, id desc
       limit $1 offset $2`,
      [PAGE_SIZE, (page - 1) * PAGE_SIZE, kindFilter, statusFilter]
    );
    tasks = result.rows.map(toTaskItem);
  } catch {
    loadError = "任务记录暂时无法加载，请确认数据库迁移已执行。";
  }

  return (
    <>
      {loadError ? (
        <div className="error-box page-alert">
          {loadError}
        </div>
      ) : null}

      <nav className="filter-bar" aria-label="任务筛选">
        <div className="filter-bar-group" role="group" aria-label="任务类型">
          {TASK_KIND_FILTERS.map((item) => (
            <Link
              key={item.value ?? "all"}
              href={buildTasksHref(1, item.value, statusFilter)}
              className={`filter-chip${kindFilter === item.value ? " is-active" : ""}`}
              aria-current={kindFilter === item.value ? "true" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </div>
        <div className="filter-bar-group" role="group" aria-label="任务状态">
          {TASK_STATUS_FILTERS.map((item) => (
            <Link
              key={item.value ?? "all"}
              href={buildTasksHref(1, kindFilter, item.value)}
              className={`filter-chip${statusFilter === item.value ? " is-active" : ""}`}
              aria-current={statusFilter === item.value ? "true" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </div>
      </nav>

      {tasks.length === 0 ? (
        <EmptyState
          icon={<ListChecks size={25} />}
          title="还没有任务记录"
          description="在媒体详情执行扫描入库、媒体清理、文件去重、重命名或作品整理后，任务会出现在这里。"
          action={
            <Link href="/subscriptions" className="button">
              查看订阅
            </Link>
          }
        />
      ) : (
        <>
          <div className="task-page-meta">
            <span>共 {stats.totalCount} 条任务记录</span>
            {totalPages > 1 ? (
              <span>
                第 {page} / {totalPages} 页
              </span>
            ) : null}
          </div>
          <div className="table-like table-scroll task-table">
            <div className="table-row header">
              <span>任务</span>
              <span>结果</span>
              <span>类型</span>
              <span>触发方式</span>
              <span>状态</span>
              <span>触发时间</span>
            </div>
            {tasks.map((task) => (
              <Link
                className="table-row task-row"
                href={`/tasks/${task.kind}/${task.id}`}
                key={`${task.kind}-${task.id}`}
              >
                <div className="list-row-title">{task.title}</div>
                <div className="task-result">{task.result}</div>
                <div>
                  <span className="badge badge-muted">{taskKindLabel(task.kind)}</span>
                </div>
                <div className="task-trigger">{task.trigger}</div>
                <div>
                  <span className={`badge ${taskStatusBadgeClass(task.status)}`}>
                    {taskStatusLabel(task.status)}
                  </span>
                </div>
                <div className="tertiary task-time">
                  {formatDateTime(task.createdAt)}
                </div>
              </Link>
            ))}
          </div>
          <Pagination
            page={page}
            totalPages={totalPages}
            hrefForPage={(target) => buildTasksHref(target, kindFilter, statusFilter)}
            jumpPath="/tasks"
            jumpParams={{ kind: kindFilter, status: statusFilter }}
            ariaLabel="任务分页"
          />
        </>
      )}
    </>
  );
}

function toTaskItem(task: TaskListRow): TaskItem {
  if (task.kind === "inspection") {
    return {
      kind: "inspection",
      id: task.id,
      title: inspectionTaskTitle(task.work_titles ?? [], task.id, task.scope ?? "all"),
      trigger: task.trigger === "manual" ? "手动" : "定时",
      status: task.status,
      result:
        task.status === "queued" || task.status === "running"
          ? "处理中"
          : task.status === "cancelled"
            ? "已停止"
            : task.task_count === 0
              ? "无订阅"
              : task.failed_count > 0
                ? `${task.succeeded_count}/${task.task_count} 成功 · ${task.failed_count} 失败`
                : `${task.succeeded_count}/${task.task_count} 成功`,
      createdAt: task.created_at
    };
  }
  if (task.kind === "reconcile") {
    const details = [`核对 ${task.accounts_scanned} 个账号`];
    if (task.coverage_updated > 0) {
      details.push(`更新 ${task.coverage_updated} 条覆盖`);
    }
    if (task.removed_files > 0) {
      details.push(`删除 ${task.removed_files} 条失效记录`);
    }
    if (task.coverage_removed > 0) {
      details.push(`移除 ${task.coverage_removed} 条失效覆盖`);
    }
    if (task.failed_count > 0) {
      details.push(`${task.failed_count} 个账号失败`);
    }
    return {
      kind: "reconcile",
      id: task.id,
      title: `核对 ·《${task.title ?? ""}》`,
      trigger: "手动",
      status: task.status,
      result:
        task.status === "running"
          ? "处理中"
          : task.status === "cancelled"
            ? "已停止"
            : task.status === "failed"
              ? `核对失败${task.failed_count > 0 ? ` · ${task.failed_count} 个账号失败` : ""}`
              : details.join(" · "),
      createdAt: task.created_at
    };
  }
  if (
    task.kind === "scan" ||
    task.kind === "cleanup" ||
    task.kind === "dedupe" ||
    task.kind === "rename" ||
    task.kind === "work"
  ) {
    return {
      kind: task.kind,
      id: task.id,
      title: `${taskKindLabel(task.kind)} ·《${task.title ?? ""}》`,
      trigger: "手动",
      status: task.status,
      result:
        task.status === "queued" || task.status === "running"
          ? "处理中"
          : task.status === "cancelled"
            ? "已停止"
            : task.summary || "无变更",
      createdAt: task.created_at
    };
  }
  const renamed = task.renamed_videos + task.renamed_subtitles;
  return {
    kind: "organize",
    id: task.id,
    title: `整理 ·《${task.title ?? ""}》`,
    trigger: "手动",
    status: task.status,
    result:
      task.status === "running"
        ? "处理中"
        : task.status === "cancelled"
          ? "已停止"
          : renamed === 0 && task.failed_count === 0
            ? "无变更"
            : task.failed_count > 0
              ? `改名 ${renamed} 项 · ${task.failed_count} 失败`
              : `改名 ${renamed} 项`,
    createdAt: task.created_at
  };
}

const TASK_KIND_FILTERS: Array<{ value: TaskKind | null; label: string }> = [
  { value: null, label: "全部类型" },
  { value: "inspection", label: "巡检" },
  { value: "organize", label: "整理" },
  { value: "reconcile", label: "核对" },
  { value: "scan", label: "扫描入库" },
  { value: "cleanup", label: "媒体清理" },
  { value: "dedupe", label: "文件去重" },
  { value: "rename", label: "重命名" },
  { value: "work", label: "作品整理" }
];

const TASK_STATUS_FILTERS: Array<{ value: string | null; label: string }> = [
  { value: null, label: "全部状态" },
  { value: "running", label: "运行中" },
  { value: "succeeded", label: "成功" },
  { value: "partial_failed", label: "部分失败" },
  { value: "failed", label: "失败" },
  { value: "cancelled", label: "已停止" }
];

function parseKind(value: string | string[] | undefined): TaskKind | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === "inspection" ||
    raw === "organize" ||
    raw === "reconcile" ||
    raw === "scan" ||
    raw === "cleanup" ||
    raw === "dedupe" ||
    raw === "rename" ||
    raw === "work"
    ? raw
    : null;
}

function parseStatus(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return TASK_STATUS_FILTERS.some((item) => item.value === raw && raw !== null)
    ? (raw as string)
    : null;
}

function buildTasksHref(
  page: number,
  kind: TaskKind | null,
  status: string | null
): string {
  const params = new URLSearchParams();
  if (kind) params.set("kind", kind);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/tasks?${query}` : "/tasks";
}

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  return Math.max(1, Number.parseInt(raw ?? "1", 10) || 1);
}
