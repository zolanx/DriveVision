import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { RefreshCw, ScrollText } from "lucide-react";
import {
  LOG_LEVELS,
  getLogs,
  subscribeLogs,
  type LogEntry,
  type LogLevel,
  type LogScopeCount
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { LogList } from "@/components/log-list";
import { formatLogBytes, logLevelLabel, logScopeLabel } from "@/lib/task-format";
import {
  EMPTY_LOG_COUNTS,
  incrementLogCounts,
  incrementLogScopes,
  mergeLogEntries
} from "@/lib/log-stream";
import { usePageActive } from "@/lib/page-lifecycle";

export default function LogsPage() {
  const pageActive = usePageActive();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedLevel = parseLevel(searchParams.get("level"));
  const selectedScope = searchParams.get("scope")?.trim() || null;
  const keyword = searchParams.get("q")?.trim() || null;

  const [level, setLevel] = useState<LogLevel | "">(selectedLevel ?? "");
  const [scope, setScope] = useState(selectedScope ?? "");
  const [searchText, setSearchText] = useState(keyword ?? "");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [counts, setCounts] = useState(EMPTY_LOG_COUNTS);
  const [scopes, setScopes] = useState<LogScopeCount[]>([]);
  const [scannedBytes, setScannedBytes] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [streamStatus, setStreamStatus] = useState<"connected" | "reconnecting">("connected");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const cursorRef = useRef("");
  const lastQueryRef = useRef("");
  const lastReloadRef = useRef(-1);
  const initializedRef = useRef(false);

  useEffect(() => {
    setLevel(selectedLevel ?? "");
    setScope(selectedScope ?? "");
    setSearchText(keyword ?? "");
  }, [selectedLevel, selectedScope, keyword]);

  useEffect(() => {
    if (!pageActive) return;
    let cancelled = false;
    let stopStream: (() => void) | null = null;
    const query = {
      level: selectedLevel ?? undefined,
      scope: selectedScope ?? undefined,
      q: keyword ?? undefined,
      limit: 2000
    };
    setError("");
    const queryKey = JSON.stringify([selectedLevel, selectedScope, keyword]);
    const needsSnapshot =
      !initializedRef.current ||
      lastQueryRef.current !== queryKey ||
      lastReloadRef.current !== reloadToken;
    const startStream = (cursor: string) => {
      stopStream = subscribeLogs(query, cursor, {
        onStatus: (status) => {
          if (!cancelled) setStreamStatus(status);
        },
        onCursor: (nextCursor) => {
          cursorRef.current = nextCursor;
        },
        onEntries: (incoming, nextCursor) => {
          if (cancelled) return;
          cursorRef.current = nextCursor;
          setEntries((previous) => mergeLogEntries(previous, incoming));
          if (selectedLevel || selectedScope || keyword) return;
          setCounts((previous) => incrementLogCounts(previous, incoming));
          setScopes((previous) => incrementLogScopes(previous, incoming));
        }
      });
    };
    if (!needsSnapshot) {
      startStream(cursorRef.current);
    } else {
      setLoading(true);
      getLogs(query)
        .then((snapshot) => {
          if (cancelled) return;
          initializedRef.current = true;
          lastQueryRef.current = queryKey;
          lastReloadRef.current = reloadToken;
          cursorRef.current = snapshot.cursor;
          setEntries([...snapshot.entries].reverse());
          setCounts(snapshot.counts);
          setScopes(snapshot.scopes);
          setScannedBytes(snapshot.scannedBytes);
          setTruncated(snapshot.truncated);
          startStream(snapshot.cursor);
        })
        .catch((caught) => {
          if (!cancelled) setError(caught instanceof Error ? caught.message : "日志加载失败");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
      stopStream?.();
    };
  }, [pageActive, selectedLevel, selectedScope, keyword, reloadToken]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams();
    if (level) params.set("level", level);
    if (scope) params.set("scope", scope);
    const trimmed = searchText.trim();
    if (trimmed) params.set("q", trimmed);
    setSearchParams(params);
  };

  const total = LOG_LEVELS.reduce((sum, item) => sum + counts[item], 0);
  const filtered = Boolean(selectedLevel || selectedScope || keyword);

  return (
    <section>
      <ErrorBox message={error} />
      <Card className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 text-[15px] font-semibold">系统日志</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">
              共 {total} 条 · 当前显示 {entries.length} 条 · 扫描{" "}
              {formatLogBytes(scannedBytes)}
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

        <form
          className="mb-4 flex flex-wrap items-end gap-2 rounded-panel border border-line bg-surface-inset p-3"
          onSubmit={submit}
        >
          <label className="flex min-w-[140px] flex-col gap-1 text-[11px] text-ink-muted">
            级别
            <Select
              value={level || "all"}
              onValueChange={(value) => setLevel(value === "all" ? "" : (value as LogLevel))}
            >
              <SelectTrigger aria-label="日志级别" className="h-8 min-w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部级别</SelectItem>
                {LOG_LEVELS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {logLevelLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex min-w-[160px] flex-col gap-1 text-[11px] text-ink-muted">
            来源
            <Select value={scope || "all"} onValueChange={(value) => setScope(value === "all" ? "" : value)}>
              <SelectTrigger aria-label="日志来源" className="h-8 min-w-[160px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部来源</SelectItem>
                {scopes.map((item) => (
                  <SelectItem key={item.scope} value={item.scope}>
                    {logScopeLabel(item.scope)}（{item.count}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-[11px] text-ink-muted">
            内容
            <Input
              type="search"
              className="h-8"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="搜索日志内容"
            />
          </label>
          <Button type="submit" size="sm">
            筛选
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to="/logs">重置</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to="/tasks">查看任务</Link>
          </Button>
        </form>

        {loading ? (
          <Loading />
        ) : entries.length === 0 ? (
          <div className="flex min-h-32 items-center gap-2 rounded-control border border-dashed border-line-strong bg-surface/60 px-4 text-[13px] text-ink-muted">
            <ScrollText className="size-4" />
            {filtered ? "当前筛选条件下没有日志。" : "还没有日志。任务运行后会自动写入。"}
          </div>
        ) : (
          <LogList entries={entries} />
        )}
      </Card>
    </section>
  );
}

function parseLevel(value: string | null): LogLevel | null {
  return LOG_LEVELS.includes(value as LogLevel) ? (value as LogLevel) : null;
}
