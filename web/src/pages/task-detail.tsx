import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, ListChecks, RefreshCw } from "lucide-react";
import {
  LOG_LEVELS,
  getLogs,
  subscribeLogs,
  taskDetail,
  type LogEntry,
  type LogLevel,
  type TaskDetail
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { LibraryImportDetail } from "@/components/library-import-detail";
import { OfflineTaskDetail } from "@/components/offline-task-detail";
import { LogList } from "@/components/log-list";
import { TaskStatusBadge } from "@/components/task-status-badge";
import { TaskStopButton } from "@/components/task-stop-button";
import { cn } from "@/lib/utils";
import {
  TASK_KINDS,
  formatDuration,
  formatLogBytes,
  formatShortDateTime,
  logLevelLabel,
  taskKindLabel
} from "@/lib/task-format";
import {
  EMPTY_LOG_COUNTS,
  incrementLogCounts,
  mergeLogEntries
} from "@/lib/log-stream";

export default function TaskDetailPage() {
  const { kind = "", id = "" } = useParams();
  const taskId = Number(id);
  const validKind = TASK_KINDS.some((item) => item.value === kind);
  const validId = Number.isInteger(taskId) && taskId > 0;
  const [searchParams] = useSearchParams();
  const selectedLevel = parseLevel(searchParams.get("level"));

  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [counts, setCounts] = useState(EMPTY_LOG_COUNTS);
  const [scannedBytes, setScannedBytes] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState("");
  const [streamStatus, setStreamStatus] = useState<"connected" | "reconnecting">("connected");
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!validKind || !validId) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    taskDetail(kind, taskId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "任务详情加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, taskId, validKind, validId, reloadToken]);

  const active = detail?.status === "queued" || detail?.status === "running";

  useEffect(() => {
    if (!active || !validKind || !validId) return;
    const timer = window.setInterval(() => {
      taskDetail(kind, taskId)
        .then((result) => setDetail(result))
        .catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [active, kind, taskId, validKind, validId]);

  useEffect(() => {
    if (!validKind || !validId) return;
    let cancelled = false;
    let stopStream: (() => void) | null = null;
    const query = { taskType: kind, taskId, level: selectedLevel ?? undefined, limit: 2000 };
    setLogsLoading(true);
    setLogsError("");
    getLogs(query)
      .then((snapshot) => {
        if (cancelled) return;
        setEntries([...snapshot.entries].reverse());
        setCounts(snapshot.counts);
        setScannedBytes(snapshot.scannedBytes);
        setTruncated(snapshot.truncated);
        stopStream = subscribeLogs(query, snapshot.cursor, {
          onStatus: (status) => {
            if (!cancelled) setStreamStatus(status);
          },
          onEntries: (incoming) => {
            if (cancelled) return;
            setEntries((previous) => mergeLogEntries(previous, incoming));
            if (selectedLevel) return;
            setCounts((previous) => incrementLogCounts(previous, incoming));
          }
        });
      })
      .catch((caught) => {
        if (!cancelled) setLogsError(caught instanceof Error ? caught.message : "任务日志加载失败");
      })
      .finally(() => {
        if (!cancelled) setLogsLoading(false);
      });
    return () => {
      cancelled = true;
      stopStream?.();
    };
  }, [kind, taskId, selectedLevel, validKind, validId, reloadToken]);

  if (!validKind || !validId) {
    return (
      <section>
        <BackLink />
        <EmptyState title="任务不存在" description="页面地址无效。" />
      </section>
    );
  }
  if (loading && !detail) return <Loading />;
  if (!detail) {
    return (
      <section>
        <BackLink />
        <EmptyState
          icon={<ListChecks className="size-5" />}
          title={error ? "任务详情加载失败" : "任务不存在"}
          description={error || "该任务可能已被删除。"}
        />
      </section>
    );
  }
  if (detail.kind === "offline") {
    return <OfflineTaskDetail batchId={taskId} />;
  }

  const totalLogs = LOG_LEVELS.reduce((sum, level) => sum + counts[level], 0);
  const errorMessages = detail.errors ?? [];

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <BackLink />
        {active ? (
          <TaskStopButton
            kind={kind}
            id={taskId}
            onStopped={() => setReloadToken((value) => value + 1)}
          />
        ) : null}
      </div>
      <ErrorBox message={error} />

      {detail.kind === "inspection" ? (
        <Card className="mb-4 p-4 sm:p-5">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">巡检概况</h2>
          <SummaryGrid>
            <span>
              状态：<TaskStatusBadge status={detail.status} />
            </span>
            <span>开始时间：{formatShortDateTime(detail.startedAt ?? detail.createdAt)}</span>
            <span>耗时：{formatDuration(detail.startedAt, detail.finishedAt)}</span>
          </SummaryGrid>
          <TaskErrors errors={errorMessages} status={detail.status} />
        </Card>
      ) : detail.kind === "organize" ? (
        <Card className="mb-4 p-4 sm:p-5">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">整理概况</h2>
          <SummaryGrid>
            <span>扫描账号 {detail.accountsScanned} 个</span>
            <span>扫描目录 {detail.foldersScanned} 个</span>
            <span>缺失目录 {detail.missingFolders} 个</span>
            <span>改名视频 {detail.renamedVideos} 个</span>
            <span>改名字幕 {detail.renamedSubtitles} 个</span>
            <span>失败 {detail.failedCount} 个</span>
          </SummaryGrid>
          <TaskErrors errors={errorMessages} status={detail.status} />
        </Card>
      ) : detail.kind === "reconcile" ? (
        <Card className="mb-4 p-4 sm:p-5">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">核对概况</h2>
          <SummaryGrid>
            <span>
              状态：<TaskStatusBadge status={detail.status} />
            </span>
            <span>开始时间：{formatShortDateTime(detail.startedAt ?? detail.createdAt)}</span>
            <span>耗时：{formatDuration(detail.startedAt, detail.finishedAt)}</span>
            <span>扫描账号 {detail.accountsScanned} 个</span>
            <span>扫描目录 {detail.foldersScanned} 个</span>
            <span>缺失目录 {detail.missingFolders} 个</span>
            <span>发现视频 {detail.presentFiles} 个</span>
            <span>删除失效记录 {detail.removedFiles} 条</span>
            <span>更新覆盖 {detail.coverageUpdated} 条</span>
            <span>移除失效覆盖 {detail.coverageRemoved} 条</span>
            <span>失败账号 {detail.failedCount} 个</span>
          </SummaryGrid>
          <TaskErrors errors={errorMessages} status={detail.status} />
        </Card>
      ) : detail.kind === "import" ? (
        <LibraryImportDetail
          detail={detail}
          onReload={() => setReloadToken((value) => value + 1)}
        />
      ) : (
        <Card className="mb-4 p-4 sm:p-5">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">
            {detail.kind === "work" ? "作品整理概况" : `${taskKindLabel(detail.kind)}概况`}
          </h2>
          <SummaryGrid>
            <span>作品：《{detail.title}》</span>
            <span>
              状态：<TaskStatusBadge status={detail.status} />
            </span>
            <span>开始时间：{formatShortDateTime(detail.startedAt ?? detail.createdAt)}</span>
            <span>耗时：{formatDuration(detail.startedAt, detail.finishedAt)}</span>
            {detail.kind === "work" && detail.steps.length > 0 ? (
              <span>
                步骤：{detail.steps.map((step) => taskKindLabel(step)).join(" → ")}
              </span>
            ) : null}
          </SummaryGrid>
          {detail.summary ? (
            <p className="mb-0 mt-3 text-[13px] text-ink-muted">{detail.summary}</p>
          ) : null}
          <MediaStatsSummary kind={detail.kind} stats={detail.stats} />
          {detail.children && detail.children.length > 0 ? (
            <div className="mt-4">
              <h3 className="mb-2 mt-0 text-[13px] font-semibold">执行步骤</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>步骤</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>摘要</TableHead>
                    <TableHead>任务</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.children.map((child) => (
                    <TableRow key={`${child.kind}-${child.id}`}>
                      <TableCell>{taskKindLabel(child.kind)}</TableCell>
                      <TableCell>
                        <TaskStatusBadge status={child.status} />
                      </TableCell>
                      <TableCell className="max-w-[420px] text-ink-secondary">
                        {child.summary || "—"}
                      </TableCell>
                      <TableCell>
                        <Button asChild variant="ghost" size="sm">
                          <Link to={`/tasks/${child.kind}/${child.id}`}>查看</Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}
          <TaskErrors errors={errorMessages} status={detail.status} />
        </Card>
      )}

      <Card className="p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="m-0 text-[15px] font-semibold">执行日志</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">
              共 {totalLogs} 条 · 扫描 {formatLogBytes(scannedBytes)}
              {truncated ? " · 仅显示最近 2 MB" : ""}
              <span className="ml-2 inline-flex items-center gap-1">
                <span
                  className={
                    streamStatus === "connected"
                      ? "size-1.5 rounded-full bg-success"
                      : "size-1.5 animate-pulse rounded-full bg-warning"
                  }
                />
                {streamStatus === "connected" ? "实时" : "重连中"}
              </span>
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setReloadToken((value) => value + 1)}
          >
            <RefreshCw className="size-4" />
            刷新
          </Button>
        </div>
        <div className="mb-3 flex flex-wrap gap-1.5">
          <LevelLink kind={kind} id={taskId} active={selectedLevel === null} label="全部" count={totalLogs} />
          {LOG_LEVELS.map((level) => (
            <LevelLink
              key={level}
              kind={kind}
              id={taskId}
              active={selectedLevel === level}
              label={logLevelLabel(level)}
              count={counts[level]}
              level={level}
            />
          ))}
        </div>
        {logsLoading ? (
          <Loading />
        ) : logsError ? (
          <ErrorBox message={logsError} />
        ) : entries.length === 0 ? (
          <div className="flex min-h-28 items-center gap-2 rounded-control border border-dashed border-line-strong bg-surface/60 px-4 text-[13px] text-ink-muted">
            <AlertTriangle className="size-4" />
            该任务还没有写入日志。
          </div>
        ) : (
          <LogList entries={entries} />
        )}
      </Card>
    </section>
  );
}

function BackLink() {
  return (
    <Button asChild variant="ghost" size="sm">
      <Link to="/tasks">
        <ArrowLeft className="size-4" />
        返回任务
      </Link>
    </Button>
  );
}

function SummaryGrid({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink-secondary">{children}</div>
  );
}

function TaskErrors({ errors, status }: { errors: string[]; status: string }) {
  if (errors.length === 0 || status === "cancelled") return null;
  return (
    <div className="mt-3 grid gap-1 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger">
      {errors.map((item, index) => (
        <span key={index}>{item}</span>
      ))}
    </div>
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
  kind: string;
  id: number;
  active: boolean;
  label: string;
  count: number;
  level?: LogLevel;
}) {
  return (
    <Link
      to={`/tasks/${kind}/${id}${level ? `?level=${level}` : ""}`}
      aria-current={active ? "true" : undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-control border px-2.5 py-1 text-[11px] transition-colors",
        active
          ? "border-accent bg-accent/10 text-accent"
          : "border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
      )}
    >
      {label}
      <span className="font-mono tabular-nums">{count}</span>
    </Link>
  );
}

type MediaStatField = {
  key: string;
  label: string;
  bytes?: boolean;
  unit?: string;
};

const MEDIA_STAT_FIELDS: Record<string, MediaStatField[]> = {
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

function MediaStatsSummary({ kind, stats }: { kind: string; stats: Record<string, unknown> }) {
  const fields = MEDIA_STAT_FIELDS[kind];
  if (!fields || !stats) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
      {fields.map((field) => {
        const raw = stats[field.key];
        const value = typeof raw === "number" ? raw : 0;
        return (
          <span key={field.key}>
            {field.label}{" "}
            {field.bytes
              ? formatLogBytes(value)
              : `${value} ${field.unit ?? (kind === "work" ? "步" : "个")}`}
          </span>
        );
      })}
    </div>
  );
}

function parseLevel(value: string | null): LogLevel | null {
  return LOG_LEVELS.includes(value as LogLevel) ? (value as LogLevel) : null;
}
