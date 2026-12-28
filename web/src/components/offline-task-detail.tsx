import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, LoaderCircle, RefreshCw, Search, Square } from "lucide-react";
import {
  offlineAction,
  offlineDetail,
  searchMetadata,
  type OfflineDecisionInput
} from "@/api";
import { ErrorBox, Loading, formatBytes } from "@/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import {
  protocolLabels,
  type OfflineDetail,
  type OfflineFileView,
  type OfflineItemStatus,
  type OfflineItemView
} from "@/lib/offline";
import { formatShortDateTime } from "@/lib/task-format";

const ITEM_STATUS_LABELS: Record<OfflineItemStatus, string> = {
  queued: "排队中",
  submitting: "提交中",
  downloading: "下载中",
  unconfirmed: "待确认",
  verifying: "核验入库中",
  pending: "待处理",
  cancelling: "取消中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  timeout: "超时",
  skipped: "已跳过"
};

const MODE_LABELS: Record<string, string> = {
  download: "仅下载",
  library: "下载并入库",
  subscription: "关联订阅"
};

const ACTIVE_STATUSES = new Set(["queued", "submitting", "downloading", "unconfirmed", "verifying", "pending"]);

export function OfflineTaskDetail({ batchId }: { batchId: number }) {
  const toast = useToast();
  const [data, setData] = useState<OfflineDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [pendingFile, setPendingFile] = useState<{ item: OfflineItemView; file: OfflineFileView } | null>(null);

  async function load(silent = false) {
    if (!silent) setLoading(true);
    try {
      const next = await offlineDetail(batchId);
      setData(next);
      setError("");
    } catch (caught) {
      if (!silent) setError(caught instanceof Error ? caught.message : "离线任务加载失败。");
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, reload]);

  useEffect(() => {
    if (!data || !ACTIVE_STATUSES.has(data.status)) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, 2500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.status, batchId]);

  async function act(action: "cancel" | "retry" | "recheck", itemIds?: number[]) {
    if (busy) return;
    setBusy(action);
    try {
      await offlineAction(batchId, { action, itemIds });
      toast.success(action === "cancel" ? "已请求取消。" : action === "retry" ? "已重新排队。" : "已请求重新查询。");
      setSelected([]);
      setReload((value) => value + 1);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "操作失败。");
    } finally {
      setBusy("");
    }
  }

  if (loading && !data) return <Loading />;

  const pendingFiles = data?.items.flatMap((item) =>
    item.files.filter((file) => file.state === "pending").map((file) => ({ item, file }))
  ) ?? [];

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="ghost" size="sm">
          <Link to="/tasks">
            <ArrowLeft className="size-4" />
            返回任务
          </Link>
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setReload((value) => value + 1)}
            disabled={busy !== ""}
          >
            <RefreshCw className="size-4" />
            刷新
          </Button>
          {data && ACTIVE_STATUSES.has(data.status) ? (
            <Button size="sm" variant="danger" onClick={() => void act("cancel")} disabled={busy !== ""}>
              {busy === "cancel" ? <LoaderCircle className="size-4 animate-spin" /> : <Square className="size-4" />}
              取消整批
            </Button>
          ) : null}
        </div>
      </div>
      <ErrorBox message={error} />
      {!data ? (
        <ErrorBox message="离线任务不存在。" />
      ) : (
        <>
          <Card className="mb-4 p-4 sm:p-5">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">离线下载概况</h2>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-ink-secondary">
              <span>账号：{data.accountName || `#${data.accountId}`}</span>
              <span>模式：{MODE_LABELS[data.mode] ?? data.mode}</span>
              <span>状态：<Badge variant="default">{data.status}</Badge></span>
              <span>明细：{data.totalCount} 条</span>
              {data.summary ? <span>{data.summary}</span> : null}
            </div>
          </Card>
          <Tabs defaultValue="items" className="space-y-4">
            <TabsList>
              <TabsTrigger value="items">下载明细</TabsTrigger>
              <TabsTrigger value="pending">待处理{pendingFiles.length ? ` (${pendingFiles.length})` : ""}</TabsTrigger>
              <TabsTrigger value="logs">任务日志</TabsTrigger>
            </TabsList>
            <TabsContent value="items">
              <Card className="p-4 sm:p-5">
                {data.items.length > 0 ? (
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-ink-muted">已选 {selected.length} 条</span>
                    <Button size="sm" variant="ghost" disabled={!selected.length || busy !== ""} onClick={() => void act("cancel", selected)}>
                      取消选中
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!selected.length || busy !== ""} onClick={() => void act("retry", selected)}>
                      重试选中
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!selected.length || busy !== ""} onClick={() => void act("recheck", selected)}>
                      重新查询选中
                    </Button>
                  </div>
                ) : null}
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8" />
                      <TableHead>文件</TableHead>
                      <TableHead>协议</TableHead>
                      <TableHead>进度</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => (
                      <OfflineItemRow
                        key={item.id}
                        item={item}
                        busy={busy}
                        selected={selected.includes(item.id)}
                        onSelect={(checked) =>
                          setSelected((current) =>
                            checked ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id)
                          )
                        }
                        onAction={(action) => void act(action, [item.id])}
                        onPending={(file) => setPendingFile({ item, file })}
                      />
                    ))}
                  </TableBody>
                </Table>
                {data.items.length === 0 ? <p className="m-0 text-[13px] text-ink-muted">暂无下载明细。</p> : null}
              </Card>
            </TabsContent>
            <TabsContent value="pending">
              <Card className="p-4 sm:p-5">
                {pendingFiles.length === 0 ? (
                  <p className="m-0 text-[13px] text-ink-muted">暂无待处理文件。</p>
                ) : (
                  <div className="grid gap-2">
                    {pendingFiles.map(({ item, file }) => (
                      <button
                        type="button"
                        key={file.id}
                        className="flex items-center justify-between gap-3 rounded-control border border-line p-3 text-left text-[13px] hover:bg-surface-hover"
                        onClick={() => setPendingFile({ item, file })}
                      >
                        <span className="min-w-0">
                          <strong className="block truncate">{file.name}</strong>
                          <span className="block text-xs text-ink-muted">{item.name} · {file.errorMessage || "需要确认"}</span>
                        </span>
                        <span className="text-xs text-accent">处理</span>
                      </button>
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>
            <TabsContent value="logs">
              <Card className="p-4 sm:p-5">
                {data.logs.length === 0 ? (
                  <p className="m-0 text-[13px] text-ink-muted">暂无日志。</p>
                ) : (
                  <div className="grid gap-2 text-[12px]">
                    {data.logs.map((log) => (
                      <div key={log.id} className="flex gap-3 border-b border-line/60 pb-2 last:border-0">
                        <span className="shrink-0 font-mono text-ink-muted">{formatShortDateTime(log.createdAt)}</span>
                        <span className="shrink-0 text-ink-secondary">{ITEM_STATUS_LABELS[log.status as OfflineItemStatus] ?? log.status}</span>
                        <span className="min-w-0 break-words text-ink">{log.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
      {pendingFile ? (
        <OfflinePendingDialog
          batchId={batchId}
          item={pendingFile.item}
          file={pendingFile.file}
          onClose={() => setPendingFile(null)}
          onSaved={() => {
            setPendingFile(null);
            setReload((value) => value + 1);
          }}
        />
      ) : null}
    </section>
  );
}

function OfflineItemRow({
  item,
  busy,
  selected,
  onSelect,
  onAction,
  onPending
}: {
  item: OfflineItemView;
  busy: string;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onAction: (action: "cancel" | "retry" | "recheck") => void;
  onPending: (file: OfflineFileView) => void;
}) {
  const pending = item.files.filter((file) => file.state === "pending");
  return (
    <TableRow>
      <TableCell>
        <Checkbox checked={selected} onCheckedChange={(checked) => onSelect(checked === true)} />
      </TableCell>
      <TableCell className="max-w-[280px]">
        <span className="block truncate font-medium">{item.name || "未命名资源"}</span>
        <span className="text-xs text-ink-muted">{item.size ? formatBytes(item.size) : "大小未知"}</span>
        {item.errorMessage ? <span className="mt-1 block text-xs text-danger">{item.errorMessage}</span> : null}
      </TableCell>
      <TableCell><Badge variant="default">{protocolLabels[item.protocol] ?? item.protocol}</Badge></TableCell>
      <TableCell className="min-w-[130px]">
        {typeof item.progress === "number" ? (
          <>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-hover">
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }} />
            </div>
            <span className="mt-1 block text-xs text-ink-muted">
              {item.progress.toFixed(1)}%
              {item.speed ? ` · ${formatBytes(item.speed)}/s` : ""}
              {item.remainingSeconds ? ` · 剩余 ${item.remainingSeconds} 秒` : ""}
            </span>
          </>
        ) : (
          <span className="text-xs text-ink-muted">—</span>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={item.status === "completed" ? "success" : item.status === "failed" || item.status === "timeout" ? "danger" : item.status === "pending" || item.status === "unconfirmed" ? "warning" : "info"}>
          {ITEM_STATUS_LABELS[item.status] ?? item.status}
        </Badge>
        {pending.length > 0 ? (
          <button type="button" className="mt-1 block text-xs text-accent" onClick={() => onPending(pending[0])}>
            处理 {pending.length} 个待处理文件
          </button>
        ) : null}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          {["queued", "submitting", "downloading", "unconfirmed", "verifying", "pending", "cancelling"].includes(item.status) ? (
            <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => onAction("cancel")}>取消</Button>
          ) : null}
          {["failed", "cancelled", "timeout", "skipped"].includes(item.status) ? (
            <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => onAction("retry")}>重试</Button>
          ) : null}
          {item.status === "unconfirmed" ? (
            <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => onAction("recheck")}>重新查询</Button>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

function OfflinePendingDialog({
  batchId,
  item,
  file,
  onClose,
  onSaved
}: {
  batchId: number;
  item: OfflineItemView;
  file: OfflineFileView;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ title: string; externalId: string; mediaType: "movie" | "tv"; year?: number | null }>>([]);
  const [mediaType, setMediaType] = useState<"movie" | "tv">("tv");
  const [season, setSeason] = useState(String(file.seasonNumber || item.seasonNumber || 1));
  const [episode, setEpisode] = useState(String(file.episodeNumber || item.episodeNumber || 1));

  async function search() {
    if (!query.trim() || busy) return;
    setBusy("search");
    try {
      const result = await searchMetadata(query.trim(), "tmdb");
      setResults(result.items);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "搜索作品失败。");
    } finally {
      setBusy("");
    }
  }

  async function decide(decision: OfflineDecisionInput) {
    setBusy(decision.action);
    try {
      await offlineAction(batchId, { action: "decide", decisions: [decision] });
      toast.success(
        decision.action === "replace"
          ? "已确认替换，正在验证新文件。"
          : decision.action === "rematch"
            ? "已按当前规则重新识别。"
            : "已保存处理结果。"
      );
      onSaved();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "处理失败。");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="处理离线文件">
      <div className="w-full max-w-[560px] rounded-panel border border-line bg-surface p-4 sm:p-5">
        <h3 className="m-0 text-[15px] font-semibold">处理离线文件</h3>
        <p className="mb-4 mt-1 break-all text-xs text-ink-muted">{item.name} · {file.name} · {file.errorMessage || "需要确认"}</p>
        {file.reason === "replace" ? (
          <div className="space-y-3">
            <p className="m-0 text-[13px] text-ink-secondary">
              将先验证新文件并写入媒体库，成功后才删除以下旧文件。请确认替换：
            </p>
            <ul className="m-0 list-disc space-y-1 pl-5 text-xs text-ink-secondary">
              {(file.replacements ?? []).map((item) => <li key={item}>{item}</li>)}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void decide({ fileId: file.id, action: "skip" })}>跳过</Button>
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void decide({ fileId: file.id, action: "keep" })}>保留多个版本</Button>
              <Button size="sm" variant="danger" disabled={busy !== ""} onClick={() => void decide({ fileId: file.id, action: "replace", confirmToken: file.confirmToken })}>确认替换</Button>
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={onClose}>关闭</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {(file.candidates ?? []).length > 0 ? (
              <div className="grid gap-1">
                <span className="text-[11px] text-ink-muted">候选作品，点击确认：</span>
                <div className="max-h-40 overflow-y-auto">
                  {(file.candidates ?? []).map((work) => (
                    <button
                      type="button"
                      key={`${work.metadataSource ?? "tmdb"}-${work.mediaType}-${work.externalId}`}
                      className="block w-full rounded-control p-2 text-left text-xs hover:bg-surface-hover"
                      disabled={busy !== ""}
                      onClick={() => void decide({
                        fileId: file.id, action: "match", metadataSource: work.metadataSource || "tmdb",
                        mediaType: work.mediaType, externalId: work.externalId,
                        seasonNumber: work.mediaType === "tv" ? Number(season) : 0,
                        episodeNumber: work.mediaType === "tv" ? Number(episode) : 0
                      })}
                    >
                      {work.title} · {work.year ?? "年份未知"} · {work.mediaType === "tv" ? "剧集" : "电影"}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex gap-2">
              <label className="flex items-center gap-1 text-xs">
                类型
                <select className="h-8 rounded-control border border-line bg-surface px-2 text-xs" value={mediaType} onChange={(event) => setMediaType(event.target.value as "movie" | "tv")}>
                  <option value="tv">剧集</option>
                  <option value="movie">电影</option>
                </select>
              </label>
              {mediaType === "tv" ? (
                <>
                  <label className="flex items-center gap-1 text-xs">
                    季
                    <Input className="h-8 w-16 px-2" type="number" min={0} value={season} onChange={(event) => setSeason(event.target.value)} />
                  </label>
                  <label className="flex items-center gap-1 text-xs">
                    集
                    <Input className="h-8 w-16 px-2" type="number" min={1} value={episode} onChange={(event) => setEpisode(event.target.value)} />
                  </label>
                </>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Input
                aria-label="搜索 TMDB 作品"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="输入作品名称"
                onKeyDown={(event) => {
                  if (event.key === "Enter") void search();
                }}
              />
              <Button size="sm" disabled={busy !== "" || !query.trim()} onClick={() => void search()}>
                <Search className="size-4" />搜索
              </Button>
            </div>
            <div className="max-h-48 overflow-y-auto">
              {results.map((work) => (
                <button
                  type="button"
                  key={`${work.mediaType}-${work.externalId}`}
                  className="block w-full rounded-control p-2 text-left text-xs hover:bg-surface-hover"
                  onClick={() => void decide({
                    fileId: file.id, action: "match", metadataSource: "tmdb",
                    mediaType: work.mediaType, externalId: work.externalId,
                    seasonNumber: work.mediaType === "tv" ? Number(season) : 0,
                    episodeNumber: work.mediaType === "tv" ? Number(episode) : 0
                  })}
                >
                  {work.title} · {work.year ?? "年份未知"} · {work.mediaType === "tv" ? "剧集" : "电影"}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void decide({ fileId: file.id, action: "rematch" })}>重新识别</Button>
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void decide({ fileId: file.id, action: "skip" })}>跳过</Button>
              <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={onClose}>关闭</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
