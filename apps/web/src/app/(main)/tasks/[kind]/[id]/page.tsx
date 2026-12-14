import Link from "next/link";
import { AlertTriangle, ArrowLeft, ListChecks } from "lucide-react";
import { query, queryOne } from "@/lib/db.server";
import { formatDateTime } from "@/lib/format";
import {
  LOG_LEVELS,
  logLevelLabel,
  taskKindLabel,
  taskStatusBadgeClass,
  taskStatusLabel,
  type LogEntryView,
  type LogLevel,
  type TaskKind
} from "@/lib/task-format";
import { readLogs } from "@/lib/logger.server";
import { EmptyState } from "@/components/empty-state";
import { LogList } from "@/components/log-list";
import { TaskLogAutoRefresh } from "@/components/task-log-auto-refresh";
import { TaskStopButton } from "@/components/task-stop-button";

interface InspectionDetail {
  id: number;
  trigger: "manual" | "scheduled";
  status: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  error_code: string | null;
  work_titles: string[];
  scope: "all" | "target";
  task_count: number;
  succeeded_count: number;
  failed_count: number;
  retry_count: number;
}

interface OrganizeDetail {
  id: number;
  title: string;
  status: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  accounts_scanned: number;
  folders_scanned: number;
  missing_folders: number;
  renamed_videos: number;
  renamed_subtitles: number;
  failed_count: number;
  error_code: string | null;
  error_message: string | null;
}

interface ReconcileDetail {
  id: number;
  title: string;
  status: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  accounts_scanned: number;
  folders_scanned: number;
  missing_folders: number;
  present_files: number;
  removed_files: number;
  coverage_updated: number;
  coverage_removed: number;
  failed_count: number;
  error_code: string | null;
  error_message: string | null;
}

type TaskDetail =
  | { kind: "inspection"; data: InspectionDetail }
  | { kind: "organize"; data: OrganizeDetail }
  | { kind: "reconcile"; data: ReconcileDetail }
  | { kind: MediaTaskKind; data: MediaTaskDetail };

type MediaTaskKind = "scan" | "cleanup" | "dedupe" | "rename" | "work";

interface MediaTaskDetail {
  id: number;
  parent_id: number | null;
  kind: MediaTaskKind;
  title: string;
  status: string;
  selected_steps: string[];
  stats: unknown;
  summary: string;
  error_code: string | null;
  error_message: string | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  children: MediaTaskChild[];
}

interface MediaTaskChild {
  id: number;
  kind: MediaTaskKind;
  status: string;
  summary: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
}

