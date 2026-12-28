import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  FileVideo,
  LoaderCircle,
  RefreshCw,
  Search,
  Subtitles
} from "lucide-react";
import {
  ignoreLibraryImportItem,
  manualMatchLibraryImportItem,
  retryLibraryImport,
  searchMetadata,
  type ImportMatchCandidate,
  type LibraryImportItemView,
  type MetadataSummary,
  type TaskDetail
} from "@/api";
import { formatBytes } from "@/ui";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { TaskStatusBadge } from "@/components/task-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formatDuration, formatShortDateTime } from "@/lib/task-format";
import { cn } from "@/lib/utils";

const ITEM_STATE_LABELS: Record<string, string> = {
  pending: "待处理",
  running: "处理中",
  done: "完成",
  failed: "失败",
  ignored: "已忽略",
  skipped: "已跳过"
};

const ITEM_STATE_VARIANTS: Record<
  string,
  "default" | "success" | "warning" | "danger" | "info"
> = {
  pending: "warning",
  running: "info",
  done: "success",
  failed: "danger",
  ignored: "default",
  skipped: "default"
};

const MATCH_MODE_LABELS: Record<string, string> = {
  deterministic: "确定性",
  ai: "AI",
  manual: "手动"
};

export function LibraryImportDetail({
  detail,
  onReload
}: {
  detail: TaskDetail;
  onReload: () => void;
}) {
  const toast = useToast();
  const view = detail.import;
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [matchItem, setMatchItem] = useState<LibraryImportItemView | null>(null);
  const [quickMatchKey, setQuickMatchKey] = useState("");
  const [ignoreItem, setIgnoreItem] = useState<LibraryImportItemView | null>(null);
  const [ignoring, setIgnoring] = useState(false);
  const [ignoreError, setIgnoreError] = useState("");

  if (!view) {
    return (
      <Card className="mb-4 p-4 sm:p-5">
        <p className="m-0 text-[13px] text-danger">导入任务详情不可用。</p>
      </Card>
    );
  }

  const importId = view.id;
  const canRetry = ["failed", "interrupted", "cancelled", "partial_failed"].includes(view.status);
  const hasActionable = view.items.some(
    (item) => !item.isSubtitle && !["done", "ignored", "skipped"].includes(item.state)
  );
  const errorMessages = uniqueMessages([
    ...(detail.errors ?? []),
    ...(view.errorMessage ? [view.errorMessage] : [])
  ]);

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    setRetryError("");
    try {
      await retryLibraryImport(importId);
      toast.success("导入任务已重新排队。");
      onReload();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "重试导入任务失败。";
      setRetryError(message);
      toast.error(message);
    } finally {
      setRetrying(false);
    }
  }

  async function ignore() {
    if (!ignoreItem || ignoring) return;
    setIgnoring(true);
    setIgnoreError("");
    try {
      await ignoreLibraryImportItem(importId, ignoreItem.id);
      toast.success("已忽略该条目。");
      setIgnoreItem(null);
      onReload();
    } catch (caught) {
      setIgnoreError(caught instanceof Error ? caught.message : "忽略条目失败。");
    } finally {
      setIgnoring(false);
    }
  }

  async function quickMatch(item: LibraryImportItemView, candidate: ImportMatchCandidate) {
    if (quickMatchKey) return;
    const key = `${item.id}-${candidate.metadataSource}-${candidate.mediaType}-${candidate.externalId}`;
    setQuickMatchKey(key);
    try {
      await manualMatchLibraryImportItem(importId, item.id, {
        metadataSource: candidate.metadataSource || "tmdb",
        mediaType: candidate.mediaType,
        externalId: candidate.externalId
      });
      toast.success("已匹配所选作品。");
      onReload();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "匹配失败。");
    } finally {
      setQuickMatchKey("");
    }
  }

  return (
    <>
      <Card className="mb-4 p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="m-0 text-[15px] font-semibold">现有文件导入概况</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">
              {view.summary || detail.summary || "导入任务"}
            </p>
          </div>
          {canRetry ? (
            <Button
              type="button"
              size="sm"
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              {retrying ? "重试中…" : "重试任务"}
            </Button>
          ) : null}
        </div>
        <SummaryGrid>
          <span>
            状态：<TaskStatusBadge status={view.status} />
          </span>
          <span>网盘账号：{view.cloudAccountName || `账号 #${view.cloudAccountId}`}</span>
          <span>
            文件夹：<span className="font-mono text-xs">{view.folderPath || "/"}</span>
          </span>
          <span>开始时间：{formatShortDateTime(view.startedAt ?? view.createdAt)}</span>
          <span>耗时：{formatDuration(view.startedAt, view.finishedAt)}</span>
        </SummaryGrid>
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
          <span>视频 {statNumber(view.stats, "videos")} 个</span>
          <span>已匹配 {statNumber(view.stats, "matched")} 个</span>
          <span>待处理 {statNumber(view.stats, "pending")} 个</span>
          <span>完成 {statNumber(view.stats, "done")} 个</span>
          <span>失败 {statNumber(view.stats, "failed")} 个</span>
          {statNumber(view.stats, "warnings") > 0 ? (
            <span>警告 {statNumber(view.stats, "warnings")} 个</span>
          ) : null}
          {statNumber(view.stats, "skippedSubtitles") > 0 ? (
            <span>跳过字幕 {statNumber(view.stats, "skippedSubtitles")} 个</span>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <OptionBadge active={view.migrateFiles} label="迁移到媒体库目录" />
          <OptionBadge active={view.renameFiles} label="文件重命名" />
          <OptionBadge active={view.addSubscriptions} label="添加到订阅" />
        </div>
        {retryError ? (
          <p className="mb-0 mt-3 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {retryError}
          </p>
        ) : null}
        {errorMessages.length > 0 && view.status !== "cancelled" ? (
          <div
            className={cn(
              "mt-3 grid gap-1 rounded-control border px-3 py-2 text-[13px]",
              view.status === "interrupted"
                ? "border-warning/30 bg-warning/10 text-warning"
                : "border-danger/30 bg-danger/10 text-danger"
            )}
          >
            {errorMessages.map((message, index) => (
              <span key={index}>{message}</span>
            ))}
          </div>
        ) : null}
      </Card>

      <Card className="mb-4 p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="m-0 text-[15px] font-semibold">导入条目</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">
              待处理项可手动匹配 TMDB 或忽略；重试任务会重新扫描并按文件 ID 跳过已完成项。
            </p>
          </div>
          {canRetry && hasActionable ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              重试任务
            </Button>
          ) : null}
        </div>
        {view.items.length === 0 ? (
          <div className="flex min-h-24 items-center rounded-control border border-dashed border-line-strong bg-surface/60 px-4 text-[13px] text-ink-muted">
            {view.status === "queued" || view.status === "running"
              ? "正在扫描，条目会陆续出现。"
              : "没有扫描到可导入的视频或字幕。"}
          </div>
        ) : (
          <Table className="min-w-[980px]">
            <TableHeader>
              <TableRow>
                <TableHead>文件</TableHead>
                <TableHead>匹配</TableHead>
                <TableHead>标题</TableHead>
                <TableHead>路径</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.items.map((item) => (
                <ImportItemRow
                  key={item.id}
                  item={item}
                  onMatch={() => setMatchItem(item)}
                  onIgnore={() => setIgnoreItem(item)}
                  quickMatchKey={quickMatchKey}
                  onQuickMatch={(candidate) => void quickMatch(item, candidate)}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <ImportMatchDialog
        open={matchItem !== null}
        item={matchItem}
        importId={importId}
        onOpenChange={(next) => {
          if (!next) setMatchItem(null);
        }}
        onMatched={() => {
          setMatchItem(null);
          onReload();
        }}
      />

      <ConfirmDialog
        open={ignoreItem !== null}
        onOpenChange={(next) => {
          if (ignoring) return;
          if (!next) {
            setIgnoreItem(null);
            setIgnoreError("");
          }
        }}
        title={`忽略「${ignoreItem?.fileName ?? ""}」？`}
        description="只将任务内该文件标记为已忽略，不会删除或移动网盘文件。"
        confirmLabel="忽略"
        pending={ignoring}
        error={ignoreError}
        onConfirm={() => void ignore()}
      />
    </>
  );
}

function ImportItemRow({
  item,
  onMatch,
  onIgnore,
  quickMatchKey,
  onQuickMatch
}: {
  item: LibraryImportItemView;
  onMatch: () => void;
  onIgnore: () => void;
  quickMatchKey: string;
  onQuickMatch: (candidate: ImportMatchCandidate) => void;
}) {
  const stateLabel = ITEM_STATE_LABELS[item.state] ?? item.state ?? "—";
  const stateVariant = ITEM_STATE_VARIANTS[item.state] ?? "default";
  const canAct =
    !item.isSubtitle && !["done", "ignored", "skipped"].includes(item.state);
  const completedFlags = [
    item.migrated ? (item.sourceDeleted ? "已迁移" : "已复制") : null,
    item.renamed ? "已重命名" : null,
    item.registered ? "已入库" : null,
    item.subscribed ? "已订阅" : null
  ].filter((flag): flag is string => Boolean(flag));

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-start gap-2">
          {item.isSubtitle ? (
            <Subtitles className="mt-0.5 size-4 shrink-0 text-ink-muted" />
          ) : (
            <FileVideo className="mt-0.5 size-4 shrink-0 text-ink-muted" />
          )}
          <div className="min-w-0">
            <div className="break-all font-medium text-ink">{item.fileName}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
              <span>{item.isSubtitle ? "字幕" : "视频"}</span>
              {item.size > 0 ? <span>{formatBytes(item.size)}</span> : null}
              {item.mediaType === "tv" && item.seasonNumber > 0 ? (
                <span>
                  S{padNumber(item.seasonNumber)}
                  {item.episodeNumber > 0 ? `E${padNumber(item.episodeNumber)}` : ""}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="max-w-[240px]">
        <div className="grid gap-1">
          <div>{matchBadge(item)}</div>
          {item.matchReason ? (
            <span className="text-[11px] leading-snug text-ink-muted">
              {item.matchReason}
            </span>
          ) : null}
          {item.matchStatus === "unmatched" && item.candidates.length > 0 ? (
            <div className="grid gap-0.5 text-[11px] leading-snug text-ink-muted">
              {item.candidates.slice(0, 3).map((candidate) => (
                <button
                  type="button"
                  key={`${candidate.metadataSource}-${candidate.mediaType}-${candidate.externalId}`}
                  className="truncate text-left hover:text-accent disabled:opacity-60"
                  disabled={quickMatchKey !== ""}
                  title={`${candidate.title}${candidate.year ? ` (${candidate.year})` : ""}`}
                  onClick={() => onQuickMatch(candidate)}
                >
                  候选：{candidate.title}
                  {candidate.year ? ` (${candidate.year})` : ""} ·{" "}
                  {candidate.mediaType === "tv" ? "剧集" : "电影"}
                </button>
              ))}
              {item.candidates.length > 3 ? (
                <span>另有 {item.candidates.length - 3} 个候选</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="max-w-[200px]">
        {item.title ? (
          <>
            <div className="font-medium text-ink">
              {item.title}
              {item.year ? ` (${item.year})` : ""}
            </div>
            <div className="mt-0.5 text-[11px] text-ink-muted">
              {mediaTypeLabel(item.mediaType)}
              {item.externalId
                ? ` · ${item.metadataSource || "tmdb"}-${item.externalId}`
                : ""}
            </div>
          </>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell>
        <div
          className="max-w-[280px] break-all font-mono text-[11px] leading-snug text-ink-secondary"
          title={item.currentPath || item.sourcePath}
        >
          {item.currentPath || item.sourcePath || "—"}
        </div>
        {item.targetPath && item.targetPath !== item.currentPath ? (
          <div className="mt-1 max-w-[280px] break-all text-[11px] leading-snug text-ink-muted">
            目标：{item.targetPath}
          </div>
        ) : null}
      </TableCell>
      <TableCell className="max-w-[220px]">
        <div className="grid gap-1">
          <div>
            <Badge variant={stateVariant}>{stateLabel}</Badge>
          </div>
          {completedFlags.length > 0 ? (
            <div className="flex flex-wrap gap-1 text-[11px] text-ink-muted">
              {completedFlags.map((flag) => (
                <span
                  key={flag}
                  className="rounded border border-line px-1.5 py-0.5"
                >
                  {flag}
                </span>
              ))}
            </div>
          ) : null}
          {item.errorMessage ? (
            <span
              className={cn(
                "text-[11px] leading-snug",
                item.state === "failed" ? "text-danger" : "text-warning"
              )}
            >
              {item.errorMessage}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {canAct ? (
          <div className="flex flex-wrap justify-end gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={onMatch}>
              手动匹配
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onIgnore}>
              忽略
            </Button>
          </div>
        ) : (
          <span className="text-xs text-ink-muted">—</span>
        )}
      </TableCell>
    </TableRow>
  );
}

function ImportMatchDialog({
  open,
  item,
  importId,
  onOpenChange,
  onMatched
}: {
  open: boolean;
  item: LibraryImportItemView | null;
  importId: number;
  onOpenChange: (open: boolean) => void;
  onMatched: () => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MetadataSummary[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(0);
  const expectedType =
    item?.mediaType === "movie" || item?.mediaType === "tv" ? item.mediaType : null;

  useEffect(() => {
    if (!open || !item) return;
    const initial = (item.title || baseName(item.fileName)).trim();
    setQuery(initial);
    setResults([]);
    setSelectedKey("");
    setSearched(false);
    setError("");
    if (initial) {
      void runSearch(initial, expectedType);
    } else {
      setLoading(false);
    }
    return () => {
      requestRef.current += 1;
    };
  }, [open, item?.id]);

  async function runSearch(text: string, mediaType: "movie" | "tv" | null = expectedType) {
    const trimmed = text.trim();
    if (!trimmed) {
      setError("请输入要搜索的片名。");
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    setError("");
    setSearched(false);
    try {
      const response = await searchMetadata(trimmed, "tmdb");
      if (requestId !== requestRef.current) return;
      const items = mediaType
        ? response.items.filter((entry) => entry.mediaType === mediaType)
        : response.items;
      setResults(items);
      setSelectedKey("");
      setSearched(true);
    } catch (caught) {
      if (requestId !== requestRef.current) return;
      setResults([]);
      setError(caught instanceof Error ? caught.message : "搜索 TMDB 失败。");
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }

  const selected = results.find((entry) => resultKey(entry) === selectedKey) ?? null;

  async function submitMatch() {
    if (!item || !selected || pending) return;
    setPending(true);
    setError("");
    try {
      await manualMatchLibraryImportItem(importId, item.id, {
        metadataSource: selected.source || "tmdb",
        mediaType: selected.mediaType,
        externalId: selected.externalId
      });
      toast.success("已手动匹配，任务会继续处理。");
      onOpenChange(false);
      onMatched();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "手动匹配失败。");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="w-[min(640px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>手动匹配 TMDB</DialogTitle>
          <DialogDescription>
            {item ? `为「${item.fileName}」选择 TMDB 条目，匹配后按原有选项继续执行。` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch(query);
          }}
        >
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入片名、原名或关键词"
            aria-label="搜索 TMDB"
            className="min-w-[200px] flex-1"
            autoFocus
          />
          <Button type="submit" disabled={loading || !query.trim()}>
            {loading ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Search className="size-4" />
            )}
            搜索
          </Button>
        </form>
        {expectedType ? (
          <p className="mb-0 mt-2 text-xs text-ink-muted">
            只显示{expectedType === "tv" ? "剧集" : "电影"}结果
            {expectedType === "tv" && item && item.seasonNumber > 0
              ? `；将使用第 ${item.seasonNumber} 季${
                  item.episodeNumber > 0 ? `第 ${item.episodeNumber} 集` : ""
                }`
              : ""}
            。
          </p>
        ) : null}
        {error ? (
          <p className="mb-0 mt-3 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-3 max-h-72 overflow-y-auto rounded-panel border border-line bg-surface-inset p-1.5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-ink-muted">
              <LoaderCircle className="size-4 animate-spin" />
              正在搜索 TMDB…
            </div>
          ) : results.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-ink-muted">
              {searched ? "没有找到匹配结果。" : "输入片名后搜索 TMDB。"}
            </div>
          ) : (
            <div className="grid gap-1">
              {results.map((entry) => {
                const key = resultKey(entry);
                const active = key === selectedKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedKey(key)}
                    className={cn(
                      "w-full rounded-control border px-3 py-2 text-left transition-colors",
                      active
                        ? "border-accent bg-accent/10"
                        : "border-transparent hover:bg-surface-hover"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <strong className="text-[13px] font-medium text-ink">
                            {entry.title}
                          </strong>
                          {entry.year ? (
                            <span className="text-xs text-ink-muted">({entry.year})</span>
                          ) : null}
                          <Badge variant="default">
                            {entry.mediaType === "tv" ? "剧集" : "电影"}
                          </Badge>
                        </div>
                        {entry.originalTitle && entry.originalTitle !== entry.title ? (
                          <div className="mt-0.5 text-xs text-ink-muted">
                            {entry.originalTitle}
                          </div>
                        ) : null}
                        {entry.overview ? (
                          <p className="mb-0 mt-1 line-clamp-2 text-xs text-ink-muted">
                            {entry.overview}
                          </p>
                        ) : null}
                      </div>
                      {active ? (
                        <Check className="mt-0.5 size-4 shrink-0 text-accent" />
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!selected || pending}
            onClick={() => void submitMatch()}
          >
            {pending ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {pending ? "匹配中…" : "确认匹配"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function matchBadge(item: LibraryImportItemView) {
  if (item.matchStatus === "unmatched") {
    return <Badge variant="warning">待匹配</Badge>;
  }
  if (item.matchStatus === "ignored") {
    return <Badge variant="default">已忽略</Badge>;
  }
  if (item.matchStatus === "matched") {
    return (
      <Badge variant="success">
        {MATCH_MODE_LABELS[item.matchMode] ?? item.matchMode ?? "已匹配"}
      </Badge>
    );
  }
  return <Badge variant="default">未匹配</Badge>;
}

function OptionBadge({ active, label }: { active: boolean; label: string }) {
  return (
    <Badge variant={active ? "accent" : "default"}>
      {active ? "✓ " : ""}
      {label}
    </Badge>
  );
}

function SummaryGrid({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
      {children}
    </div>
  );
}

function statNumber(stats: Record<string, number>, key: string): number {
  const value = stats[key];
  return typeof value === "number" ? value : 0;
}

function uniqueMessages(messages: string[]): string[] {
  const output: string[] = [];
  for (const message of messages) {
    const trimmed = message.trim();
    if (trimmed && !output.includes(trimmed)) output.push(trimmed);
  }
  return output;
}

function mediaTypeLabel(mediaType: string): string {
  if (mediaType === "tv") return "剧集";
  if (mediaType === "movie") return "电影";
  return "未识别类型";
}

function padNumber(value: number): string {
  return String(value).padStart(2, "0");
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

function resultKey(entry: MetadataSummary): string {
  return `${entry.source || "tmdb"}-${entry.mediaType}-${entry.externalId}`;
}
