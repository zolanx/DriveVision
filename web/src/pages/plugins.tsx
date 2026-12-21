import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { EllipsisVertical, LoaderCircle, Plus, RefreshCw } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

interface RepositoryRow {
  id: number;
  label: string;
  url: string;
  official: boolean;
  pluginCount: number;
  fetchedAt: string | null;
  error: string | null;
  plugins: Record<string, { name: string; version: string; release: boolean; description: string }>;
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

export default function PluginsPage() {
  const toast = useToast();
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [tab, setTab] = useState("builtin");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const builtinPlugins = plugins.filter((plugin) => plugin.source === "builtin");
  const installedPlugins = plugins.filter((plugin) => plugin.source !== "builtin");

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
        <TabsList>
          <TabsTrigger value="builtin">内置 {builtinPlugins.length}</TabsTrigger>
          <TabsTrigger value="installed">已安装 {installedPlugins.length}</TabsTrigger>
          <TabsTrigger value="market">插件市场 {repositories.length}</TabsTrigger>
        </TabsList>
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
          <div className="space-y-3">
            <form
              className="flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface p-3"
              onSubmit={async (event: FormEvent) => {
                event.preventDefault();
                try {
                  await addRepository(repositoryUrl);
                  setRepositoryUrl("");
                  toast.success("仓库已添加");
                  await load();
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "添加失败");
                }
              }}
            >
              <Input
                className="min-w-[220px] flex-1"
                value={repositoryUrl}
                onChange={(event) => setRepositoryUrl(event.target.value)}
                placeholder="https://github.com/owner/repo"
                aria-label="插件仓库地址"
              />
              <Button variant="primary" size="sm" type="submit">
                <Plus />
                添加仓库
              </Button>
            </form>
            {repositories.map((repository) => (
              <Card className="p-4" key={repository.id}>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="m-0 text-[15px] font-semibold">{repository.label}</h2>
                      {repository.official ? (
                        <span className="rounded-[4px] border border-accent/35 bg-accent/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-accent">
                          官方
                        </span>
                      ) : null}
                    </div>
                    <p className="mb-0 mt-1 text-xs text-ink-muted">
                      {repository.pluginCount} 个插件 · 更新于 {formatDate(repository.fetchedAt)}
                      {repository.error ? ` · ${repository.error}` : ""}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await refreshRepository(repository.id);
                          await load();
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "刷新失败");
                        }
                      }}
                    >
                      <RefreshCw />
                      刷新
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        if (!confirm(`移除仓库 ${repository.label}？`)) return;
                        try {
                          await deleteRepository(repository.id);
                          await load();
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "移除失败");
                        }
                      }}
                    >
                      移除
                    </Button>
                  </div>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>插件</TableHead>
                      <TableHead>版本</TableHead>
                      <TableHead>说明</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {Object.entries(repository.plugins ?? {}).map(([pluginId, entry]) => (
                      <TableRow key={pluginId}>
                        <TableCell className="font-medium text-ink">
                          {entry.name}
                          <span className="font-normal text-ink-muted"> · {pluginId}</span>
                        </TableCell>
                        <TableCell className="font-mono tabular-nums">{entry.version}</TableCell>
                        <TableCell className="max-w-[320px] break-all">{entry.description}</TableCell>
                        <TableCell>
                          <RepositoryInstallButton
                            repositoryId={repository.id}
                            pluginId={pluginId}
                            name={entry.name}
                            release={entry.release}
                            onInstalled={load}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </section>
  );
}
