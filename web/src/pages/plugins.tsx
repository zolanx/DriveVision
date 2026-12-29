import { FormEvent, useEffect, useRef, useState } from "react";
import {
  Blocks,
  Copy,
  EllipsisVertical,
  ExternalLink,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings2,
  Trash2
} from "lucide-react";
import {
  addRepository,
  deleteRepository,
  fetchRepositoryPlugins,
  installRepositoryPlugin,
  listPlugins,
  listRepositories,
  openExternalUrl,
  pluginInstallProgress,
  pluginReadme,
  pluginRpc,
  purgePlugin,
  resetPluginConfig,
  runPlugin,
  saveMarketSettings,
  setPluginEnabled,
  uninstallPlugin,
  type PluginInstallProgress,
  type PluginRow,
  type RepositoryPluginEntry,
  type RepositoryRow
} from "../api";
import { ErrorBox, Loading, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginSettingsDialog } from "@/components/plugin-settings-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

interface MarketPlugin extends RepositoryPluginEntry {
  id: string;
  repositoryId: number;
  official: boolean;
}

const pluginTypeLabels: Record<string, string> = {
  "metadata-provider": "元数据源",
  "cloud-client": "网盘客户端",
  "notification-channel": "通知",
  task: "任务",
  subscription: "订阅",
  "resource-source": "资源来源",
  service: "服务"
};

function pluginTypeLabel(plugin: PluginRow) {
  const type = plugin.manifest.type;
  if (!type) return "";
  return pluginTypeLabels[type] ?? type;
}

function statusLabel(plugin: PluginRow) {
  if (plugin.lastRunStatus === "error") return "运行异常";
  if (!plugin.enabled) return "已禁用";
  return "已启用";
}

function statusDotClass(plugin: PluginRow) {
  if (!plugin.enabled) return "border border-ink-muted";
  if (plugin.lastRunStatus === "error") return "bg-danger";
  return "bg-success";
}

const installStageLabels: Record<PluginInstallProgress["stage"], string> = {
  downloading: "下载中",
  validating: "校验中",
  installing: "解压中",
  initializing: "初始化中",
  completed: "安装完成",
  failed: "安装失败"
};

