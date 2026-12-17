import { useEffect, useState } from "react";
import {
  clearMetadataCache,
  createChannel,
  deleteChannel,
  deleteModel,
  getSettings,
  listChannels,
  saveModels,
  saveSettings,
  testChannel,
  testJying,
  testModel,
  testPanSou,
  updateChannel,
  type ModelConfig,
  type NotificationChannel,
  type Settings
} from "../api";
import { ErrorBox, Loading, PageHeader } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";

export default function SettingsPage() {
  const toast = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [providerValues, setProviderValues] = useState<Record<string, Record<string, string>>>({});
  const [providerSecrets, setProviderSecrets] = useState<Record<string, Record<string, string>>>({});
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [channelForm, setChannelForm] = useState({ name: "", webhook: "", events: "" });

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [settingsValue, channelValue] = await Promise.all([getSettings(), listChannels()]);
      setSettings(settingsValue);
      setModels(settingsValue.modelConfigs ?? []);
      setChannels(channelValue ?? []);
      setDraft({
        appBaseUrl: settingsValue.appBaseUrl,
        libraryRoot: settingsValue.libraryRoot,
        strmEnabled: settingsValue.strmEnabled,
        strmRoot: settingsValue.strmRoot,
        strmPlaybackMode: settingsValue.strmPlaybackMode,
        timeZone: settingsValue.timeZone,
        proxyHttp: settingsValue.proxyHttp ?? "",
        proxyHttps: settingsValue.proxyHttps ?? "",
        proxyNoProxy: settingsValue.proxyNoProxy ?? "",
        inspectionTimes: (settingsValue.inspectionTimes ?? []).join(", "),
        inspectionConcurrency: settingsValue.inspectionConcurrency,
        panSouEnabled: settingsValue.panSouEnabled,
        panSouBaseUrl: settingsValue.panSouBaseUrl,
        jyingEnabled: settingsValue.jyingEnabled,
        jyingApiKey: "",
        defaultMetadataSource: settingsValue.defaultMetadataSource,
        searchMetadataSources: (settingsValue.searchMetadataSources ?? []).join(", "),
        subtitleLanguages: (settingsValue.subtitleLanguages ?? []).join(", "),
        sourcePreferences: (settingsValue.sourcePreferences ?? []).join(", "),
        episodePadding: settingsValue.episodePadding,
        episodePaddingFields: (settingsValue.episodePaddingFields ?? []).join(", "),
        retryDelaysSeconds: (settingsValue.retryDelaysSeconds ?? []).join(", "),
        customDirectoryRules: settingsValue.customDirectoryRules,
        restrictedRatingScope: settingsValue.restrictedRatingScope
      });
      const values: Record<string, Record<string, string>> = {};
      for (const provider of settingsValue.metadataProviders ?? []) {
        values[provider.id] = {};
        for (const field of provider.fields) {
          if (field.secret) continue;
          values[provider.id][field.key] = String(provider.values[field.key] ?? "");
        }
      }
      setProviderValues(values);
      setProviderSecrets({});
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const update = (key: string, value: unknown) => setDraft((current) => ({ ...current, [key]: value }));

  const save = async () => {
    setBusy("save");
    setError("");
    try {
      const patch: Record<string, unknown> = {
        appBaseUrl: draft.appBaseUrl,
        libraryRoot: draft.libraryRoot,
        strmEnabled: draft.strmEnabled,
        strmRoot: draft.strmRoot,
        strmPlaybackMode: draft.strmPlaybackMode,
        timeZone: draft.timeZone,
        proxyHttp: draft.proxyHttp,
        proxyHttps: draft.proxyHttps,
        proxyNoProxy: draft.proxyNoProxy,
        inspectionTimes: splitList(draft.inspectionTimes),
        inspectionConcurrency: Number(draft.inspectionConcurrency || 1),
        panSouEnabled: draft.panSouEnabled,
        panSouBaseUrl: draft.panSouBaseUrl,
        jyingEnabled: draft.jyingEnabled,
        defaultMetadataSource: draft.defaultMetadataSource,
        searchMetadataSources: splitList(draft.searchMetadataSources),
        subtitleLanguages: splitList(draft.subtitleLanguages),
        sourcePreferences: splitList(draft.sourcePreferences),
        episodePadding: Number(draft.episodePadding || 2),
        episodePaddingFields: splitList(draft.episodePaddingFields),
        retryDelaysSeconds: splitList(draft.retryDelaysSeconds).map(Number),
        customDirectoryRules: draft.customDirectoryRules,
        restrictedRatingScope: draft.restrictedRatingScope,
        metadataProviderConfigs: providerValues,
        metadataProviderSecrets: providerSecrets
      };
      if (String(draft.jyingApiKey ?? "").trim()) {
        patch.jyingApiKey = draft.jyingApiKey;
      }
      const next = await saveSettings(patch);
      setSettings(next);
      toast.success("设置已保存");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  const saveNaming = async () => {
    if (!settings) return;
    setBusy("naming");
    try {
      const next = await saveSettings({ namingParts: settings.namingParts, movieNamingParts: settings.movieNamingParts });
      setSettings(next);
      toast.success("命名规则已保存");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  const saveModelList = async () => {
    setBusy("models");
    try {
      const result = await saveModels(models);
      setModels(result.modelConfigs);
      toast.success("模型配置已保存");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  if (loading) return <Loading />;
  if (!settings) return <ErrorBox message={error || "设置加载失败"} />;

  return (
    <section>
      <PageHeader
        title="设置"
        description="基本、元数据、模型、命名和通知配置。"
        actions={
          <Button variant="primary" size="sm" onClick={save} disabled={busy !== ""}>
            {busy === "save" ? "保存中…" : "保存设置"}
          </Button>
        }
      />
      <ErrorBox message={error} />
      <Tabs defaultValue="basic">
        <TabsList className="mb-4">
          <TabsTrigger value="basic">基本</TabsTrigger>
          <TabsTrigger value="metadata">元数据</TabsTrigger>
          <TabsTrigger value="models">模型</TabsTrigger>
          <TabsTrigger value="naming">命名</TabsTrigger>
          <TabsTrigger value="notifications">通知</TabsTrigger>
        </TabsList>
        <TabsContent value="basic" className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-4 mt-0 text-[15px] font-semibold">基础配置</h2>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="应用地址">
                <Input value={String(draft.appBaseUrl ?? "")} onChange={(event) => update("appBaseUrl", event.target.value)} />
              </Field>
              <Field label="媒体库根目录">
                <Input value={String(draft.libraryRoot ?? "")} onChange={(event) => update("libraryRoot", event.target.value)} />
              </Field>
              <Field label="时区">
                <Input value={String(draft.timeZone ?? "")} onChange={(event) => update("timeZone", event.target.value)} />
              </Field>
              <Field label="巡检并发数">
                <Input
                  type="number"
                  value={String(draft.inspectionConcurrency ?? 1)}
                  onChange={(event) => update("inspectionConcurrency", event.target.value)}
                />
              </Field>
              <Field label="巡检时间（逗号分隔）" full>
                <Input
                  value={String(draft.inspectionTimes ?? "")}
                  onChange={(event) => update("inspectionTimes", event.target.value)}
                />
              </Field>
              <Field label="HTTP 代理">
                <Input value={String(draft.proxyHttp ?? "")} onChange={(event) => update("proxyHttp", event.target.value)} />
              </Field>
              <Field label="HTTPS 代理">
                <Input value={String(draft.proxyHttps ?? "")} onChange={(event) => update("proxyHttps", event.target.value)} />
              </Field>
              <Field label="不代理地址" full>
                <Input value={String(draft.proxyNoProxy ?? "")} onChange={(event) => update("proxyNoProxy", event.target.value)} />
              </Field>
              <div className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <div>
                  <strong className="block text-[13px]">启用 STRM</strong>
                  <span className="text-[11px] text-ink-muted">生成可直接播放的 STRM 文件</span>
                </div>
                <Switch checked={Boolean(draft.strmEnabled)} onCheckedChange={(checked) => update("strmEnabled", checked)} />
              </div>
              <Field label="STRM 目录">
                <Input value={String(draft.strmRoot ?? "")} onChange={(event) => update("strmRoot", event.target.value)} />
              </Field>
              <Field label="STRM 播放模式">
                <Input
                  value={String(draft.strmPlaybackMode ?? "")}
                  onChange={(event) => update("strmPlaybackMode", event.target.value)}
                />
              </Field>
              <Field label="盘搜地址">
                <Input
                  value={String(draft.panSouBaseUrl ?? "")}
                  onChange={(event) => update("panSouBaseUrl", event.target.value)}
                />
              </Field>
              <Field label="聚影 API Key">
                <Input
                  type="password"
                  value={String(draft.jyingApiKey ?? "")}
                  placeholder={settings.jyingApiKeyConfigured ? "已配置，留空不修改" : ""}
                  onChange={(event) => update("jyingApiKey", event.target.value)}
                />
              </Field>
              <div className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <div>
                  <strong className="block text-[13px]">启用盘搜</strong>
                  <span className="text-[11px] text-ink-muted">通过盘搜扩展搜索网盘资源</span>
                </div>
                <Switch
                  checked={Boolean(draft.panSouEnabled)}
                  onCheckedChange={(checked) => update("panSouEnabled", checked)}
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <div>
                  <strong className="block text-[13px]">启用聚影</strong>
                  <span className="text-[11px] text-ink-muted">启用聚影作为资源来源</span>
                </div>
                <Switch
                  checked={Boolean(draft.jyingEnabled)}
                  onCheckedChange={(checked) => update("jyingEnabled", checked)}
                />
              </div>
            </div>
          </Card>
          <Card className="p-4">
            <h2 className="mb-4 mt-0 text-[15px] font-semibold">目录与检索</h2>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="默认元数据源">
                <Input value={String(draft.defaultMetadataSource ?? "")} onChange={(event) => update("defaultMetadataSource", event.target.value)} />
              </Field>
              <Field label="搜索元数据源">
                <Input
                  value={String(draft.searchMetadataSources ?? "")}
                  onChange={(event) => update("searchMetadataSources", event.target.value)}
                />
              </Field>
              <Field label="字幕语言">
                <Input
                  value={String(draft.subtitleLanguages ?? "")}
                  onChange={(event) => update("subtitleLanguages", event.target.value)}
                />
              </Field>
              <Field label="片源偏好">
                <Input
                  value={String(draft.sourcePreferences ?? "")}
                  onChange={(event) => update("sourcePreferences", event.target.value)}
                />
              </Field>
              <Field label="重试间隔（秒）">
                <Input
                  value={String(draft.retryDelaysSeconds ?? "")}
                  onChange={(event) => update("retryDelaysSeconds", event.target.value)}
                />
              </Field>
              <Field label="分级范围">
                <Input
                  value={String(draft.restrictedRatingScope ?? "")}
                  onChange={(event) => update("restrictedRatingScope", event.target.value)}
                />
              </Field>
              <Field label="自定义目录规则" full>
                <Textarea
                  className="min-h-32 font-mono text-xs"
                  value={String(draft.customDirectoryRules ?? "")}
                  onChange={(event) => update("customDirectoryRules", event.target.value)}
                />
              </Field>
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="metadata" className="space-y-4">
          {(settings.metadataProviders ?? []).map((provider) => (
            <Card className="p-4" key={provider.id}>
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[15px] font-semibold">{provider.name}</h2>
                  <p className="mb-0 mt-1 text-xs text-ink-muted">{provider.description}</p>
                </div>
                <span className="font-mono text-[11px] text-ink-muted">v{provider.version}</span>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {provider.fields.map((field) => (
                  <Field key={field.key} label={field.label} full={field.type === "textarea"}>
                    {field.type === "textarea" ? (
                      <Textarea
                        value={providerValues[provider.id]?.[field.key] ?? ""}
                        onChange={(event) =>
                          setProviderValues((current) => ({
                            ...current,
                            [provider.id]: { ...current[provider.id], [field.key]: event.target.value }
                          }))
                        }
                      />
                    ) : (
                      <Input
                        type={field.secret ? "password" : "text"}
                        value={
                          field.secret
                            ? providerSecrets[provider.id]?.[field.key] ?? ""
                            : providerValues[provider.id]?.[field.key] ?? ""
                        }
                        placeholder={field.secret && provider.secretConfigured?.[field.key] ? "已配置，留空不修改" : ""}
                        onChange={(event) =>
                          field.secret
                            ? setProviderSecrets((current) => ({
                                ...current,
                                [provider.id]: { ...current[provider.id], [field.key]: event.target.value }
                              }))
                            : setProviderValues((current) => ({
                                ...current,
                                [provider.id]: { ...current[provider.id], [field.key]: event.target.value }
                              }))
                        }
                      />
                    )}
                    {field.help ? <span className="text-[11px] text-ink-muted">{field.help}</span> : null}
                  </Field>
                ))}
              </div>
            </Card>
          ))}
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <strong className="block text-[13px]">元数据缓存</strong>
              <span className="text-[11px] text-ink-muted">清空后下次请求会重新拉取。</span>
            </div>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  const result = await clearMetadataCache();
                  toast.success(`已清除 ${result.deleted} 条缓存`);
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "清除失败");
                }
              }}
            >
              清除缓存
            </Button>
          </Card>
        </TabsContent>
        <TabsContent value="models" className="space-y-4">
          <Card className="p-4">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="m-0 text-[15px] font-semibold">模型配置</h2>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    setModels((current) => [
                      ...current,
                      {
                        id: `model-${Date.now()}`,
                        name: "新模型",
                        baseUrl: "https://api.openai.com/v1",
                        modelId: "",
                        apiKeyConfigured: false,
                        builtIn: false,
                        free: false
                      }
                    ])
                  }
                >
                  添加模型
                </Button>
                <Button variant="primary" size="sm" onClick={saveModelList} disabled={busy !== ""}>
                  {busy === "models" ? "保存中…" : "保存模型"}
                </Button>
              </div>
            </div>
            <div className="space-y-3">
              {models.map((model, index) => (
                <div className="rounded-panel border border-line bg-surface-inset p-3" key={model.id}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <strong className="text-[13px]">{model.name || "未命名模型"}</strong>
                    {!model.builtIn ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={async () => {
                          if (!confirm(`删除模型 ${model.name}？`)) return;
                          try {
                            await deleteModel(model.id);
                            setModels((current) => current.filter((item) => item.id !== model.id));
                            toast.success("模型已删除");
                          } catch (caught) {
                            toast.error(caught instanceof Error ? caught.message : "删除失败");
                          }
                        }}
                      >
                        删除
                      </Button>
                    ) : null}
                  </div>
                  <div className="grid gap-2 md:grid-cols-2">
                    <Input
                      value={model.name}
                      placeholder="名称"
                      onChange={(event) =>
                        setModels((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, name: event.target.value } : item
                          )
                        )
                      }
                    />
                    <Input
                      value={model.baseUrl}
                      placeholder="Base URL"
                      onChange={(event) =>
                        setModels((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, baseUrl: event.target.value } : item
                          )
                        )
                      }
                    />
                    <Input
                      value={model.modelId}
                      placeholder="模型 ID"
                      onChange={(event) =>
                        setModels((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, modelId: event.target.value } : item
                          )
                        )
                      }
                    />
                    <Input
                      type="password"
                      value={model.apiKey ?? ""}
                      placeholder={model.apiKeyConfigured ? "已配置，留空不修改" : "API Key"}
                      onChange={(event) =>
                        setModels((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, apiKey: event.target.value } : item
                          )
                        )
                      }
                    />
                  </div>
                  <div className="mt-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        try {
                          const result = await testModel({
                            baseUrl: model.baseUrl,
                            modelId: model.modelId,
                            apiKey: model.apiKey
                          });
                          toast.success(`连接成功（${result.latencyMs} ms）`);
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "测试失败");
                        }
                      }}
                    >
                      测试连接
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="naming" className="space-y-4">
          <Card className="p-4">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="m-0 text-[15px] font-semibold">命名规则</h2>
              <Button size="sm" onClick={saveNaming} disabled={busy !== ""}>
                {busy === "naming" ? "保存中…" : "保存命名"}
              </Button>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <NamingEditor
                title="剧集"
                parts={settings.namingParts ?? []}
                onChange={(parts) => setSettings({ ...settings, namingParts: parts })}
              />
              <NamingEditor
                title="电影"
                parts={settings.movieNamingParts ?? []}
                onChange={(parts) => setSettings({ ...settings, movieNamingParts: parts })}
              />
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <Field label="集数补零">
                <Input
                  type="number"
                  value={String(settings.episodePadding ?? 2)}
                  onChange={(event) =>
                    setSettings({ ...settings, episodePadding: Number(event.target.value) })
                  }
                />
              </Field>
              <Field label="补零字段（逗号分隔）">
                <Input
                  value={(settings.episodePaddingFields ?? []).join(", ")}
                  onChange={(event) =>
                    setSettings({ ...settings, episodePaddingFields: splitList(event.target.value) })
                  }
                />
              </Field>
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="notifications" className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">通知渠道</h2>
            {channels.length === 0 ? (
              <p className="m-0 text-[13px] text-ink-muted">还没有通知渠道。</p>
            ) : (
              <div className="space-y-2">
                {channels.map((channel) => (
                  <div className="flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface-inset p-3" key={channel.id}>
                    <div className="min-w-0 flex-1">
                      <strong className="block text-[13px]">{channel.name}</strong>
                      <span className="text-[11px] text-ink-muted">
                        {channel.kind} · {(channel.eventCodes ?? []).join(" / ") || "未配置事件"}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await testChannel(channel.id);
                          toast.success("测试通知已发送");
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "发送失败");
                        }
                      }}
                    >
                      测试
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        try {
                          await updateChannel(channel.id, { enabled: !channel.enabled });
                          await load();
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "更新失败");
                        }
                      }}
                    >
                      切换
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        if (!confirm(`删除通知渠道 ${channel.name}？`)) return;
                        try {
                          await deleteChannel(channel.id);
                          await load();
                        } catch (caught) {
                          toast.error(caught instanceof Error ? caught.message : "删除失败");
                        }
                      }}
                    >
                      删除
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">新增企业微信渠道</h2>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="名称">
                <Input value={channelForm.name} onChange={(event) => setChannelForm({ ...channelForm, name: event.target.value })} />
              </Field>
              <Field label="Webhook">
                <Input value={channelForm.webhook} onChange={(event) => setChannelForm({ ...channelForm, webhook: event.target.value })} />
              </Field>
              <Field label="事件（逗号分隔）" full>
                <Input value={channelForm.events} onChange={(event) => setChannelForm({ ...channelForm, events: event.target.value })} />
              </Field>
            </div>
            <Button
              className="mt-3"
              variant="primary"
              size="sm"
              onClick={async () => {
                try {
                  await createChannel({
                    kind: "wecom",
                    name: channelForm.name,
                    enabled: true,
                    eventCodes: splitList(channelForm.events),
                    config: { webhook: channelForm.webhook },
                  });
                  setChannelForm({ name: "", webhook: "", events: "" });
                  toast.success("渠道已创建");
                  await load();
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "创建失败");
                }
              }}
            >
              创建渠道
            </Button>
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">外部服务测试</h2>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    const result = await testPanSou(String(draft.panSouBaseUrl ?? ""));
                    toast.success(`PanSou 正常（${result.latencyMs} ms）`);
                  } catch (caught) {
                    toast.error(caught instanceof Error ? caught.message : "测试失败");
                  }
                }}
              >
                测试 PanSou
              </Button>
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    await testJying(String(draft.jyingApiKey ?? ""));
                    toast.success("JYing 正常");
                  } catch (caught) {
                    toast.error(caught instanceof Error ? caught.message : "测试失败");
                  }
                }}
              >
                测试 JYing
              </Button>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </section>
  );
}