export default async function TaskDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ level?: string | string[] }>;
}) {
  const { kind: rawKind, id: rawId } = await params;
  const rawLevel = (await searchParams).level;
  if (
    (rawKind !== "inspection" &&
      rawKind !== "organize" &&
      rawKind !== "reconcile" &&
      rawKind !== "scan" &&
      rawKind !== "cleanup" &&
      rawKind !== "dedupe" &&
      rawKind !== "rename" &&
      rawKind !== "work") ||
    !Number.isInteger(Number(rawId)) ||
    Number(rawId) <= 0
  ) {
    return (
      <EmptyState title="任务不存在" description="页面地址无效。" />
    );
  }
  const kind = rawKind as TaskKind;
  const taskId = Number(rawId);
  const selectedLevel = parseLevel(rawLevel);
  let task: TaskDetail | null = null;
  let logs: LogEntryView[] = [];
  let levelCounts: Record<LogLevel, number> = {
    debug: 0,
    info: 0,
    warning: 0,
    error: 0
  };
  let scannedBytes = 0;
  let scanTruncated = false;
  let loadError = "";

  try {
    if (kind === "inspection") {
      const data = await queryOne<InspectionDetail>(
        `select r.id, r.trigger, r.status, r.started_at, r.finished_at, r.created_at,
                r.error_code, r.scope,
                coalesce((
                  select array_agg(distinct s.title order by s.title)
                  from inspection_task work_task
                  join subscription s on s.id = work_task.subscription_id
                  where work_task.run_id = r.id
                ), '{}'::text[]) as work_titles,
                count(t.id)::int as task_count,
                count(t.id) filter (where t.status = 'succeeded')::int as succeeded_count,
                count(t.id) filter (where t.status = 'failed')::int as failed_count,
                count(t.id) filter (where t.status = 'retry_wait')::int as retry_count
         from inspection_run r
         left join inspection_task t on t.run_id = r.id
         where r.id = $1
         group by r.id`,
        [taskId]
      );
      task = data ? { kind: "inspection", data } : null;
    } else if (kind === "organize") {
      const data = await queryOne<OrganizeDetail>(
        `select id, title, status, started_at, finished_at, created_at,
                accounts_scanned, folders_scanned, missing_folders,
                renamed_videos, renamed_subtitles, failed_count,
                error_code, error_message
         from organize_task where id = $1`,
        [taskId]
      );
      task = data ? { kind: "organize", data } : null;
    } else if (kind === "reconcile") {
      const data = await queryOne<ReconcileDetail>(
        `select id, title, status, started_at, finished_at, created_at,
                accounts_scanned, folders_scanned, missing_folders, present_files,
                removed_files,
                coverage_updated, coverage_removed, failed_count,
                error_code, error_message
         from reconcile_task where id = $1`,
        [taskId]
      );
      task = data ? { kind: "reconcile", data } : null;
    } else {
      const data = await queryOne<Omit<MediaTaskDetail, "children">>(
        `select id, parent_id, kind, title, status, selected_steps, stats,
                summary, error_code, error_message, started_at, finished_at,
                created_at
         from media_task where id = $1`,
        [taskId]
      );
      if (data) {
        const children =
          data.parent_id === null && data.kind === "work"
            ? (
                await query<MediaTaskChild>(
                  `select id, kind, status, summary, started_at, finished_at
                   from media_task
                   where parent_id = $1
                   order by id`,
                  [data.id]
                )
              ).rows
            : [];
        task = { kind: data.kind, data: { ...data, children } };
      }
    }
  } catch {
    loadError = "任务详情暂时无法加载，请确认数据库迁移已执行。";
  }

  if (task) {
    try {
      const result = await readLogs({
        task: { type: kind, id: taskId },
        level: selectedLevel,
        limit: 2000
      });
      logs = result.entries;
      levelCounts = result.counts;
      scannedBytes = result.scannedBytes;
      scanTruncated = result.truncated;
    } catch {
      loadError = "任务日志暂时无法加载，请稍后重试。";
    }
  }

  if (!task) {
    return (
      <>
        <Link href="/tasks" className="button-ghost">
          <ArrowLeft size={15} />
          返回任务
        </Link>
        <EmptyState
          icon={<ListChecks size={25} />}
          title={loadError ? "任务详情加载失败" : "任务不存在"}
          description={loadError || "该任务可能已被删除。"}
        />
      </>
    );
  }

  const totalLogs = LOG_LEVELS.reduce((sum, level) => sum + levelCounts[level], 0);
  const active =
    task.data.status === "queued" || task.data.status === "running";

  return (
    <>
      <div className="row between page-back">
        <Link href="/tasks" className="button-ghost">
          <ArrowLeft size={15} />
          返回任务
        </Link>
        {active ? <TaskStopButton kind={task.kind} id={taskId} /> : null}
      </div>
      <TaskLogAutoRefresh active={active} />
      {loadError ? (
        <div className="error-box page-alert">
          {loadError}
        </div>
      ) : null}

      {task.kind === "inspection" ? (
        <div className="card panel page-section">
          <h2>巡检概况</h2>
          <div className="task-summary-grid">
            <span>
              状态：
              <span className={`badge ${taskStatusBadgeClass(task.data.status)}`}>
                {taskStatusLabel(task.data.status)}
              </span>
            </span>
            <span>
              开始时间：
              {formatDateTime(task.data.started_at ?? task.data.created_at)}
            </span>
            <span>
              耗时：
              {formatDuration(task.data.started_at, task.data.finished_at)}
            </span>
          </div>
        </div>
      ) : task.kind === "organize" ? (
        <div className="card panel page-section">
          <h2>整理概况</h2>
          <div className="task-summary-grid">
            <span>扫描账号 {task.data.accounts_scanned} 个</span>
            <span>扫描目录 {task.data.folders_scanned} 个</span>
            <span>缺失目录 {task.data.missing_folders} 个</span>
            <span>改名视频 {task.data.renamed_videos} 个</span>
            <span>改名字幕 {task.data.renamed_subtitles} 个</span>
            <span>失败 {task.data.failed_count} 个</span>
          </div>
          {task.data.error_code && task.data.status !== "cancelled" ? (
            <div className="error-box panel-alert">
              {task.data.error_code}
              {task.data.error_message ? ` · ${task.data.error_message}` : ""}
            </div>
          ) : null}
        </div>
      ) : task.kind === "reconcile" ? (
        <div className="card panel page-section">
          <h2>核对概况</h2>
          <div className="task-summary-grid">
            <span>
              状态：
              <span className={`badge ${taskStatusBadgeClass(task.data.status)}`}>
                {taskStatusLabel(task.data.status)}
              </span>
            </span>
            <span>
              开始时间：
              {formatDateTime(task.data.started_at ?? task.data.created_at)}
            </span>
            <span>
              耗时：
              {formatDuration(task.data.started_at, task.data.finished_at)}
            </span>
            <span>扫描账号 {task.data.accounts_scanned} 个</span>
            <span>扫描目录 {task.data.folders_scanned} 个</span>
            <span>缺失目录 {task.data.missing_folders} 个</span>
            <span>发现视频 {task.data.present_files} 个</span>
            <span>删除失效记录 {task.data.removed_files} 条</span>
            <span>更新覆盖 {task.data.coverage_updated} 条</span>
            <span>移除失效覆盖 {task.data.coverage_removed} 条</span>
            <span>失败账号 {task.data.failed_count} 个</span>
          </div>
          {task.data.error_code && task.data.status !== "cancelled" ? (
            <div className="error-box panel-alert">
              {task.data.error_code}
              {task.data.error_message ? ` · ${task.data.error_message}` : ""}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="card panel page-section">
          <h2>
            {task.data.kind === "work"
              ? "作品整理概况"
              : `${taskKindLabel(task.data.kind)}概况`}
          </h2>
          <div className="task-summary-grid">
            <span>作品：《{task.data.title}》</span>
            <span>
              状态：
              <span className={`badge ${taskStatusBadgeClass(task.data.status)}`}>
                {taskStatusLabel(task.data.status)}
              </span>
            </span>
            <span>
              开始时间：
              {formatDateTime(task.data.started_at ?? task.data.created_at)}
            </span>
            <span>
              耗时：
              {formatDuration(task.data.started_at, task.data.finished_at)}
            </span>
            {task.data.kind === "work" ? (
              <span>
                步骤：
                {task.data.selected_steps
                  .map((step) => taskKindLabel(step as TaskKind))
                  .join(" → ")}
              </span>
            ) : null}
          </div>
          {task.data.summary ? (
            <p className="page-inline-note">{task.data.summary}</p>
          ) : null}
          <MediaStatsSummary kind={task.data.kind} stats={task.data.stats} />
          {task.data.children.length > 0 ? (
            <div className="media-task-children">
              <h3>执行步骤</h3>
              <div className="table-like media-task-child-table">
                <div className="table-row header">
                  <span>步骤</span>
                  <span>状态</span>
                  <span>摘要</span>
                  <span>任务</span>
                </div>
                {task.data.children.map((child) => (
                  <div className="table-row" key={child.id}>
                    <div>{taskKindLabel(child.kind as TaskKind)}</div>
                    <div>
                      <span
                        className={`badge ${taskStatusBadgeClass(child.status)}`}
                      >
                        {taskStatusLabel(child.status)}
                      </span>
                    </div>
                    <div className="task-result">{child.summary || "—"}</div>
                    <div>
                      <Link
                        className="button-ghost"
                        href={`/tasks/${child.kind}/${child.id}`}
                      >
                        查看
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {task.data.error_code && task.data.status !== "cancelled" ? (
            <div className="error-box panel-alert">
              {task.data.error_code}
              {task.data.error_message ? ` · ${task.data.error_message}` : ""}
            </div>
          ) : null}
        </div>
      )}

      <section className="card panel">
        <div className="row-heading">
          <h2>执行日志</h2>
          <span className="page-inline-note">
            共 {totalLogs} 条 · 扫描 {formatKilobytes(scannedBytes)}
            {scanTruncated ? " · 仅显示最近 2 MB" : ""}
          </span>
        </div>
        <div className="log-level-links">
          <LevelLink
            kind={kind}
            id={taskId}
            active={selectedLevel === null}
            label="全部"
            count={totalLogs}
          />
          {LOG_LEVELS.map((level) => (
            <LevelLink
              key={level}
              kind={kind}
              id={taskId}
              active={selectedLevel === level}
              label={logLevelLabel(level)}
              count={levelCounts[level]}
              level={level}
            />
          ))}
        </div>
        {logs.length === 0 && !loadError ? (
          <div className="empty-log">
            <AlertTriangle size={18} />
            该任务还没有写入日志。
          </div>
        ) : (
          <LogList logs={logs} />
        )}
      </section>
    </>
  );
}

function LevelLink({
  kind,
  id,
  active,
  label,
  count,
  level
}: {
  kind: TaskKind;
  id: number;
  active: boolean;
  label: string;
  count: number;
  level?: LogLevel;
}) {
  return (
    <Link
      className={`log-level-link${active ? " active" : ""}`}
      href={`/tasks/${kind}/${id}${level ? `?level=${level}` : ""}`}
    >
      {label}
      <span>{count}</span>
    </Link>
  );
}

function parseLevel(value: string | string[] | undefined): LogLevel | null {
  const level = Array.isArray(value) ? value[0] : value;
  return LOG_LEVELS.includes(level as LogLevel) ? (level as LogLevel) : null;
}

type MediaStatField = {
  key: string;
  label: string;
  bytes?: boolean;
  unit?: string;
};

const MEDIA_STAT_FIELDS: Record<MediaTaskKind, MediaStatField[]> = {
  scan: [
    { key: "accountsScanned", label: "扫描账号" },
    { key: "foldersScanned", label: "扫描目录" },
    { key: "missingFolders", label: "缺失目录" },
    { key: "filesFound", label: "发现视频" },
    { key: "filesAdded", label: "新增记录" },
    { key: "coverageUpdated", label: "更新覆盖", unit: "条" },
    { key: "failed", label: "失败" }
  ],
  cleanup: [
    { key: "accountsScanned", label: "扫描账号" },
    { key: "foldersScanned", label: "扫描目录" },
    { key: "missingFolders", label: "缺失目录" },
    { key: "removedFiles", label: "删除失效记录", unit: "条" },
    { key: "coverageRemoved", label: "移除失效覆盖", unit: "条" },
    { key: "failed", label: "失败" }
  ],
  dedupe: [
    { key: "groupsScanned", label: "检查分组" },
    { key: "duplicateGroups", label: "重复分组" },
    { key: "deletedVideos", label: "删除视频" },
    { key: "deletedSubtitles", label: "删除字幕" },
    { key: "freedBytes", label: "释放空间", bytes: true },
    { key: "registeredFiles", label: "补登记文件" },
    { key: "coverageUpdated", label: "更新覆盖", unit: "条" },
    { key: "failed", label: "失败" }
  ],
  rename: [
    { key: "accountsScanned", label: "扫描账号" },
    { key: "foldersScanned", label: "扫描目录" },
    { key: "missingFolders", label: "缺失目录" },
    { key: "renamedVideos", label: "改名视频" },
    { key: "renamedSubtitles", label: "改名字幕" },
    { key: "failed", label: "失败" }
  ],
  work: [
    { key: "selectedSteps", label: "选中步骤" },
    { key: "succeededSteps", label: "成功步骤" },
    { key: "failedSteps", label: "失败步骤" },
    { key: "cancelledSteps", label: "取消步骤" }
  ]
};

function MediaStatsSummary({
  kind,
  stats
}: {
  kind: MediaTaskKind;
  stats: unknown;
}) {
  if (!isRecord(stats)) {
    return null;
  }
  const fields = MEDIA_STAT_FIELDS[kind];
  return (
    <div className="task-summary-grid media-task-stats">
      {fields.map((field) => {
        const value = stats[field.key];
        return (
          <span key={field.key}>
            {field.label}{" "}
            {field.bytes
              ? formatBytes(typeof value === "number" ? value : 0)
              : typeof value === "number"
                ? value
                : 0}
            {field.bytes
              ? ""
              : ` ${field.unit ?? (kind === "work" ? "步" : "个")}`}
          </span>
        );
      })}
    </div>
  );
}

function formatDuration(
  startedAt: Date | string | null,
  finishedAt: Date | string | null
): string {
  if (!startedAt) {
    return "—";
  }
  const start = new Date(startedAt).getTime();
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return "—";
  }
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 60) {
    return `${seconds} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分 ${seconds % 60} 秒`;
  }
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function formatKilobytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${
    units[index]
  }`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
