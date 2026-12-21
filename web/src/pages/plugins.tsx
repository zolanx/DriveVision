import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Blocks, EllipsisVertical, LoaderCircle, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import {
  addRepository,
  deleteRepository,
  installRepositoryPlugin,
  listPlugins,
  listRepositories,
  pluginInstallProgress,
  purgePlugin,
  refreshRepository,
  runPlugin,
  setPluginEnabled,
  uninstallPlugin,
  type PluginInstallProgress,
  type PluginRow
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

interface RepositoryPluginEntry {
  name: string;
  version: string;
  release: boolean;
  description: string;
  author?: string;
}

interface RepositoryRow {
  id: number;
  label: string;
  url: string;
  official: boolean;
  pluginCount: number;
  fetchedAt: string | null;
  error: string | null;
  plugins: Record<string, RepositoryPluginEntry>;
}

interface MarketPlugin extends RepositoryPluginEntry {
  id: string;
  repositoryId: number;
  official: boolean;
}

function PluginIcon({ pluginId, className }: { pluginId: string; className?: string }) {
  const [visible, setVisible] = useState(true);
  if (!visible) return null;
  return (
    <img
      src={`/api/plugins/${pluginId}/icon`}
      alt=""
      className={className}
      onError={() => setVisible(false)}
    />
  );
}

function sourceLabel(source: string) {
  if (source === "builtin") return "内置";
  if (source === "upload") return "上传";
  if (source === "repository" || source.startsWith("http")) return "仓库";
  return source;
}

const capabilityLabels: Record<string, string> = {
  "metadata-provider": "元数据源",
  "cloud-client": "网盘客户端",
  "notification-channel": "通知",
  task: "订阅",
  service: "服务"
};

function pluginTypeLabel(plugin: PluginRow) {
  const capability = plugin.manifest.capabilities?.[0];
  if (capability) return capabilityLabels[capability] ?? capability;
  if (plugin.source === "builtin") return "内置";
  return sourceLabel(plugin.source);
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

function PluginCard({ plugin, onChanged }: { plugin: PluginRow; onChanged: () => Promise<void> }) {
  const toast = useToast();
  return (
    <Card className="flex h-[150px] min-w-0 max-w-[350px] flex-col overflow-hidden transition-colors hover:border-line-strong">
      <div className="flex min-w-0 flex-1 gap-3 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn("size-2 shrink-0 rounded-full", statusDotClass(plugin))}
              title={statusLabel(plugin)}
            />
            <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">
              {plugin.manifest.name}
            </h2>
            <span className="shrink-0 rounded-full border border-line bg-surface-raised px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-muted">
              v{plugin.version}
            </span>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <p className="mb-0 line-clamp-2 min-w-0 text-xs leading-4 text-ink-muted">
              {plugin.manifest.description || "没有描述。"}
            </p>
            <PluginIcon pluginId={plugin.id} className="size-10 shrink-0 rounded-[10px] object-cover" />
          </div>
        </div>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line bg-surface-inset/50 px-3">
        {plugin.source === "builtin" ? (
          <img src="/favicon.svg" alt="" className="size-5 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-raised text-[10px] font-semibold text-ink-muted">
            {(plugin.manifest.author || plugin.id).slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">
          {plugin.manifest.author || plugin.id}
        </span>
        <span className="shrink-0 text-xs text-ink-muted">{pluginTypeLabel(plugin)}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0 border-transparent bg-transparent"
              aria-label={`${plugin.manifest.name} 操作`}
            >
              <EllipsisVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {plugin.manifest.activation === "toggle" ? (
              <DropdownMenuItem
                onSelect={async () => {
                  try {
                    await setPluginEnabled(plugin.id, !plugin.enabled);
                    await onChanged();
                  } catch (caught) {
                    toast.error(caught instanceof Error ? caught.message : "切换失败");
                  }
                }}
              >
                {plugin.enabled ? "禁用" : "启用"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={async () => {
                try {
                  const result = await runPlugin(plugin.id);
                  toast.success(`插件返回：${result.result}`);
                  await onChanged();
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "运行失败");
                }
              }}
            >
              运行
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to={`/plugins/${plugin.id}`}>管理</Link>
            </DropdownMenuItem>
            {plugin.manifest.ui?.entry ? (
              <DropdownMenuItem asChild>
                <Link to={`/plugins/${plugin.id}/view`}>打开界面</Link>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={async () => {
                if (!confirm("清理插件数据？")) return;
                try {
                  await purgePlugin(plugin.id);
                  toast.success("插件数据已清理");
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "清理失败");
                }
              }}
            >
              清理数据
            </DropdownMenuItem>
            {plugin.source !== "builtin" ? (
              <DropdownMenuItem
                className="text-danger focus:text-danger"
                onSelect={async () => {
                  const retain = confirm("卸载时保留数据？点击“确定”保留，点击“取消”同时清除数据。");
                  try {
                    await uninstallPlugin(plugin.id, retain);
                    toast.success("插件已卸载");
                    await onChanged();
                  } catch (caught) {
                    toast.error(caught instanceof Error ? caught.message : "卸载失败");
                  }
                }}
              >
                卸载
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
}

function RepositorySettingsDialog({
  open,
  onOpenChange,
  repositories,
  onChanged
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: RepositoryRow[];
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const url = repositoryUrl.trim();
    if (!url) {
      toast.error("请输入仓库地址。");
      return;
    }
    setPendingAction("add");
    try {
      await addRepository(url);
      setRepositoryUrl("");
      toast.success("仓库已添加");
      await onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "添加失败");
    } finally {
      setPendingAction(null);
    }
  };

  const refresh = async (repository: RepositoryRow) => {
    setPendingAction(`refresh-${repository.id}`);
    try {
      await refreshRepository(repository.id);
      await onChanged();
      toast.success(`已刷新 ${repository.label}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "刷新失败");
    } finally {
      setPendingAction(null);
    }
  };

  const remove = async (repository: RepositoryRow) => {
    if (!confirm(`删除仓库 ${repository.label}？`)) return;
    setPendingAction(`delete-${repository.id}`);
    try {
      await deleteRepository(repository.id);
      await onChanged();
      toast.success("仓库已删除");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "删除失败");
    } finally {
      setPendingAction(null);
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
          <DialogDescription>管理插件市场使用的 GitHub 仓库地址。</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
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
                  const refreshing = pendingAction === `refresh-${repository.id}`;
                  const deleting = pendingAction === `delete-${repository.id}`;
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
                        <p className="mb-0 mt-1 text-[11px] text-ink-muted">
                          {repository.pluginCount} 个插件 · 更新于 {formatDate(repository.fetchedAt)}
                          {repository.error ? ` · ${repository.error}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          title="刷新仓库"
                          aria-label={`刷新 ${repository.label}`}
                          disabled={pendingAction !== null}
                          onClick={() => void refresh(repository)}
                        >
                          {refreshing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-danger hover:bg-danger/10 hover:text-danger"
                          title="删除仓库"
                          aria-label={`删除 ${repository.label}`}
                          disabled={pendingAction !== null}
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
                disabled={pendingAction !== null}
              />
              <Button variant="primary" size="sm" type="submit" disabled={pendingAction !== null}>
                {pendingAction === "add" ? <LoaderCircle className="animate-spin" /> : <Plus />}
                添加
              </Button>
            </div>
            <p className="mb-0 mt-1.5 text-[11px] text-ink-muted">填写 GitHub 仓库地址，添加后会立即刷新插件列表。</p>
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

export default function PluginsPage() {
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [repositoryDialogOpen, setRepositoryDialogOpen] = useState(false);
  const [tab, setTab] = useState("builtin");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const builtinPlugins = plugins.filter((plugin) => plugin.source === "builtin");
  const installedPlugins = plugins.filter((plugin) => plugin.source !== "builtin");
  const installedPluginIds = new Set(plugins.map((plugin) => plugin.id));
  const marketPlugins = collectMarketPlugins(repositories, installedPluginIds);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [pluginRows, repositoryRows] = await Promise.all([listPlugins(), listRepositories()]);
      setPlugins(pluginRows);
      setRepositories((repositoryRows.repositories ?? []) as unknown as RepositoryRow[]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <section>
      <ErrorBox message={error} />
      <Tabs value={tab} onValueChange={setTab}>
        <div className="sticky top-14 z-20 flex flex-wrap items-center justify-between gap-2">
          <TabsList className="w-fit max-w-full">
            <TabsTrigger value="builtin">内置 {builtinPlugins.length}</TabsTrigger>
            <TabsTrigger value="installed">已安装 {installedPlugins.length}</TabsTrigger>
            <TabsTrigger value="market">插件市场 {marketPlugins.length}</TabsTrigger>
          </TabsList>
          <Button size="sm" className="ml-auto" onClick={() => setRepositoryDialogOpen(true)}>
            <Settings2 />
            仓库设置
          </Button>
        </div>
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
                <PluginCard key={plugin.id} plugin={plugin} onChanged={load} />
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
                <PluginCard key={plugin.id} plugin={plugin} onChanged={load} />
              ))}
            </div>
          )}
        </TabsContent>
        <TabsContent value="market">
          {loading ? (
            <Loading />
          ) : marketPlugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              {repositories.length === 0
                ? "还没有添加插件仓库。点击右上角“仓库设置”添加仓库。"
                : "插件市场暂无可安装插件。"}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
              {marketPlugins.map((plugin) => (
                <MarketPluginCard key={plugin.id} plugin={plugin} onInstalled={load} />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
      <RepositorySettingsDialog
        open={repositoryDialogOpen}
        onOpenChange={setRepositoryDialogOpen}
        repositories={repositories}
        onChanged={load}
      />
    </section>
  );
}
