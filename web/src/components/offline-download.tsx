import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Download } from "lucide-react";
import {
  getOfflineActive,
  listCloudAccounts,
  listSubscriptions,
  mediaStatus,
  parseOffline,
  submitOffline,
  type CatalogEntry,
  type CloudAccount
} from "@/api";
import { Button } from "@/components/ui/button";
import { OfflineRowEditor, type OfflineRow } from "@/components/offline-row";
import { OfflineFolder } from "@/components/offline-folder";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger
} from "@/components/ui/dialog";
import { Label, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import {
  protocolLabels, supportedProtocols, type OfflineDuplicate, type OfflineInputItem, type OfflineMode
} from "@/lib/offline";

const modes = [
  { id: "download", label: "仅下载" },
  { id: "library", label: "下载并入库" },
  { id: "subscription", label: "关联订阅" }
] as const;

export function OfflineDownload() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      if (document.hidden) return;
      try {
        const active = await getOfflineActive();
        if (!cancelled) setCount(active.count);
      } catch {
        // Keep the last known count while disconnected.
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pathname, open]);

  return (
    <Dialog open={open} onOpenChange={next => { if (!submitting) setOpen(next); }}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" title="离线下载"
          aria-label={count ? `离线下载，${count} 条下载中` : "离线下载"}>
          <Download />
          {count > 0 && (
            <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-accent px-1 text-[10px] font-semibold leading-4 text-white">
              {count}
            </span>
          )}
        </Button>
      </DialogTrigger>
      {open && <OfflineDialog submitting={submitting} setSubmitting={setSubmitting} onSubmitted={() => setOpen(false)} />}
    </Dialog>
  );
}

function inputItem(row: OfflineRow, mode: OfflineMode): OfflineInputItem {
  if (mode === "download" || mode === "subscription") return { url: row.url, name: row.name.trim() };
  const movie = row.work?.mediaType === "movie";
  return {
    url: row.url,
    name: row.name.trim(),
    mediaType: row.work?.mediaType,
    externalId: row.work?.externalId,
    seasonNumber: movie ? undefined : row.seasonNumber,
    episodeNumber: movie ? undefined : row.episodeNumber
  };
}

