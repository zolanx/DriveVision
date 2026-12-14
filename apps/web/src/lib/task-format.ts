export type TaskKind =
  | "inspection"
  | "organize"
  | "reconcile"
  | "scan"
  | "cleanup"
  | "dedupe"
  | "rename"
  | "work";
export type LogLevel = "debug" | "info" | "warning" | "error";

export const LOG_LEVELS: readonly LogLevel[] = [
  "debug",
  "info",
  "warning",
  "error"
];

export interface LogEntryView {
  id: string;
  level: LogLevel;
  scope: string;
  task_type: TaskKind | null;
  task_id: number | null;
  message: string;
  details: unknown;
  created_at: string;
}

export function taskKindLabel(kind: TaskKind): string {
  if (kind === "inspection") return "巡检";
  if (kind === "organize") return "整理";
  if (kind === "reconcile") return "核对";
  if (kind === "scan") return "扫描入库";
  if (kind === "cleanup") return "媒体清理";
  if (kind === "dedupe") return "文件去重";
  if (kind === "rename") return "重命名";
  return "作品整理";
}

export function inspectionTaskTitle(
  workTitles: readonly string[],
  id: number,
  scope: "all" | "target"
): string {
  if (scope === "all") {
    return `巡检 全部订阅 #${id}`;
  }
  const titles = [
    ...new Set(workTitles.map((title) => title.trim()).filter(Boolean))
  ];
  if (titles.length === 0) {
    return `巡检 #${id}`;
  }
  if (titles.length === 1) {
    return `巡检 《${titles[0]}》 #${id}`;
  }
  return `巡检 《${titles[0]}》等 ${titles.length} 部 #${id}`;
}

export function taskStatusLabel(status: string): string {
  if (status === "queued") return "排队中";
  if (status === "running") return "运行中";
  if (status === "succeeded") return "成功";
  if (status === "partial_failed") return "部分失败";
  if (status === "failed") return "失败";
  if (status === "cancelled") return "已停止";
  return status;
}

export function taskStatusBadgeClass(status: string): string {
  if (status === "succeeded") return "badge-success";
  if (status === "failed") return "badge-danger";
  if (status === "partial_failed") return "badge-warning";
  if (status === "cancelled") return "badge-warning";
  return "badge-muted";
}

export function logLevelLabel(level: LogLevel): string {
  if (level === "debug") return "DEBUG";
  if (level === "info") return "INFO";
  if (level === "warning") return "WARNING";
  return "ERROR";
}

export function logLevelBadgeClass(level: LogLevel): string {
  if (level === "debug") return "badge-debug";
  if (level === "info") return "badge-info";
  if (level === "warning") return "badge-warning";
  return "badge-danger";
}

export function logScopeLabel(scope: string): string {
  const labels: Record<string, string> = {
    auth: "登录",
    settings: "设置",
    subscription: "订阅",
    accounts: "网盘",
    inspection: "巡检",
    organize: "整理",
    reconcile: "核对",
    scan: "扫描入库",
    cleanup: "媒体清理",
    dedupe: "文件去重",
    rename: "重命名",
    work: "作品整理",
    library: "媒体库",
    search: "搜索",
    scheduler: "调度",
    system: "系统"
  };
  return labels[scope] ?? scope;
}
