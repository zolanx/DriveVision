import { formatLogTimestamp } from "@/lib/format";
import {
  logLevelLabel,
  logScopeLabel,
  type LogEntryView
} from "@/lib/task-format";

export function LogList({ logs }: { logs: LogEntryView[] }) {
  if (logs.length === 0) {
    return <div className="empty-log">当前筛选条件下没有日志。</div>;
  }

  const orderedLogs = [...logs].sort(
    (left, right) => logTime(left) - logTime(right)
  );
  const text = orderedLogs.map(formatLogLine).join("\n");
  return (
    <pre className="log-console" aria-label="日志文本">
      {text}
    </pre>
  );
}

function formatLogLine(log: LogEntryView): string {
  const timestamp = formatLogTimestamp(log.created_at);
  const level = logLevelLabel(log.level).padEnd(7);
  const scope = `[${logScopeLabel(log.scope)}]`;
  const task =
    log.task_type && log.task_id
      ? ` [task=${log.task_type}:${log.task_id}]`
      : "";
  const details =
    log.details === null || log.details === undefined
      ? ""
      : ` ${JSON.stringify(log.details)}`;
  return `${timestamp} ${level} ${scope}${task} ${log.message}${details}`;
}

function logTime(log: LogEntryView): number {
  const time = new Date(log.created_at).getTime();
  return Number.isFinite(time) ? time : 0;
}