function OfflineDialog({ submitting, setSubmitting, onSubmitted }: {
  submitting: boolean;
  setSubmitting: (pending: boolean) => void;
  onSubmitted: () => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<OfflineMode>("library");
  const [duplicate, setDuplicate] = useState<OfflineDuplicate>("skip");
  const [folder, setFolder] = useState<{ accountId?: number; path: string }>();
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [accountId, setAccountId] = useState<number>();
  const [accountError, setAccountError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const lastRequest = useRef({ body: "", id: "", pending: false });
  const [links, setLinks] = useState("");
  const [rows, setRows] = useState<OfflineRow[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [subscriptions, setSubscriptions] = useState<CatalogEntry[]>([]);
  const [subscriptionKey, setSubscriptionKey] = useState("");
  const [subscriptionId, setSubscriptionId] = useState<number>();
  const [subscriptionLoading, setSubscriptionLoading] = useState(false);
  const [subscriptionError, setSubscriptionError] = useState("");

  const subscriptionOptions = subscriptions.flatMap((entry) =>
    entry.seasons
      .filter((season) => season.subscriptionStatus === "active")
      .map((season) => ({
        key: `${entry.metadataSource}|${entry.mediaType}|${entry.externalId}|${season.seasonNumber}`,
        entry,
        seasonNumber: season.seasonNumber,
        targetAccountId: season.targetAccountId
      }))
  );

  useEffect(() => {
    let cancelled = false;
    listCloudAccounts().then(result => {
      if (cancelled) return;
      const available = (result ?? []).filter(account =>
        account.clientEnabled && account.clientAvailable && account.effectiveStatus === "connected"
        && supportedProtocols(account.offlineDownload).length
      );
      setAccounts(available);
      if (!available.length) setAccountError("请先连接支持离线下载的网盘账号。");
    }).catch(error => {
      if (!cancelled) setAccountError(error instanceof Error ? error.message : "网盘账号加载失败。");
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    listSubscriptions()
      .then((items) => {
        if (!cancelled) setSubscriptions(items ?? []);
      })
      .catch((error) => {
        if (!cancelled) setSubscriptionError(error instanceof Error ? error.message : "订阅列表加载失败。");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function selectSubscription(key: string) {
    setSubscriptionKey(key);
    setSubscriptionId(undefined);
    setSubscriptionError("");
    const option = subscriptionOptions.find((item) => item.key === key);
    if (!option) return;
    setSubscriptionLoading(true);
    try {
      const status = await mediaStatus(
        option.entry.metadataSource,
        option.entry.mediaType,
        option.entry.externalId
      );
      const row = status.subscriptions.find(
        (item) => item.status === "active" && item.seasonNumber === option.seasonNumber
      );
      if (!row) throw new Error("该订阅当前不可用，请刷新后重试。");
      setSubscriptionId(row.id);
      if (row.targetCloudAccountId) setAccountId(row.targetCloudAccountId);
    } catch (error) {
      setSubscriptionError(error instanceof Error ? error.message : "订阅加载失败。");
    } finally {
      setSubscriptionLoading(false);
    }
  }

  useEffect(() => {
    const lines = links.split("\n").map((url, index) => ({ url: url.trim(), line: index + 1 }))
      .filter(entry => entry.url);
    if (!lines.length) {
      setRows([]);
      setParsing(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { items } = await parseOffline(lines.map(entry => entry.url));
        if (cancelled) return;
        if (items.length !== lines.length) throw new Error("解析结果与输入行数不符。");
        setRows(items.map((item, index) => ({
          ...item, line: lines[index].line, selected: !item.error && !item.duplicate
        })));
      } catch (error) {
        if (!cancelled) setParseError(error instanceof Error ? error.message : "链接解析失败。");
      } finally {
        if (!cancelled) setParsing(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [links, attempt]);

  function updateRow(line: number, changes: Partial<OfflineRow>) {
    setRows(current => current.map(row => row.line === line ? { ...row, ...changes } : row));
  }

  const valid = rows.filter(row => !row.error && !row.duplicate);
  const selected = valid.filter(row => row.selected);
  const duplicates = rows.filter(row => row.duplicate).length;
  const compatible = accounts.filter(account => {
    const protocols = supportedProtocols(account.offlineDownload);
    return selected.every(row => protocols.includes(row.protocol));
  });
  const account = accountId ? compatible.find(item => item.id === accountId) : compatible[0];
  const targetPath = mode === "download" && folder && folder.accountId === account?.id ? folder.path.trim() : "";
  const ready =
    account &&
    selected.length > 0 &&
    (mode !== "download" || targetPath.startsWith("/")) &&
    (mode !== "subscription" || (Boolean(subscriptionId) && !subscriptionLoading));

  async function submit() {
    if (!account || !ready || lastRequest.current.pending) return;
    const input = {
      mode, accountId: account.id, targetPath,
      subscriptionId: mode === "subscription" ? subscriptionId : undefined,
      duplicate: mode === "download" ? "skip" as const : duplicate,
      items: selected.map(row => inputItem(row, mode))
    };
    const body = JSON.stringify(input);
    if (body !== lastRequest.current.body) {
      // Self-hosted HTTP deployments may lack crypto.randomUUID.
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const id = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
      lastRequest.current = { body, id, pending: false };
    }
    lastRequest.current.pending = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      const result = await submitOffline({ ...input, requestId: lastRequest.current.id });
      toast.success(`已提交 ${selected.length} 条下载，请在任务中查看进度（#${result.id}）。`);
      onSubmitted();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "提交失败，请重试。");
    } finally {
      lastRequest.current.pending = false;
      setSubmitting(false);
    }
  }

  return (
    <DialogContent className="flex max-h-[90dvh] w-[min(760px,calc(100vw-24px))] flex-col p-4 sm:p-5">
      <DialogHeader>
        <DialogTitle>离线下载</DialogTitle>
        <DialogDescription>每行粘贴一条 ED2K 或磁力链接，自动识别并去重。</DialogDescription>
      </DialogHeader>
      <fieldset disabled={submitting} className="min-h-0 min-w-0 space-y-3 overflow-y-auto px-1 pb-1">
        <div className="flex rounded-panel border border-line p-1" role="group" aria-label="下载模式">
          {modes.map(item => (
            <Button key={item.id} size="sm" variant={mode === item.id ? "secondary" : "ghost"}
              className="flex-1 px-1" aria-pressed={mode === item.id} onClick={() => setMode(item.id)}>
              {item.label}
            </Button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="offline-account">网盘账号</Label>
            <Select value={account ? String(account.id) : ""} disabled={!accounts.length || submitting}
              onValueChange={value => setAccountId(Number(value))}>
              <SelectTrigger id="offline-account" className="[&>span]:truncate"><SelectValue placeholder="选择网盘账号" /></SelectTrigger>
              <SelectContent>
                {accounts.map(item => (
                  <SelectItem key={item.id} value={String(item.id)} disabled={!compatible.includes(item)}>
                    {item.displayName} · {item.cloudClientName} · {supportedProtocols(item.offlineDownload).map(protocol => protocolLabels[protocol]).join(" / ")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {mode === "download" ? (
            <OfflineFolder key={account?.id} accountId={account?.id} path={folder?.accountId === account?.id ? folder?.path ?? "" : ""}
              onChange={path => setFolder({ accountId: account?.id, path })} />
          ) : mode === "subscription" ? (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="offline-subscription">关联订阅</Label>
              <Select
                value={subscriptionKey}
                disabled={!subscriptionOptions.length || subscriptionLoading || submitting}
                onValueChange={value => void selectSubscription(value)}
              >
                <SelectTrigger id="offline-subscription">
                  <SelectValue placeholder={subscriptionOptions.length ? "选择关联订阅" : "暂无活跃订阅"} />
                </SelectTrigger>
                <SelectContent>
                  {subscriptionOptions.map(option => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.entry.title} · 第 {option.seasonNumber} 季
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {subscriptionError && <div role="alert" className="text-xs text-danger">{subscriptionError}</div>}
              {mode === "subscription" && subscriptionId && (
                <span className="text-[11px] text-ink-muted">按该订阅的缺集和入库规则处理。</span>
              )}
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="offline-duplicate">重复处理</Label>
              <Select value={duplicate} onValueChange={value => setDuplicate(value as OfflineDuplicate)} disabled={submitting}>
                <SelectTrigger id="offline-duplicate"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="skip">跳过</SelectItem>
                  <SelectItem value="keep">保留多个版本</SelectItem>
                  <SelectItem value="replace">替换已有版本</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        {mode === "library" && duplicate === "replace" && (
          <div className="text-xs text-warning">需在任务「待处理」中确认旧文件，新版本验证入库后才会删除。</div>
        )}
        {accountError && <div role="alert" className="text-xs text-danger">{accountError}</div>}
        {accounts.length > 0 && !account && (
          <div role="alert" className="text-xs text-danger">请改选支持所勾选协议的账号，或分批提交。</div>
        )}
        <Label className="sr-only" htmlFor="offline-links">下载链接</Label>
        <Textarea id="offline-links" className="min-h-20" rows={3} value={links} spellCheck={false}
          onChange={event => {
            setLinks(event.target.value);
            setRows([]);
            setParseError("");
            setParsing(Boolean(event.target.value.trim()));
          }} />
        {parseError && (
          <div role="alert" className="text-xs text-danger">
            {parseError}
            <Button variant="link" onClick={() => {
              setParsing(true);
              setParseError("");
              setAttempt(value => value + 1);
            }}>重试</Button>
          </div>
        )}
        <div aria-live="polite" className="text-xs text-ink-secondary">
          {parsing ? "正在识别…" : `已识别 ${valid.length} 条 · 重复 ${duplicates} 条`}
        </div>
        {rows.map(row => {
          if (row.duplicate) return null;
          if (row.error) return <div key={row.line} className="text-xs text-danger">第 {row.line} 行 · {row.error}</div>;
          return <OfflineRowEditor key={row.line} mode={mode} row={row} onChange={changes => updateRow(row.line, changes)} />;
        })}
      </fieldset>
      {submitError && <div role="alert" className="mt-2 text-xs text-danger">{submitError}</div>}
      <DialogFooter>
        <Button variant="primary" disabled={submitting || !ready} onClick={submit}>
          {submitting ? "提交中…" : `开始下载（${selected.length}）`}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
