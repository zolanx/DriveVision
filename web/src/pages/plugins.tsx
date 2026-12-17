import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, RefreshCw, Upload } from "lucide-react";
import {
  addRepository,
  deleteRepository,
  installPlugin,
  installRepositoryPlugin,
  listPlugins,
  listRepositories,
  purgePlugin,
  refreshRepository,
  runPlugin,
  setPluginEnabled,
  uninstallPlugin,
  type PluginRow
} from "../api";
import { ErrorBox, Loading, PageHeader, formatDate } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";

interface RepositoryRow {
  id: number;
  label: string;
  url: string;
  pluginCount: number;
  fetchedAt: string | null;
  error: string | null;
  plugins: Record<string, { name: string; version: string; release: boolean; description: string }>;
}

export default function PluginsPage() {
  const toast = useToast();
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [tab, setTab] = useState("installed");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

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

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy("upload");
    setError("");
    try {
      await installPlugin(file);
      toast.success("插件已安装");
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "安装失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <section>
      <PageHeader
        title="插件"
        description="内置插件由 Go 宿主运行；第三方 WASM 插件包通过沙箱托管界面与数据。"
        actions={
          <Button asChild variant="primary" size="sm">
            <label className="cursor-pointer">
              <Upload />
              {busy === "upload" ? "安装中…" : "安装本地插件"}
              <input type="file" accept=".zip" hidden onChange={(event) => upload(event.target.files?.[0])} />
            </label>
          </Button>
        }
      />
      <ErrorBox message={error} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="installed">已安装 {plugins.length}</TabsTrigger>
          <TabsTrigger value="repositories">插件仓库 {repositories.length}</TabsTrigger>
        </TabsList>
        <TabsContent value="installed">
          {loading ? (
            <Loading />
          ) : plugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              还没有插件。上传 manifest.json、plugin.wasm 和 ui/ 组成的 zip 包。
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {plugins.map((plugin) => (
                <Card key={plugin.id} className="flex min-w-0 flex-col p-4">
                  <div className="flex items-start gap-3">
                    <div className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-raised">
                      <img
                        src={`/api/plugins/${plugin.id}/icon`}
                        alt=""
                        className="size-full object-cover"
                        onError={(event) => (event.currentTarget.style.display = "none")}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`size-2 rounded-full ${plugin.enabled ? "bg-success" : "border border-ink-muted"}`} />
                        <h2 className="m-0 truncate text-[14px] font-semibold">{plugin.manifest.name}</h2>
                        <span className="ml-auto shrink-0 font-mono text-[11px] text-ink-muted">v{plugin.version}</span>
                      </div>
                      <p className="mb-0 mt-1 line-clamp-2 text-xs text-ink-muted">
                        {plugin.manifest.description || "没有描述。"}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Badge>{plugin.source === "builtin" ? "内置" : plugin.source}</Badge>
                    {(plugin.manifest.capabilities ?? []).slice(0, 3).map((capability) => (
                      <Badge key={capability}>{capability}</Badge>
                    ))}
                  </div>
                  <p className="mb-0 mt-2 text-[11px] text-ink-muted">
                    {plugin.id} · 安装于 {formatDate(plugin.installedAt)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line pt-3">
                    {plugin.manifest.activation === "toggle" ? (
                      <Button
                        size="sm"
                        onClick={async () => {
                          try {
                            await setPluginEnabled(plugin.id, !plugin.enabled);
                            await load();
                          } catch (caught) {
                            toast.error(caught instanceof Error ? caught.message : "切换失败");
                          }
                        }}
                      >
                        {plugin.enabled ? "禁用" : "启用"}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          const result = await runPlugin(plugin.id);
                          toast.success(`插件返回：${result.result}`);
                          await load();
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "运行失败");
                        }
                      }}
                    >
                      运行
                    </Button>
                    <Button asChild size="sm">
                      <Link to={`/plugins/${plugin.id}`}>管理</Link>
                    </Button>
                    {plugin.manifest.ui?.entry ? (
                      <Button asChild size="sm">
                        <Link to={`/plugins/${plugin.id}/view`}>打开界面</Link>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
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
                    </Button>
                    {plugin.source !== "builtin" ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={async () => {
                          const retain = confirm("卸载时保留数据？点击“确定”保留，点击“取消”同时清除数据。");
                          try {
                            await uninstallPlugin(plugin.id, retain);
                            toast.success("插件已卸载");
                            await load();
                          } catch (caught) {
                            toast.error(caught instanceof Error ? caught.message : "卸载失败");
                          }
                        }}
                      >
                        卸载
                      </Button>
                    ) : null}
                  </div>
                  {plugin.lastRunStatus ? (
                    <p className="mb-0 mt-2 text-[11px] text-ink-muted">
                      上次运行：{plugin.lastRunStatus} · {plugin.lastRunMessage ?? ""}
                    </p>
                  ) : null}
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
        <TabsContent value="repositories">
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
                    <h2 className="m-0 text-[15px] font-semibold">{repository.label}</h2>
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
                          <Button
                            size="sm"
                            disabled={!entry.release}
                            onClick={async () => {
                              try {
                                await installRepositoryPlugin(repository.id, pluginId);
                                toast.success(`已安装 ${entry.name}`);
                                await load();
                              } catch (caught) {
                                toast.error(caught instanceof Error ? caught.message : "安装失败");
                              }
                            }}
                          >
                            安装
                          </Button>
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
