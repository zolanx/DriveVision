import type { LogCounts, LogEntry, LogScopeCount } from "@/api";

export const EMPTY_LOG_COUNTS: LogCounts = {
  debug: 0,
  info: 0,
  warning: 0,
  error: 0
};

export function mergeLogEntries(previous: LogEntry[], incoming: LogEntry[]): LogEntry[] {
  const seen = new Set(previous.map((entry) => entry.id));
  const next = [...previous];
  for (const entry of incoming) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    next.push(entry);
  }
  return next.length > 2000 ? next.slice(next.length - 2000) : next;
}

export function incrementLogCounts(previous: LogCounts, incoming: LogEntry[]): LogCounts {
  const next = { ...previous };
  for (const entry of incoming) {
    if (entry.raw || !entry.level) continue;
    next[entry.level] += 1;
  }
  return next;
}

export function incrementLogScopes(
  previous: LogScopeCount[],
  incoming: LogEntry[]
): LogScopeCount[] {
  const counts = new Map(previous.map((item) => [item.scope, item.count]));
  for (const entry of incoming) {
    if (entry.raw || !entry.scope) continue;
    counts.set(entry.scope, (counts.get(entry.scope) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([scope, count]) => ({ scope, count }))
    .sort((left, right) => right.count - left.count || left.scope.localeCompare(right.scope));
}
