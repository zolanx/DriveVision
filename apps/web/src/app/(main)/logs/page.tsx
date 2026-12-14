import Link from "next/link";
import { ScrollText } from "lucide-react";
import { LogFilterForm } from "@/components/log-filter-form";
import { LogList } from "@/components/log-list";
import { formatBytes } from "@/lib/format";
import { readLogs, type ReadLogsResult } from "@/lib/logger.server";
import { LOG_LEVELS, type LogLevel } from "@/lib/task-format";

export const metadata = { title: "日志" };
export const dynamic = "force-dynamic";

interface LogsPageProps {
  searchParams: Promise<{
    level?: string | string[];
    scope?: string | string[];
    q?: string | string[];
  }>;
}

export default async function LogsPage({ searchParams }: LogsPageProps) {
  const params = await searchParams;
  const selectedLevel = parseLevel(params.level);
  const selectedScope = parseText(params.scope) || null;
  const keyword = parseText(params.q) || null;
  let logs: ReadLogsResult = {
    entries: [],
    counts: {
      debug: 0,
      info: 0,
      warning: 0,
      error: 0
    },
    scopes: [],
    scannedBytes: 0,
    truncated: false
  };
  let loadError = "";

  try {
    logs = await readLogs({
      level: selectedLevel,
      scope: selectedScope,
      keyword,
      limit: 2000
    });
  } catch {
    loadError = "日志暂时无法读取，请确认日志目录存在且进程有读取权限。";
  }

  const totalLogs = LOG_LEVELS.reduce(
    (sum, level) => sum + logs.counts[level],
    0
  );
  const filtered = Boolean(selectedLevel || selectedScope || keyword);
  const refreshHref = buildHref(selectedLevel, selectedScope, keyword);

  return (
    <>
      {loadError ? (
        <div className="error-box page-alert">{loadError}</div>
      ) : null}
      <section className="card panel page-section">
        <div className="row-heading">
          <div>
            <h2>系统日志</h2>
            <p className="page-inline-note">
              共 {totalLogs} 条 · 当前显示 {logs.entries.length} 条 · 扫描{" "}
              {formatBytes(logs.scannedBytes)}
              {logs.truncated ? " · 仅显示最近 2 MB" : ""}
            </p>
          </div>
          <div className="row-heading-actions">
            <Link href={refreshHref} className="button-ghost">
              刷新
            </Link>
          </div>
        </div>
        <LogFilterForm
          selectedLevel={selectedLevel}
          selectedScope={selectedScope}
          scopes={logs.scopes}
          initialSearchText={keyword ?? ""}
        />
        {loadError ? null : logs.entries.length === 0 ? (
          <div className="empty-log">
            <ScrollText size={18} />
            {filtered
              ? "当前筛选条件下没有日志。"
              : "还没有日志。任务运行后会自动写入。"}
          </div>
        ) : (
          <LogList logs={logs.entries} />
        )}
      </section>
    </>
  );
}

function parseLevel(value: string | string[] | undefined): LogLevel | null {
  const raw = parseText(value);
  return LOG_LEVELS.includes(raw as LogLevel) ? (raw as LogLevel) : null;
}

function parseText(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.trim() ?? "";
}

function buildHref(
  level: LogLevel | null,
  scope: string | null,
  keyword: string | null
): string {
  const params = new URLSearchParams();
  if (level) {
    params.set("level", level);
  }
  if (scope) {
    params.set("scope", scope);
  }
  if (keyword) {
    params.set("q", keyword);
  }
  const query = params.toString();
  return query ? `/logs?${query}` : "/logs";
}
