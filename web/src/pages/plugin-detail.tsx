import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import {
  exportPluginData,
  getPlugin,
  importPluginData,
  pluginData,
  pluginReadme,
  purgePlugin,
  runPlugin,
  savePluginConfig,
  setPluginEnabled,
  type PluginRow
} from "../api";
import { ErrorBox, Loading, PageHeader, StatusBadge, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";

export default function PluginDetailPage() {
  const toast = useToast();
  const { id = "" } = useParams();
  const [plugin, setPlugin] = useState<PluginRow | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [data, setData] = useState<Awaited<ReturnType<typeof pluginData>> | null>(null);
  const [readme, setReadme] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const importInput = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [pluginValue, dataValue, readmeValue] = await Promise.all([
        getPlugin(id),
        pluginData(id).catch(() => null),
        pluginReadme(id).catch(() => ({ markdown: "" }))
      ]);
      setPlugin(pluginValue);
      setValues(pluginValue.config?.values ?? {});
      setData(dataValue);
      setReadme(readmeValue.markdown ?? "");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (loading) return <Loading />;
  if (!plugin) return <ErrorBox message={error || "插件不存在。"} />;

  const fields = plugin.manifest.configFields ?? [];

  return (
    <section>
      <Link className="mb-2 inline-block text-xs text-ink-muted hover:text-ink" to="/plugins">
        ← 返回插件
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {plugin.manifest.name}
            <StatusBadge status={plugin.enabled ? "active" : "cancelled"} />
          </span>
        }
        description={`${plugin.id} · v${plugin.version} · ${plugin.source === "builtin" ? "内置" : plugin.source}`}
        actions={
          <>
            {plugin.manifest.ui?.entry ? (
              <Button asChild size="sm" variant="primary">
                <Link to={`/plugins/${plugin.id}/view`}>打开界面</Link>
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={busy !== ""}
              onClick={async () => {
                setBusy("toggle");
                setError("");
                try {
                  await setPluginEnabled(plugin.id, !plugin.enabled);
                  toast.success(plugin.enabled ? "插件已停用" : "插件已启用");
                  await load();
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "切换失败");
                } finally {
                  setBusy("");
                }
              }}
            >
              {plugin.enabled ? "停用" : "启用"}
            </Button>
            <Button
              size="sm"
              disabled={busy !== ""}
              onClick={async () => {
                setBusy("run");
                setError("");
                try {
                  const result = await runPlugin(plugin.id);
                  toast.success(`插件返回：${result.result}`);
                  await load();
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "运行失败");
                } finally {
                  setBusy("");
                }
              }}
            >
              运行
            </Button>
          </>
        }
      />
      <ErrorBox message={error} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">说明</h2>
            <p className="m-0 text-[13px] leading-relaxed text-ink-secondary">
              {plugin.manifest.description || "没有描述。"}
            </p>
            <dl className="m-0 mt-4 grid grid-cols-[80px_1fr] gap-x-3 gap-y-2 text-[13px]">
              <dt className="text-ink-muted">作者</dt>
              <dd className="m-0">{plugin.manifest.author || "-"}</dd>
              <dt className="text-ink-muted">能力</dt>
              <dd className="m-0">{(plugin.manifest.capabilities ?? []).join(" / ") || "无"}</dd>
              <dt className="text-ink-muted">安装时间</dt>
              <dd className="m-0">{formatDate(plugin.installedAt)}</dd>
              <dt className="text-ink-muted">数据保留</dt>
              <dd className="m-0">
                {plugin.manifest.dataRetentionDays ? `${plugin.manifest.dataRetentionDays} 天` : "永久"}
              </dd>
            </dl>
          </Card>
          {fields.length ? (
            <Card className="p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="m-0 text-[15px] font-semibold">配置</h2>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy !== ""}
                  onClick={async () => {
                    setBusy("save");
                    setError("");
                    try {
                      await savePluginConfig(plugin.id, { ...values, ...secrets });
                      setSecrets({});
                      toast.success("配置已保存");
                      await load();
                    } catch (caught) {
                      toast.error(caught instanceof Error ? caught.message : "保存失败");
                    } finally {
                      setBusy("");
                    }
                  }}
                >
                  {busy === "save" ? "保存中…" : "保存配置"}
                </Button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {fields.map((field) => (
                  <label
                    className={`flex flex-col gap-1.5 ${field.type === "textarea" ? "md:col-span-2" : ""}`}
                    key={field.key}
                  >
                    <span className="text-xs font-medium text-ink-secondary">
                      {field.label}
                      {field.required ? <span className="text-danger"> *</span> : null}
                    </span>
                    {field.type === "boolean" ? (
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={Boolean(values[field.key] ?? field.defaultValue)}
                          onCheckedChange={(checked) =>
                            setValues((current) => ({ ...current, [field.key]: checked }))
                          }
                        />
                        <span className="text-xs text-ink-muted">
                          {Boolean(values[field.key] ?? field.defaultValue) ? "已启用" : "已停用"}
                        </span>
                      </div>
                    ) : field.type === "select" && (field.options?.length ?? 0) > 0 ? (
                      <div className="relative">
                        <Input
                          className="pr-9"
                          value={
                            field.secret
                              ? secrets[field.key] ?? ""
                              : String(values[field.key] ?? field.defaultValue ?? "")
                          }
                          placeholder={field.help || field.label}
                          onChange={(event) =>
                            field.secret
                              ? setSecrets((current) => ({ ...current, [field.key]: event.target.value }))
                              : setValues((current) => ({ ...current, [field.key]: event.target.value }))
                          }
                        />
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="absolute inset-y-0 right-0 grid w-9 place-items-center text-ink-muted hover:text-ink"
                              aria-label={`选择${field.label}`}
                            >
                              <ChevronDown className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-56">
                            {(field.options ?? []).map((option) => (
                              <DropdownMenuItem
                                key={option}
                                onSelect={() =>
                                  field.secret
                                    ? setSecrets((current) => ({ ...current, [field.key]: option }))
                                    : setValues((current) => ({ ...current, [field.key]: option }))
                                }
                              >
                                {option}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    ) : field.type === "textarea" ? (
                      <Textarea
                        value={
                          field.secret
                            ? secrets[field.key] ?? ""
                            : String(values[field.key] ?? field.defaultValue ?? "")
                        }
                        placeholder={
                          field.secret && plugin.config?.secretConfigured?.[field.key]
                            ? "已配置，留空不修改"
                            : field.help
                        }
                        onChange={(event) =>
                          field.secret
                            ? setSecrets((current) => ({ ...current, [field.key]: event.target.value }))
                            : setValues((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                    ) : (
                      <Input
                        type={field.secret ? "password" : field.type === "number" ? "number" : "text"}
                        value={
                          field.secret
                            ? secrets[field.key] ?? ""
                            : String(values[field.key] ?? field.defaultValue ?? "")
                        }
                        placeholder={
                          field.secret && plugin.config?.secretConfigured?.[field.key]
                            ? "已配置，留空不修改"
                            : field.help
                        }
                        onChange={(event) =>
                          field.secret
                            ? setSecrets((current) => ({ ...current, [field.key]: event.target.value }))
                            : setValues((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                    )}
                  </label>
                ))}
              </div>
            </Card>
          ) : null}
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">数据</h2>
            {data ? (
              <>
                <p className="mb-3 mt-0 text-xs text-ink-muted">
                  集合：{data.collections.join(", ") || "无"} · {data.usage.entries} 条 · {data.usage.bytes} 字节
                </p>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>集合</TableHead>
                      <TableHead>键</TableHead>
                      <TableHead>值</TableHead>
                      <TableHead>更新时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => (
                      <TableRow key={`${item.collection}-${item.key}`}>
                        <TableCell>{item.collection}</TableCell>
                        <TableCell>{item.key}</TableCell>
                        <TableCell className="max-w-[280px] break-all font-mono text-xs">
                          {JSON.stringify(item.value)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{formatDate(item.updatedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={async () => {
                      try {
                        const blob = await exportPluginData(plugin.id);
                        const address = URL.createObjectURL(blob);
                        const link = document.createElement("a");
                        link.href = address;
                        link.download = `${plugin.id}-backup.json`;
                        link.click();
                        URL.revokeObjectURL(address);
                        toast.success("备份已导出");
                      } catch (caught) {
                        toast.error(caught instanceof Error ? caught.message : "导出失败");
                      }
                    }}
                  >
                    导出备份
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      if (confirm("恢复备份会替换当前插件数据，继续？")) {
                        importInput.current?.click();
                      }
                    }}
                  >
                    恢复备份
                  </Button>
                  <input
                    ref={importInput}
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file) return;
                      try {
                        const backup = JSON.parse(await file.text()) as unknown;
                        const result = await importPluginData(plugin.id, backup);
                        toast.success(`备份已恢复：${result.kv} 条数据，${result.secrets} 个密钥`);
                        await load();
                      } catch (caught) {
                        toast.error(caught instanceof Error ? caught.message : "恢复失败");
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      if (!confirm("清理插件所有数据？")) return;
                      try {
                        await purgePlugin(plugin.id);
                        toast.success("数据已清理");
                        await load();
                      } catch (caught) {
                        toast.error(caught instanceof Error ? caught.message : "清理失败");
                      }
                    }}
                  >
                    清理数据
                  </Button>
                </div>
              </>
            ) : (
              <p className="m-0 text-[13px] text-ink-muted">没有数据。</p>
            )}
          </Card>
          {readme ? (
            <Card className="p-4">
              <h2 className="mb-3 mt-0 text-[15px] font-semibold">README</h2>
              <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink-secondary">
                {readme}
              </pre>
            </Card>
          ) : null}
          {plugin.audit?.length ? (
            <Card className="p-4">
              <h2 className="mb-3 mt-0 text-[15px] font-semibold">审计</h2>
              <div className="divide-y divide-line">
                {plugin.audit.map((row, index) => (
                  <div className="flex flex-wrap gap-2 py-2 text-xs" key={index}>
                    <span className="text-ink-secondary">{String(row.action ?? "")}</span>
                    <span className="flex-1 text-ink-muted">{String(row.detail ?? "")}</span>
                    <span className="text-ink-muted">{formatDate(String(row.createdAt ?? ""))}</span>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">运行信息</h2>
            <dl className="m-0 grid grid-cols-[80px_1fr] gap-x-3 gap-y-2 text-[13px]">
              <dt className="text-ink-muted">版本</dt>
              <dd className="m-0 font-mono tabular-nums">v{plugin.version}</dd>
              <dt className="text-ink-muted">来源</dt>
              <dd className="m-0">{plugin.source === "builtin" ? "内置" : plugin.source}</dd>
              <dt className="text-ink-muted">最近运行</dt>
              <dd className="m-0">{formatDate(plugin.lastRunAt)}</dd>
              <dt className="text-ink-muted">运行结果</dt>
              <dd className="m-0">{plugin.lastRunMessage || "-"}</dd>
            </dl>
          </Card>
        </div>
      </div>
    </section>
  );
}