function Field({ label, children, full }: { label: string; children: React.ReactNode; full?: boolean }) {
  return (
    <label className={`flex flex-col gap-1.5 ${full ? "md:col-span-2" : ""}`}>
      <span className="text-xs font-medium text-ink-secondary">{label}</span>
      {children}
    </label>
  );
}

function NamingEditor({
  title,
  parts,
  onChange
}: {
  title: string;
  parts: Array<{ type: string; value: string }>;
  onChange: (parts: Array<{ type: string; value: string }>) => void;
}) {
  return (
    <div>
      <h3 className="mb-2 mt-0 text-[13px] font-semibold">{title}</h3>
      <div className="space-y-2">
        {parts.map((part, index) => (
          <div className="flex items-center gap-2" key={`${part.type}-${index}`}>
            <span className="w-24 shrink-0 text-xs text-ink-muted">{part.type}</span>
            <Input
              value={part.value}
              onChange={(event) =>
                onChange(parts.map((item, itemIndex) => (itemIndex === index ? { ...item, value: event.target.value } : item)))
              }
            />
          </div>
        ))}
        {parts.length === 0 ? <p className="m-0 text-xs text-ink-muted">暂无命名分段。</p> : null}
      </div>
    </div>
  );
}

function splitList(value: unknown) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