function RepositoryInstallButton({
  repositoryId,
  pluginId,
  name,
  release,
  onInstalled
}: {
  repositoryId: number;
  pluginId: string;
  name: string;
  release: boolean;
  onInstalled: () => Promise<void>;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<PluginInstallProgress | null>(null);
  const stopped = useRef(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const wait = (delay: number) =>
    new Promise<void>((resolve) => {
      timer.current = window.setTimeout(resolve, delay);
    });

  const install = async () => {
    setPending(true);
    setProgress({
      id: "",
      repositoryId,
      pluginId,
      name,
      stage: "downloading",
      status: "running",
      message: "正在下载插件包…",
      updatedAt: ""
    });
    try {
      let current = await installRepositoryPlugin(repositoryId, pluginId);
      setProgress(current);
      while (!stopped.current && current.status === "running") {
        await wait(350);
        if (stopped.current) return;
        current = await pluginInstallProgress(current.id);
        setProgress(current);
      }
      if (stopped.current) return;
      if (current.status === "failed") {
        toast.error(current.error || "安装失败");
        return;
      }
      toast.success(`已安装 ${name}`);
      await onInstalled();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "安装失败");
    } finally {
      if (!stopped.current) setPending(false);
    }
  };

  return (
    <Button size="sm" disabled={!release || pending} onClick={() => void install()}>
      {pending ? <LoaderCircle className="animate-spin" /> : null}
      {pending && progress ? installStageLabels[progress.stage] : "安装"}
    </Button>
  );
}

function MarketPluginCard({ plugin, onInstalled }: { plugin: MarketPlugin; onInstalled: () => Promise<void> }) {
  return (
    <Card className="flex h-[150px] min-w-0 max-w-[350px] flex-col overflow-hidden transition-colors hover:border-line-strong">
      <div className="flex min-w-0 flex-1 gap-3 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid size-5 shrink-0 place-items-center rounded-control bg-surface-raised text-ink-muted">
              <Blocks className="size-3" />
            </span>
            <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">{plugin.name}</h2>
            <span className="shrink-0 rounded-full border border-line bg-surface-raised px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-muted">
              v{plugin.version}
            </span>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <p className="mb-0 line-clamp-2 min-w-0 text-xs leading-4 text-ink-muted">
              {plugin.description || "没有描述。"}
            </p>
            <span className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-surface-raised text-sm font-semibold text-ink-muted">
              {(plugin.author || plugin.name).slice(0, 1).toUpperCase()}
            </span>
          </div>
        </div>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line bg-surface-inset/50 px-3">
        <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">{plugin.author || "未知作者"}</span>
        <span className="shrink-0 text-[11px] text-ink-muted">
          {plugin.release ? "市场插件" : "未发布"}
        </span>
        <RepositoryInstallButton
          repositoryId={plugin.repositoryId}
          pluginId={plugin.id}
          name={plugin.name}
          release={plugin.release}
          onInstalled={onInstalled}
        />
      </div>
    </Card>
  );
}

const OFFICIAL_REPOSITORY_URL = "https://github.com/zolanx/DriveVision-Plugins";

function normalizeRepositoryURL(value: string) {
  return value.trim().replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
}

function isOfficialSource(source: string) {
  return normalizeRepositoryURL(source) === normalizeRepositoryURL(OFFICIAL_REPOSITORY_URL);
}

function repositoryLabel(source: string) {
  try {
    const url = new URL(source);
    const segments = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (segments.length >= 2) {
      return `${segments[0]}/${segments[1].replace(/\.git$/i, "")}`;
    }
  } catch {
    // fall through to raw source
  }
  return source;
}

function pluginDataSource(plugin: PluginRow) {
  const entry = (plugin.manifest.ui?.entry ?? "ui/index.html").replace(/^ui\//, "");
  return `/api/plugins/${encodeURIComponent(plugin.id)}/ui/${entry}`;
}

function PluginAboutDialog({
  plugin,
  open,
  onOpenChange
}: {
  plugin: PluginRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const source = plugin.source === "builtin" ? "内置" : plugin.source === "upload" ? "上传安装" : "仓库";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(420px,calc(100vw-32px))]">
        <DialogHeader className="sr-only">
          <DialogTitle>{plugin.manifest.name} 关于</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center pt-2 text-center">
          <PluginIcon
            pluginId={plugin.id}
            fallback={plugin.manifest.name}
            className="size-16 shrink-0 rounded-full object-cover text-xl"
          />
          <h2 className="mb-0 mt-3 text-lg font-semibold">{plugin.manifest.name}</h2>
          <p className="mb-0 mt-1 text-[13px] leading-relaxed text-ink-muted">
            {plugin.manifest.description || "没有描述。"}
          </p>
          <dl className="m-0 mt-4 grid grid-cols-[56px_1fr] gap-x-3 gap-y-2 text-left text-[13px]">
            <dt className="text-ink-muted">版本</dt>
            <dd className="m-0 font-mono tabular-nums">v{plugin.version}</dd>
            <dt className="text-ink-muted">作者</dt>
            <dd className="m-0">{plugin.manifest.author || "未知作者"}</dd>
          </dl>
          <div className="mt-5 w-full rounded-panel border border-line bg-surface-inset p-3 text-left">
            <div className="text-[13px] font-semibold">来源</div>
            {plugin.source === "builtin" || plugin.source === "upload" ? (
              <p className="mb-0 mt-1 text-[13px] text-ink-muted">{source}</p>
            ) : (
              <>
                <p className="mb-0 mt-1 text-xs text-ink-muted">插件只会从已绑定仓库更新。</p>
                <div className="mt-2 flex items-center gap-2">
                  <span className="shrink-0 text-xs text-ink-muted">仓库</span>
                  {isOfficialSource(plugin.source) ? (
                    <span className="shrink-0 rounded-[4px] border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-accent">
                      官方
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    {repositoryLabel(plugin.source)}
                  </span>
                  <a
                    className="shrink-0 text-ink-muted hover:text-ink"
                    href={plugin.source}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="打开插件仓库"
                  >
                    <ExternalLink className="size-4" />
                  </a>
                </div>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PluginDataDialog({
  plugin,
  open,
  onOpenChange
}: {
  plugin: PluginRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef(false);
  const [frameError, setFrameError] = useState("");

  useEffect(() => {
    if (!open || !plugin.enabled) return;
    loadedRef.current = false;
    setFrameError("");
    const timer = window.setTimeout(() => {
      if (!loadedRef.current) setFrameError("插件界面加载超时。");
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [open, plugin.enabled, plugin.id]);

  useEffect(() => {
    if (!open || !plugin.enabled) return;
    const handler = async (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const payload = event.data as
        | { source?: string; id?: string; method?: string; params?: unknown }
        | null;
      if (!payload || payload.source !== "drivevision-plugin" || !payload.id || !payload.method) {
        return;
      }
      try {
        const result = await pluginRpc(plugin.id, payload.method, payload.params ?? {});
        frame.contentWindow?.postMessage(
          { source: "drivevision-host", id: payload.id, ok: true, result },
          "*"
        );
      } catch (caught) {
        frame.contentWindow?.postMessage(
          {
            source: "drivevision-host",
            id: payload.id,
            ok: false,
            error: caught instanceof Error ? caught.message : "插件调用失败"
          },
          "*"
        );
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [open, plugin.enabled, plugin.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(920px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>{plugin.manifest.name}</DialogTitle>
          <DialogDescription>查看数据</DialogDescription>
        </DialogHeader>
        {!plugin.enabled ? (
          <p className="m-0 py-10 text-center text-[13px] text-ink-muted">启用插件后才能查看数据。</p>
        ) : (
          <>
            <ErrorBox message={frameError} />
            <iframe
              ref={frameRef}
              className="h-[min(70vh,640px)] w-full rounded-panel border border-line bg-white"
              title={`${plugin.manifest.name} 数据`}
              src={pluginDataSource(plugin)}
              sandbox="allow-scripts"
              onLoad={() => {
                loadedRef.current = true;
                setFrameError("");
              }}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PluginReadmeDialog({
  plugin,
  open,
  onOpenChange
}: {
  plugin: PluginRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [markdown, setMarkdown] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    pluginReadme(plugin.id)
      .then((value) => {
        if (!cancelled) setMarkdown(value.markdown ?? "");
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, plugin.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] w-[min(760px,calc(100vw-32px))] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{plugin.manifest.name} 使用说明</DialogTitle>
        </DialogHeader>
        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorBox message={error} />
        ) : markdown ? (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink-secondary">
            {markdown}
          </pre>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">未提供使用说明。</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PluginHomepageDialog({
  plugin,
  open,
  onOpenChange
}: {
  plugin: PluginRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const toast = useToast();
  const url = plugin.homepage ?? "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("地址已复制");
    } catch {
      toast.error("复制失败");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(520px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>{plugin.manifest.name} 项目主页</DialogTitle>
        </DialogHeader>
        <p className="mb-2 mt-0 break-all rounded-control border border-line bg-surface-inset px-3 py-2 font-mono text-xs text-ink-secondary">
          {url}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" onClick={() => void copy()}>
            <Copy />
            复制地址
          </Button>
          <Button size="sm" variant="primary" onClick={() => void openExternalUrl(url)}>
            <ExternalLink />
            打开主页
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PluginCard({ plugin, onChanged }: { plugin: PluginRow; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [dialog, setDialog] = useState<"about" | "data" | "settings" | "readme" | "homepage" | null>(
    null
  );
  const [confirmAction, setConfirmAction] = useState<"purge" | "reset" | "uninstall" | null>(null);
  const [purgeOnUninstall, setPurgeOnUninstall] = useState(false);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [running, setRunning] = useState(false);

  const manifest = plugin.manifest;
  const canToggle = plugin.source === "builtin" ? manifest.activation === "toggle" : true;
  const canData = manifest.dataView === true;
  const canSettings = (manifest.configFields?.length ?? 0) > 0;
  const canRun = manifest.capabilities?.includes("task") ?? false;
  const canReadme = plugin.hasReadme === true;
  const canHomepage = Boolean(plugin.homepage);
  const canPurge = manifest.purge === true;
  const canReset = manifest.reset === true;
  const canUninstall = plugin.source !== "builtin";
  const hasActions = canRun || canToggle;
  const hasUsage = canReadme || canHomepage;
  const hasDanger = canPurge || canReset || canUninstall;
  const clickable = canData || canSettings;

  const openCard = () => {
    if (canData) setDialog("data");
    else if (canSettings) setDialog("settings");
  };

  const toggle = async () => {
    try {
      await setPluginEnabled(plugin.id, !plugin.enabled);
      toast.success(plugin.enabled ? "插件已禁用" : "插件已启用");
      await onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "切换失败");
    }
  };

  const run = async () => {
    if (running) return;
    setRunning(true);
    toast.success("开始运行");
    try {
      const result = await runPlugin(plugin.id);
      toast.success(result.result ? `插件返回：${result.result}` : "运行完成");
      await onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "运行失败");
    } finally {
      setRunning(false);
    }
  };

  const confirm = async () => {
    if (!confirmAction) return;
    setPending(true);
    setActionError("");
    try {
      if (confirmAction === "purge") {
        await purgePlugin(plugin.id);
        toast.success("插件数据已清理");
      } else if (confirmAction === "reset") {
        await resetPluginConfig(plugin.id);
        toast.success("插件设置已重置");
      } else {
        await uninstallPlugin(plugin.id, !purgeOnUninstall);
        toast.success("插件已卸载");
      }
      setConfirmAction(null);
      setPurgeOnUninstall(false);
      await onChanged();
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Card
        className={cn(
          "flex h-[150px] min-w-0 max-w-[350px] flex-col overflow-hidden transition-colors hover:border-line-strong",
          clickable && "cursor-pointer"
        )}
        onClick={openCard}
      >
        <div className="flex min-w-0 flex-1 gap-3 px-3 py-2.5">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn("size-2 shrink-0 rounded-full", statusDotClass(plugin))}
                title={statusLabel(plugin)}
              />
              <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">
                {manifest.name}
              </h2>
              <span className="shrink-0 rounded-full border border-line bg-surface-raised px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-muted">
                v{plugin.version}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <p className="mb-0 line-clamp-2 min-w-0 text-xs leading-4 text-ink-muted">
                {manifest.description || "没有描述。"}
              </p>
              <PluginIcon
                pluginId={plugin.id}
                fallback={manifest.name}
                className="size-10 shrink-0 rounded-[10px] object-cover text-sm"
              />
            </div>
          </div>
        </div>
        <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line bg-surface-inset/50 px-3">
          {plugin.source === "builtin" ? (
            <img src="/favicon.svg" alt="" className="size-5 shrink-0 rounded-full object-cover" />
          ) : (
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-raised text-[10px] font-semibold text-ink-muted">
              {(manifest.author || plugin.id).slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">
            {manifest.author || plugin.id}
          </span>
          <span className="shrink-0 text-xs text-ink-muted">{pluginTypeLabel(plugin)}</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="grid size-7 shrink-0 place-items-center rounded-control text-ink-muted transition-colors hover:text-ink focus-visible:text-ink focus-visible:outline-none"
                aria-label={`${manifest.name} 操作`}
                onClick={(event) => event.stopPropagation()}
              >
                <EllipsisVertical className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-44"
              onClick={(event) => event.stopPropagation()}
            >
              <DropdownMenuItem onSelect={() => setDialog("about")}>关于</DropdownMenuItem>
              {canData ? (
                <DropdownMenuItem onSelect={() => setDialog("data")}>查看数据</DropdownMenuItem>
              ) : null}
              {canSettings ? (
                <DropdownMenuItem onSelect={() => setDialog("settings")}>设置</DropdownMenuItem>
              ) : null}
              {hasActions ? (
                <>
                  <DropdownMenuSeparator />
                  {canRun ? (
                    <DropdownMenuItem disabled={running} onSelect={() => void run()}>
                      {running ? "运行中…" : "运行一次"}
                    </DropdownMenuItem>
                  ) : null}
                  {canToggle ? (
                    <DropdownMenuItem onSelect={() => void toggle()}>
                      {plugin.enabled ? "禁用" : "启用"}
                    </DropdownMenuItem>
                  ) : null}
                </>
              ) : null}
              {hasUsage ? (
                <>
                  <DropdownMenuSeparator />
                  {canReadme ? (
                    <DropdownMenuItem onSelect={() => setDialog("readme")}>使用说明</DropdownMenuItem>
                  ) : null}
                  {canHomepage ? (
                    <DropdownMenuItem onSelect={() => setDialog("homepage")}>项目主页</DropdownMenuItem>
                  ) : null}
                </>
              ) : null}
              {hasDanger ? (
                <>
                  <DropdownMenuSeparator />
                  {canPurge ? (
                    <DropdownMenuItem onSelect={() => setConfirmAction("purge")}>清理数据</DropdownMenuItem>
                  ) : null}
                  {canReset ? (
                    <DropdownMenuItem onSelect={() => setConfirmAction("reset")}>重置</DropdownMenuItem>
                  ) : null}
                  {canUninstall ? (
                    <DropdownMenuItem
                      className="text-danger focus:text-danger"
                      onSelect={() => {
                        setPurgeOnUninstall(false);
                        setConfirmAction("uninstall");
                      }}
                    >
                      卸载
                    </DropdownMenuItem>
                  ) : null}
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Card>
      <PluginAboutDialog
        plugin={plugin}
        open={dialog === "about"}
        onOpenChange={(open) => setDialog(open ? "about" : null)}
      />
      <PluginDataDialog
        plugin={plugin}
        open={dialog === "data"}
        onOpenChange={(open) => setDialog(open ? "data" : null)}
      />
      <PluginSettingsDialog
        plugin={plugin}
        open={dialog === "settings"}
        onOpenChange={(open) => setDialog(open ? "settings" : null)}
        onSaved={onChanged}
      />
      <PluginReadmeDialog
        plugin={plugin}
        open={dialog === "readme"}
        onOpenChange={(open) => setDialog(open ? "readme" : null)}
      />
      <PluginHomepageDialog
        plugin={plugin}
        open={dialog === "homepage"}
        onOpenChange={(open) => setDialog(open ? "homepage" : null)}
      />
      <ConfirmDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmAction(null);
            setActionError("");
          }
        }}
        title={
          confirmAction === "purge"
            ? "清理数据"
            : confirmAction === "reset"
              ? "重置设置"
              : "卸载插件"
        }
        description={
          confirmAction === "purge"
            ? `将清除 ${manifest.name} 产生的全部插件数据，设置和密钥保留。`
            : confirmAction === "reset"
              ? `将把 ${manifest.name} 的设置恢复为默认值并清除已保存的密钥，插件数据保留。`
              : `确定卸载 ${manifest.name}？`
        }
        confirmLabel={
          confirmAction === "purge" ? "清理数据" : confirmAction === "reset" ? "重置" : "卸载"
        }
        destructive
        pending={pending}
        error={actionError}
        onConfirm={() => void confirm()}
      >
        {confirmAction === "uninstall" ? (
          <label className="flex items-center gap-2 text-[13px] text-ink-secondary">
            <input
              type="checkbox"
              checked={purgeOnUninstall}
              onChange={(event) => setPurgeOnUninstall(event.target.checked)}
            />
            同时清除插件数据和设置
          </label>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function RepositorySettingsDialog({
  open,
  onOpenChange,
  repositories,
  cacheTTLHours,
  fetchingRepositoryIds,
  onAdd,
  onDelete,
  onSaveCacheTTL
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: RepositoryRow[];
  cacheTTLHours: number;
  fetchingRepositoryIds: Set<number>;
  onAdd: (url: string) => Promise<void>;
  onDelete: (repository: RepositoryRow) => Promise<void>;
  onSaveCacheTTL: (hours: number) => Promise<void>;
}) {
  const toast = useToast();
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [cacheHours, setCacheHours] = useState(String(cacheTTLHours));
  const [adding, setAdding] = useState(false);
  const [savingCache, setSavingCache] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => {
    if (open) setCacheHours(String(cacheTTLHours));
  }, [open, cacheTTLHours]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const url = repositoryUrl.trim();
    if (!url) {
      toast.error("请输入仓库地址。");
      return;
    }
    setAdding(true);
    try {
      await onAdd(url);
      setRepositoryUrl("");
      toast.success("仓库已添加，正在获取插件列表");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "添加失败");
    } finally {
      setAdding(false);
    }
  };

  const remove = async (repository: RepositoryRow) => {
    if (!confirm(`删除仓库 ${repository.label}？`)) return;
    setDeletingId(repository.id);
    try {
      await onDelete(repository);
      toast.success("仓库已删除");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  };

  const saveCache = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = cacheHours.trim();
    if (!/^\d+$/.test(trimmed)) {
      toast.error("缓存有效期必须是 0 到 24 之间的整数小时。");
      return;
    }
    const hours = Number(trimmed);
    if (!Number.isInteger(hours) || hours < 0 || hours > 24) {
      toast.error("缓存有效期必须是 0 到 24 之间的整数小时。");
      return;
    }
    setSavingCache(true);
    try {
      await onSaveCacheTTL(hours);
      toast.success("市场缓存设置已保存");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setSavingCache(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setRepositoryUrl("");
      }}
    >
      <DialogContent className="max-h-[85vh] w-[min(640px,calc(100vw-32px))] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>仓库设置</DialogTitle>
          <DialogDescription>管理插件市场使用的 GitHub 仓库地址和缓存有效期。</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <form className="rounded-panel border border-line bg-surface-inset p-3" onSubmit={saveCache}>
            <Label htmlFor="plugin-market-cache-hours">市场缓存有效期（小时）</Label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Input
                id="plugin-market-cache-hours"
                type="number"
                min={0}
                max={24}
                step={1}
                className="w-28"
                value={cacheHours}
                onChange={(event) => setCacheHours(event.target.value)}
                disabled={savingCache}
              />
              <Button size="sm" variant="primary" type="submit" disabled={savingCache}>
                {savingCache ? <LoaderCircle className="animate-spin" /> : null}
                保存
              </Button>
            </div>
            <p className="mb-0 mt-1.5 text-[11px] text-ink-muted">
              默认 1 小时，可设置 0–24 小时；0 表示不缓存，进入市场或安装时重新获取。
            </p>
          </form>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="m-0 text-[13px] font-semibold">已添加的仓库</h3>
              <span className="text-[11px] text-ink-muted">{repositories.length} 个</span>
            </div>
            {repositories.length === 0 ? (
              <div className="flex min-h-20 items-center rounded-panel border border-dashed border-line-strong bg-surface-inset px-4 text-[13px] text-ink-muted">
                还没有添加插件仓库。
              </div>
            ) : (
              <div className="space-y-2">
                {repositories.map((repository) => {
                  const fetching = fetchingRepositoryIds.has(repository.id);
                  const deleting = deletingId === repository.id;
                  return (
                    <div
                      className="flex items-start gap-3 rounded-control border border-line bg-surface-inset p-3"
                      key={repository.id}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-[13px]">{repository.label}</strong>
                          {repository.official ? (
                            <span className="rounded-[4px] border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-accent">
                              官方
                            </span>
                          ) : null}
                        </div>
                        <p className="mb-0 mt-1 break-all text-[11px] text-ink-muted">{repository.url}</p>
                        {fetching ? (
                          <p className="mb-0 mt-1 flex items-center gap-1 text-[11px] text-accent">
                            <LoaderCircle className="size-3 animate-spin" />
                            获取中…
                          </p>
                        ) : repository.error ? (
                          <p className="mb-0 mt-1 break-words text-[11px] text-danger">
                            获取失败：{repository.error}
                          </p>
                        ) : (
                          <p className="mb-0 mt-1 text-[11px] text-ink-muted">
                            {repository.pluginCount} 个插件 · 更新于 {formatDate(repository.fetchedAt)}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-danger hover:bg-danger/10 hover:text-danger"
                          title="删除仓库"
                          aria-label={`删除 ${repository.label}`}
                          disabled={deleting}
                          onClick={() => void remove(repository)}
                        >
                          {deleting ? <LoaderCircle className="animate-spin" /> : <Trash2 />}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <form className="rounded-panel border border-line bg-surface-inset p-3" onSubmit={add}>
            <Label htmlFor="plugin-repository-url">添加仓库</Label>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <Input
                id="plugin-repository-url"
                className="min-w-[220px] flex-1"
                value={repositoryUrl}
                onChange={(event) => setRepositoryUrl(event.target.value)}
                placeholder="https://github.com/owner/repo"
                aria-label="插件仓库地址"
                disabled={adding}
              />
              <Button variant="primary" size="sm" type="submit" disabled={adding}>
                {adding ? <LoaderCircle className="animate-spin" /> : <Plus />}
                添加
              </Button>
            </div>
            <p className="mb-0 mt-1.5 text-[11px] text-ink-muted">
              填写 GitHub 仓库地址，添加后会立即保存并在后台获取插件列表。
            </p>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function collectMarketPlugins(repositories: RepositoryRow[], installedPluginIds: Set<string>) {
  const plugins = new Map<string, MarketPlugin>();
  for (const repository of repositories) {
    for (const [pluginId, entry] of Object.entries(repository.plugins ?? {})) {
      if (installedPluginIds.has(pluginId)) continue;
      const existing = plugins.get(pluginId);
      if (existing?.official && !repository.official) continue;
      plugins.set(pluginId, {
        ...entry,
        id: pluginId,
        repositoryId: repository.id,
        official: repository.official
      });
    }
  }
  return Array.from(plugins.values());
}

function isRepositoryCacheValid(repository: RepositoryRow, ttlHours: number, now = Date.now()) {
  if (!Number.isFinite(ttlHours) || ttlHours <= 0 || !repository.fetchedAt || repository.persisted === false) return false;
  const fetchedAt = Date.parse(repository.fetchedAt);
  if (Number.isNaN(fetchedAt)) return false;
  return now - fetchedAt < ttlHours * 60 * 60 * 1000;
}

const REPOSITORY_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

function isRepositoryCoolingDown(repository: RepositoryRow, now = Date.now()) {
  if (!repository.failedAt) return false;
  const failedAt = Date.parse(repository.failedAt);
  if (Number.isNaN(failedAt)) return false;
  return now - failedAt < REPOSITORY_FAILURE_COOLDOWN_MS;
}

export default function PluginsPage() {
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [repositoryDialogOpen, setRepositoryDialogOpen] = useState(false);
  const [tab, setTab] = useState("builtin");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [cacheTTLHours, setCacheTTLHours] = useState(1);
  const [fetchingRepositoryIds, setFetchingRepositoryIds] = useState<Set<number>>(new Set());
  const mountedRef = useRef(true);
  const repositoriesRef = useRef<RepositoryRow[]>([]);
  const repositoriesLoadedRef = useRef(false);
  const repositoriesLoadingRef = useRef<Promise<RepositoryRow[] | null> | null>(null);
  const cacheTTLRef = useRef(1);
  const tabRef = useRef("builtin");
  const fetchingRef = useRef<Set<number>>(new Set());
  const pendingReevaluateRef = useRef(false);
  const marketBatchActiveRef = useRef(false);
  const builtinPlugins = plugins.filter((plugin) => plugin.source === "builtin");
  const installedPlugins = plugins.filter((plugin) => plugin.source !== "builtin");
  const installedPluginIds = new Set(plugins.map((plugin) => plugin.id));
  const marketPlugins = collectMarketPlugins(repositories, installedPluginIds);
  const marketLoading = fetchingRepositoryIds.size > 0;
  const hasRepositoryFailure = repositories.some((repository) => Boolean(repository.error));

  const commitRepositories = (updater: (current: RepositoryRow[]) => RepositoryRow[]) => {
    const next = updater(repositoriesRef.current);
    repositoriesRef.current = next;
    if (mountedRef.current) setRepositories(next);
  };

  const setRepositoryFetching = (id: number, active: boolean) => {
    if (active) fetchingRef.current.add(id);
    else fetchingRef.current.delete(id);
    if (mountedRef.current) setFetchingRepositoryIds(new Set(fetchingRef.current));
  };

  async function loadPlugins(showLoading = true) {
    if (showLoading) {
      setLoading(true);
      setError("");
    }
    try {
      const pluginRows = await listPlugins();
      if (!mountedRef.current) return;
      setPlugins(pluginRows);
    } catch (caught) {
      if (mountedRef.current) {
        setError(caught instanceof Error ? caught.message : "加载失败");
      }
    } finally {
      if (showLoading && mountedRef.current) setLoading(false);
    }
  }

  async function loadRepositories(): Promise<RepositoryRow[] | null> {
    if (repositoriesLoadingRef.current) return repositoriesLoadingRef.current;
    const request = (async () => {
      try {
        const payload = await listRepositories();
        const rows = payload.repositories ?? [];
        const ttlHours = Number.isFinite(payload.cacheTTLHours) ? payload.cacheTTLHours : 1;
        repositoriesRef.current = rows;
        repositoriesLoadedRef.current = true;
        cacheTTLRef.current = ttlHours;
        if (mountedRef.current) {
          setRepositories(rows);
          setCacheTTLHours(ttlHours);
        }
        return rows;
      } catch (caught) {
        if (mountedRef.current) {
          setError(caught instanceof Error ? caught.message : "读取插件仓库失败");
        }
        return null;
      }
    })();
    repositoriesLoadingRef.current = request;
    try {
      return await request;
    } finally {
      if (repositoriesLoadingRef.current === request) repositoriesLoadingRef.current = null;
    }
  }

  function maybeApplyPendingTTL() {
    if (!pendingReevaluateRef.current || fetchingRef.current.size > 0) return;
    pendingReevaluateRef.current = false;
    reconcileCachesForTTL(cacheTTLRef.current);
  }

  async function fetchRepositories(ids: number[], refresh: boolean) {
    const targets = Array.from(new Set(ids)).filter((id) => !fetchingRef.current.has(id));
    if (targets.length === 0) return;
    targets.forEach((id) => setRepositoryFetching(id, true));
    await Promise.allSettled(
      targets.map(async (id) => {
        try {
          const fetched = await fetchRepositoryPlugins(id, refresh);
          if (!mountedRef.current) return;
          commitRepositories((current) =>
            current.map((repository) =>
              repository.id === id
                ? {
                    ...repository,
                    ...fetched,
                    plugins: fetched.plugins ?? {},
                    error: fetched.error ?? null,
                    failedAt: fetched.failedAt ?? null,
                    cached: undefined,
                    persisted: fetched.persisted ?? true
                  }
                : repository
            )
          );
        } catch (caught) {
          if (!mountedRef.current) return;
          const message = caught instanceof Error ? caught.message : "获取插件失败";
          commitRepositories((current) =>
            current.map((repository) =>
              repository.id === id
                ? {
                    ...repository,
                    plugins: {},
                    pluginCount: 0,
                    fetchedAt: null,
                    failedAt: new Date().toISOString(),
                    error: message,
                    persisted: false
                  }
                : repository
            )
          );
        } finally {
          setRepositoryFetching(id, false);
        }
      })
    );
  }

  async function runMarketBatch(ids: number[], refresh: boolean) {
    if (marketBatchActiveRef.current) return;
    marketBatchActiveRef.current = true;
    try {
      await fetchRepositories(ids, refresh);
    } finally {
      marketBatchActiveRef.current = false;
      if (mountedRef.current) maybeApplyPendingTTL();
    }
  }

  function reconcileCachesForTTL(ttl: number) {
    const now = Date.now();
    const invalidIds: number[] = [];
    commitRepositories((current) =>
      current.map((repository) => {
        if (isRepositoryCacheValid(repository, ttl, now)) return repository;
        if (!isRepositoryCoolingDown(repository, now)) invalidIds.push(repository.id);
        return { ...repository, plugins: {}, pluginCount: 0, fetchedAt: null };
      })
    );
    if (tabRef.current === "market" && invalidIds.length > 0) {
      void runMarketBatch(invalidIds, false);
    }
  }

  async function activateMarket() {
    if (!repositoriesLoadedRef.current) {
      const loaded = await loadRepositories();
      if (!loaded) return;
    }
    if (marketBatchActiveRef.current) return;
    reconcileCachesForTTL(cacheTTLRef.current);
  }

  async function manualRefreshMarket() {
    if (marketBatchActiveRef.current || fetchingRef.current.size > 0) return;
    if (!repositoriesLoadedRef.current) {
      const loaded = await loadRepositories();
      if (!loaded) return;
    }
    const ids = repositoriesRef.current.map((repository) => repository.id);
    if (ids.length === 0) return;
    commitRepositories((current) =>
      current.map((repository) => ({
        ...repository,
        plugins: {},
        pluginCount: 0,
        fetchedAt: null,
        failedAt: null,
        error: null,
        persisted: undefined
      }))
    );
    void runMarketBatch(ids, true);
  }

  async function addRepositoryFromSettings(url: string) {
    const added = await addRepository(url);
    commitRepositories((current) => [added, ...current.filter((repository) => repository.id !== added.id)]);
    void fetchRepositories([added.id], false).finally(() => {
      if (mountedRef.current) maybeApplyPendingTTL();
    });
  }

  async function deleteRepositoryFromSettings(repository: RepositoryRow) {
    await deleteRepository(repository.id);
    commitRepositories((current) => current.filter((row) => row.id !== repository.id));
  }

  async function saveMarketCacheTTL(hours: number) {
    await saveMarketSettings(hours);
    if (!mountedRef.current) return;
    cacheTTLRef.current = hours;
    setCacheTTLHours(hours);
    if (fetchingRef.current.size > 0) {
      pendingReevaluateRef.current = true;
      return;
    }
    reconcileCachesForTTL(hours);
  }

  useEffect(() => {
    mountedRef.current = true;
    void loadPlugins();
    void loadRepositories();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleTabChange = (next: string) => {
    setTab(next);
    tabRef.current = next;
    if (next === "market") void activateMarket();
  };

  return (
    <section>
      <Tabs value={tab} onValueChange={handleTabChange}>
        <div className="page-tabs flex flex-wrap items-center justify-between gap-2">
          <TabsList className="w-fit max-w-full flex-wrap">
            <TabsTrigger value="builtin">内置 {builtinPlugins.length}</TabsTrigger>
            <TabsTrigger value="installed">已安装 {installedPlugins.length}</TabsTrigger>
            <TabsTrigger
              value="market"
              onMouseDown={(event) => {
                if (!hasRepositoryFailure) return;
                const target = event.target as HTMLElement;
                if (!target.closest("[data-repository-failure-banner]")) return;
                event.preventDefault();
                event.stopPropagation();
                setRepositoryDialogOpen(true);
              }}
            >
              插件市场 {marketPlugins.length}
              {hasRepositoryFailure ? (
                <span
                  data-repository-failure-banner
                  title="查看获取失败的仓库"
                  className="text-[11px] font-normal text-danger hover:underline"
                >
                  有仓库获取插件失败
                </span>
              ) : null}
            </TabsTrigger>
          </TabsList>
          <div className="ml-auto flex items-center gap-2">
            {tab === "market" ? (
              <>
                {marketLoading ? (
                  <span className="text-[11px] text-ink-muted">市场加载中</span>
                ) : null}
                <Button size="sm" disabled={marketLoading} onClick={() => void manualRefreshMarket()}>
                  <RefreshCw />
                  刷新
                </Button>
              </>
            ) : null}
            <Button size="sm" onClick={() => setRepositoryDialogOpen(true)}>
              <Settings2 />
              仓库设置
            </Button>
          </div>
        </div>
        <ErrorBox message={error} />
        <TabsContent value="builtin">
          {loading ? (
            <Loading />
          ) : builtinPlugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              没有内置插件。
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
              {builtinPlugins.map((plugin) => (
                <PluginCard key={plugin.id} plugin={plugin} onChanged={() => loadPlugins(false)} />
              ))}
            </div>
          )}
        </TabsContent>
        <TabsContent value="installed">
          {loading ? (
            <Loading />
          ) : installedPlugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              还没有安装第三方插件。去插件市场安装。
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
              {installedPlugins.map((plugin) => (
                <PluginCard key={plugin.id} plugin={plugin} onChanged={() => loadPlugins(false)} />
              ))}
            </div>
          )}
        </TabsContent>
        <TabsContent value="market">
          {marketLoading && marketPlugins.length === 0 ? (
            <Loading />
          ) : marketPlugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              {repositories.length === 0
                ? "还没有添加插件仓库。点击右上角“仓库设置”添加仓库。"
                : hasRepositoryFailure
                  ? "获取插件失败。"
                  : "插件市场暂无可安装插件。"}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
              {marketPlugins.map((plugin) => (
                <MarketPluginCard
                  key={plugin.id}
                  plugin={plugin}
                  onInstalled={() => loadPlugins(false)}
                />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
      <RepositorySettingsDialog
        open={repositoryDialogOpen}
        onOpenChange={setRepositoryDialogOpen}
        repositories={repositories}
        cacheTTLHours={cacheTTLHours}
        fetchingRepositoryIds={fetchingRepositoryIds}
        onAdd={addRepositoryFromSettings}
        onDelete={deleteRepositoryFromSettings}
        onSaveCacheTTL={saveMarketCacheTTL}
      />
    </section>
  );
}
