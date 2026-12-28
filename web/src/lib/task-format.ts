import type { LogLevel, TaskItem } from "@/api";

export const TASK_KINDS = [
  { value: "inspection", label: "巡检" },
  { value: "organize", label: "整理" },
  { value: "reconcile", label: "核对" },
  { value: "scan", label: "扫描入库" },
  { value: "cleanup", label: "媒体清理" },
  { value: "dedupe", label: "文件去重" },
  { value: "rename", label: "重命名" },
  { value: "work", label: "作品整理" },
  { value: "import", label: "现有文件导入" },
  { value: "offline", label: "离线下载" }
] as const;

export function taskKindLabel(kind: string): string {
  return TASK_KINDS.find((item) => item.value === kind)?.label ?? kind;
}

export function taskStatusLabel(status: string): string {
  if (status === "queued") return "排队中";
  if (status === "running") return "运行中";
  if (status === "succeeded" || status === "completed") return "成功";
  if (status === "pending") return "待处理";
  if (status === "unconfirmed") return "待确认";
  if (status === "skipped") return "已跳过";
  if (status === "timeout") return "超时";
  if (status === "partial_failed" || status === "partial") return "部分失败";
  if (status === "failed") return "失败";
  if (status === "cancelled") return "已停止";
  if (status === "interrupted") return "已中断";
  return status;
}

export function taskStatusVariant(
  status: string
): "success" | "danger" | "warning" | "info" | "default" {
  if (status === "succeeded" || status === "completed") return "success";
  if (status === "failed") return "danger";
  if (
    status === "partial_failed" ||
    status === "partial" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "pending" ||
    status === "unconfirmed" ||
    status === "timeout"
  ) {
    return "warning";
  }
  if (status === "running" || status === "queued") return "info";
  return "default";
}

export function taskTriggerLabel(trigger: string | null | undefined): string {
  if (trigger === "manual") return "手动";
  if (trigger === "scheduled") return "定时";
  return trigger || "—";
}

export function taskDisplayTitle(task: TaskItem): string {
  if (task.kind === "inspection") {
    return inspectionTaskTitle(task.workTitles ?? [], task.id, task.scope);
  }
  if (task.kind === "organize") return `整理 ·《${task.title}》`;
  if (task.kind === "reconcile") return `核对 ·《${task.title}》`;
  if (task.kind === "import") return `现有文件导入 · ${task.title}`;
  if (task.kind === "offline") return `离线下载 · ${task.title}`;
  return `${taskKindLabel(task.kind)} ·《${task.title}》`;
}

export function inspectionTaskTitle(
  workTitles: readonly string[],
  id: number,
  scope: string | null | undefined
): string {
  if (!scope || scope === "all" || scope === "global") {
    return `巡检 全部订阅 #${id}`;
  }
  const titles = [...new Set(workTitles.map((title) => title.trim()).filter(Boolean))];
  if (titles.length === 0) return `巡检 #${id}`;
  if (titles.length === 1) return `巡检 《${titles[0]}》 #${id}`;
  return `巡检 《${titles[0]}》等 ${titles.length} 部 #${id}`;
}

export function taskResultText(task: TaskItem): string {
  if (task.kind === "inspection") {
    if (task.status === "queued" || task.status === "running") return "处理中";
    if (task.status === "cancelled") return "已停止";
    if (task.taskCount === 0) return "无订阅";
    if (task.failedCount > 0) {
      return `${task.succeededCount}/${task.taskCount} 成功 · ${task.failedCount} 失败`;
    }
    return `${task.succeededCount}/${task.taskCount} 成功`;
  }
  if (task.kind === "reconcile") {
    if (task.status === "running") return "处理中";
    if (task.status === "cancelled") return "已停止";
    if (task.status === "failed") {
      return `核对失败${task.failedCount > 0 ? ` · ${task.failedCount} 个账号失败` : ""}`;
    }
    const details = [`核对 ${task.accountsScanned} 个账号`];
    if (task.coverageUpdated > 0) details.push(`更新 ${task.coverageUpdated} 条覆盖`);
    if (task.removedFiles > 0) details.push(`删除 ${task.removedFiles} 条失效记录`);
    if (task.coverageRemoved > 0) details.push(`移除 ${task.coverageRemoved} 条失效覆盖`);
    if (task.failedCount > 0) details.push(`${task.failedCount} 个账号失败`);
    return details.join(" · ");
  }
  if (task.kind === "import") {
    if (task.status === "queued" || task.status === "running") return "处理中";
    if (task.status === "cancelled") return "已停止";
    if (task.status === "interrupted") return task.errorMessage || "已中断";
    if (task.status === "failed") return task.summary || task.errorMessage || "导入失败";
    if (task.summary) return task.summary;
    const details = [`视频 ${task.importVideos ?? 0} 个`];
    if ((task.importDone ?? 0) > 0) details.push(`完成 ${task.importDone}`);
    if ((task.importPending ?? 0) > 0) {
      details.push(`待处理 ${task.importPending}`);
    } else if ((task.importUnmatched ?? 0) > 0) {
      details.push(`待处理 ${task.importUnmatched}`);
    }
    if (task.failedCount > 0) details.push(`失败 ${task.failedCount}`);
    return details.join(" · ");
  }
  if (task.kind === "offline") {
    if (task.status === "queued" || task.status === "running") return task.summary || "处理中";
    if (task.status === "cancelled") return task.summary || "已停止";
    return task.summary || task.errorMessage || "—";
  }
  if (
    task.kind === "scan" ||
    task.kind === "cleanup" ||
    task.kind === "dedupe" ||
    task.kind === "rename" ||
    task.kind === "work"
  ) {
    if (task.status === "queued" || task.status === "running") return "处理中";
    if (task.status === "cancelled") return "已停止";
    return task.summary || "无变更";
  }
  if (task.status === "running") return "处理中";
  if (task.status === "cancelled") return "已停止";
  const renamed = task.renamedVideos + task.renamedSubtitles;
  if (renamed === 0 && task.failedCount === 0) return "无变更";
  if (task.failedCount > 0) return `改名 ${renamed} 项 · ${task.failedCount} 失败`;
  return `改名 ${renamed} 项`;
}

export function logLevelLabel(level: LogLevel | ""): string {
  if (level === "debug") return "DEBUG";
  if (level === "info") return "INFO";
  if (level === "warning") return "WARNING";
  if (level === "error") return "ERROR";
  return "RAW";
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
    import: "现有文件导入",
    offline: "离线下载",
    library: "媒体库",
    search: "搜索",
    scheduler: "调度",
    system: "系统"
  };
  return labels[scope] ?? scope;
}

export function formatDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined
): string {
  if (!startedAt) return "—";
  const start = new Date(startedAt).getTime();
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "—";
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function formatLogBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function formatShortDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}
