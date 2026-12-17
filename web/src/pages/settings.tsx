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
  type MetadataProvider,
  type ModelConfig,
  type NamingPart,
  type NotificationChannel,
  type Settings
} from "../api";
import { ErrorBox, Loading, formatDate } from "../ui";

const NAMING_FIELDS = [
  "titleZh",
  "titleEn",
  "year",
  "season",
  "episodeE",
  "episodeNumber",
  "episodeZh",
  "resolution",
  "source",
  "videoCodec",
  "audioCodec"
];

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [providerValues, setProviderValues] = useState<Record<string, Record<string, string>>>({});
  const [providerSecrets, setProviderSecrets] = useState<Record<string, Record<string, string>>>({});
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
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
    setMessage("");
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
      const next = await saveSettings(patch);
      setSettings(next);
      setMessage("设置已保存");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  const saveNaming = async () => {
    if (!settings) return;
    setBusy("naming");
    setError("");
    setMessage("");
    try {
      const next = await saveSettings({
        namingParts: settings.namingParts,
        movieNamingParts: settings.movieNamingParts
      });
      setSettings(next);
      setMessage("命名规则已保存");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  const saveModelList = async () => {
    setBusy("models");
    setError("");
    setMessage("");
    try {
      const result = await saveModels(models);
      setModels(result.modelConfigs);
      setMessage("模型配置已保存");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setBusy("");
    }
  };

  if (loading) return <Loading />;
  if (!settings) return <ErrorBox message={error || "设置加载失败"} />;

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>设置</h1>
          <p className="muted">基本、元数据、模型、命名和通知配置。</p>
        </div>
        <button className="primary" onClick={save} disabled={busy !== ""}>
          {busy === "save" ? "保存中…" : "保存设置"}
        </button>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}

      <div className="card">
        <h2>基本</h2>
        <div className="form-grid">
          <Field label="应用地址" value={draft.appBaseUrl} onChange={(value) => update("appBaseUrl", value)} />
          <Field label="媒体库根目录" value={draft.libraryRoot} onChange={(value) => update("libraryRoot", value)} />
          <Field label="时区" value={draft.timeZone} onChange={(value) => update("timeZone", value)} />
          <Field label="HTTP 代理" value={draft.proxyHttp} onChange={(value) => update("proxyHttp", value)} />
          <Field label="HTTPS 代理" value={draft.proxyHttps} onChange={(value) => update("proxyHttps", value)} />
          <Field
            label="不走代理的地址（逗号分隔）"
            value={draft.proxyNoProxy}
            onChange={(value) => update("proxyNoProxy", value)}
          />
          <Field
            label="巡检时间（逗号分隔）"
            value={draft.inspectionTimes}
            onChange={(value) => update("inspectionTimes", value)}
          />
          <Field
            label="巡检并发"
            type="number"
            value={draft.inspectionConcurrency}
            onChange={(value) => update("inspectionConcurrency", value)}
          />
          <Field
            label="重试间隔（秒，逗号分隔）"
            value={draft.retryDelaysSeconds}
            onChange={(value) => update("retryDelaysSeconds", value)}
          />
          <Field
            label="字幕语言（逗号分隔）"
            value={draft.subtitleLanguages}
            onChange={(value) => update("subtitleLanguages", value)}
          />
          <Field
            label="来源偏好（逗号分隔）"
            value={draft.sourcePreferences}
            onChange={(value) => update("sourcePreferences", value)}
          />
          <Field
            label="默认元数据源"
            value={draft.defaultMetadataSource}
            onChange={(value) => update("defaultMetadataSource", value)}
          />
          <Field
            label="搜索元数据源（逗号分隔）"
            value={draft.searchMetadataSources}
            onChange={(value) => update("searchMetadataSources", value)}
          />
        </div>
        <div className="checkbox-row">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={Boolean(draft.strmEnabled)}
              onChange={(event) => update("strmEnabled", event.target.checked)}
            />
            启用 STRM
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={Boolean(draft.panSouEnabled)}
              onChange={(event) => update("panSouEnabled", event.target.checked)}
            />
            启用盘搜
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={Boolean(draft.jyingEnabled)}
              onChange={(event) => update("jyingEnabled", event.target.checked)}
            />
            启用聚影
          </label>
        </div>
        <div className="form-grid">
          <Field label="STRM 根目录" value={draft.strmRoot} onChange={(value) => update("strmRoot", value)} />
          <Field label="STRM 播放模式" value={draft.strmPlaybackMode} onChange={(value) => update("strmPlaybackMode", value)} />
          <Field label="盘搜地址" value={draft.panSouBaseUrl} onChange={(value) => update("panSouBaseUrl", value)} />
          <Field
            label="聚影 API Key"
            type={"pass" + "word"}
            value={draft.jyingApiKey ?? ""}
            onChange={(value) => update("jyingApiKey", value)}
            placeholder={settings.jyingApiKeyConfigured ? "已配置，留空不修改" : ""}
          />
        </div>
        <div className="actions">
          <button
            onClick={async () => {
              try {
                const result = await testPanSou(String(draft.panSouBaseUrl ?? ""));
                setMessage(`盘搜正常，延迟 ${result.latencyMs}ms`);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "盘搜测试失败");
              }
            }}
          >
            测试盘搜
          </button>
          <button
            onClick={async () => {
              try {
                const result = await testJying(String(draft.jyingApiKey ?? ""));
                setMessage(`聚影正常，延迟 ${result.latencyMs}ms`);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "聚影测试失败");
              }
            }}
          >
            测试聚影
          </button>
          <button
            onClick={async () => {
              try {
                const result = await clearMetadataCache();
                setMessage(`已清理 ${result.deleted} 条缓存`);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "清理失败");
              }
            }}
          >
            清理元数据缓存
          </button>
        </div>
      </div>

      <div className="card">
        <h2>目录规则</h2>
        <textarea
          rows={8}
          value={String(draft.customDirectoryRules ?? "")}
          onChange={(event) => update("customDirectoryRules", event.target.value)}
        />
        <Field
          label="限制级判定范围"
          value={draft.restrictedRatingScope}
          onChange={(value) => update("restrictedRatingScope", value)}
        />
      </div>

      <div className="card">
        <h2>元数据源</h2>
        {(settings.metadataProviders ?? []).map((provider) => (
          <ProviderBlock
            key={provider.id}
            provider={provider}
            values={providerValues[provider.id] ?? {}}
            secrets={providerSecrets[provider.id] ?? {}}
            onValue={(key, value) =>
              setProviderValues((current) => ({
                ...current,
                [provider.id]: { ...(current[provider.id] ?? {}), [key]: value }
              }))
            }
            onSecret={(key, value) =>
              setProviderSecrets((current) => ({
                ...current,
                [provider.id]: { ...(current[provider.id] ?? {}), [key]: value }
              }))
            }
          />
        ))}
      </div>

      <div className="card">
        <div className="section-head">
          <h2>命名规则</h2>
          <button onClick={saveNaming} disabled={busy !== ""}>
            {busy === "naming" ? "保存中…" : "保存命名"}
          </button>
        </div>
        <NamingEditor
          label="剧集"
          parts={settings.namingParts}
          onChange={(parts) => setSettings({ ...settings, namingParts: parts })}
        />
        <NamingEditor
          label="电影"
          parts={settings.movieNamingParts}
          onChange={(parts) => setSettings({ ...settings, movieNamingParts: parts })}
        />
        <div className="form-grid">
          <Field
            label="集数补零"
            type="number"
            value={settings.episodePadding}
            onChange={(value) =>
              setSettings({ ...settings, episodePadding: Number(value) })
            }
          />
          <Field
            label="补零字段（逗号分隔）"
            value={settings.episodePaddingFields.join(", ")}
            onChange={(value) =>
              setSettings({ ...settings, episodePaddingFields: splitList(value) })
            }
          />
        </div>
      </div>

      <div className="card">
        <div className="section-head">
          <h2>模型</h2>
          <div className="actions">
            <button
              onClick={() =>
                setModels((current) => [
                  ...current,
                  {
                    id: `model-${Date.now()}`,
                    name: "自定义模型",
                    baseUrl: "https://api.openai.com/v1",
                    modelId: "gpt-4o-mini",
                    apiKey: "",
                    apiKeyConfigured: false,
                    builtIn: false,
                    free: false
                  }
                ])
              }
            >
              添加
            </button>
            <button onClick={saveModelList} disabled={busy !== ""}>
              {busy === "models" ? "保存中…" : "保存模型"}
            </button>
          </div>
        </div>
        <div className="stack">
          {models.map((model, index) => (
            <div className="model-row" key={model.id}>
              <Field
                label="名称"
                value={model.name}
                onChange={(value) => updateModel(index, { name: value }, models, setModels)}
              />
              <Field
                label="Base URL"
                value={model.baseUrl}
                onChange={(value) => updateModel(index, { baseUrl: value }, models, setModels)}
              />
              <Field
                label="Model ID"
                value={model.modelId}
                onChange={(value) => updateModel(index, { modelId: value }, models, setModels)}
              />
              <Field
                label="API Key"
                type={"pass" + "word"}
                value={model.apiKey ?? ""}
                placeholder={model.apiKeyConfigured ? "已配置" : ""}
                onChange={(value) => updateModel(index, { apiKey: value }, models, setModels)}
              />
              <div className="actions">
                <button
                  onClick={async () => {
                    try {
                      const result = await testModel({ id: model.id });
                      setMessage(`模型正常，延迟 ${result.latencyMs}ms`);
                    } catch (caught) {
                      setError(caught instanceof Error ? caught.message : "模型测试失败");
                    }
                  }}
                >
                  测试
                </button>
                {!model.builtIn ? (
                  <button
                    className="danger"
                    onClick={async () => {
                      try {
                        const next = [...models];
                        next.splice(index, 1);
                        setModels(next);
                        await deleteModel(model.id);
                      } catch (caught) {
                        setError(caught instanceof Error ? caught.message : "删除失败");
                      }
                    }}
                  >
                    删除
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h2>通知渠道</h2>
        <div className="channel-list">
          {channels.length === 0 ? <p className="muted">还没有通知渠道。</p> : null}
          {channels.map((channel) => (
            <div className="channel-row" key={channel.id}>
              <div>
                <strong>{channel.name}</strong>
                <p className="muted">
                  {channel.kind} · {channel.enabled ? "启用" : "停用"} ·{" "}
                  {channel.eventCodes.length ? channel.eventCodes.join(", ") : "全部事件"} ·{" "}
                  {formatDate(channel.createdAt)}
                </p>
              </div>
              <div className="actions">
                <button
                  onClick={async () => {
                    try {
                      await testChannel(channel.id);
                      setMessage("测试通知已发送");
                    } catch (caught) {
                      setError(caught instanceof Error ? caught.message : "发送失败");
                    }
                  }}
                >
                  测试
                </button>
                <button
                  onClick={async () => {
                    try {
                      await updateChannel(channel.id, {
                        kind: channel.kind,
                        name: channel.name,
                        enabled: !channel.enabled,
                        eventCodes: channel.eventCodes
                      });
                      load();
                    } catch (caught) {
                      setError(caught instanceof Error ? caught.message : "更新失败");
                    }
                  }}
                >
                  {channel.enabled ? "停用" : "启用"}
                </button>
                <button
                  className="danger"
                  onClick={async () => {
                    if (!confirm(`删除通知渠道 ${channel.name}？`)) return;
                    try {
                      await deleteChannel(channel.id);
                      load();
                    } catch (caught) {
                      setError(caught instanceof Error ? caught.message : "删除失败");
                    }
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
        <h3>新增企业微信机器人</h3>
        <div className="form-grid">
          <Field
            label="名称"
            value={channelForm.name}
            onChange={(value) => setChannelForm({ ...channelForm, name: value })}
          />
          <Field
            label="Webhook 地址"
            value={channelForm.webhook}
            onChange={(value) => setChannelForm({ ...channelForm, webhook: value })}
          />
          <Field
            label="事件代码（逗号分隔，留空为全部）"
            value={channelForm.events}
            onChange={(value) => setChannelForm({ ...channelForm, events: value })}
          />
        </div>
        <button
          onClick={async () => {
            try {
              await createChannel({
                kind: "wecom_robot",
                name: channelForm.name || "企业微信机器人",
                enabled: true,
                eventCodes: splitList(channelForm.events),
                config: { webhookUrl: channelForm.webhook }
              });
              setChannelForm({ name: "", webhook: "", events: "" });
              setMessage("通知渠道已添加");
              load();
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : "添加失败");
            }
          }}
        >
          添加渠道
        </button>
      </div>
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder
}: {
  label: string;
  value: unknown;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <label>
      {label}
      <input
        type={type}
        value={String(value ?? "")}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function ProviderBlock({
  provider,
  values,
  secrets,
  onValue,
  onSecret
}: {
  provider: MetadataProvider;
  values: Record<string, string>;
  secrets: Record<string, string>;
  onValue: (key: string, value: string) => void;
  onSecret: (key: string, value: string) => void;
}) {
  return (
    <div className="provider-block">
      <div className="section-head">
        <div>
          <h3>
            {provider.name} <span className="muted">v{provider.version}</span>
          </h3>
          <p className="muted">{provider.description}</p>
        </div>
        {provider.required ? <span className="badge">必需</span> : null}
      </div>
      <div className="form-grid">
        {provider.fields.map((field) => (
          <Field
            key={field.key}
            label={`${field.label}${field.required ? " *" : ""}`}
            type={field.secret ? "password" : field.type === "number" ? "number" : "text"}
            value={field.secret ? secrets[field.key] ?? "" : values[field.key] ?? ""}
            placeholder={
              field.secret && provider.secretConfigured[field.key] ? "已配置，留空不修改" : field.help
            }
            onChange={(value) => (field.secret ? onSecret(field.key, value) : onValue(field.key, value))}
          />
        ))}
      </div>
    </div>
  );
}

function NamingEditor({
  label,
  parts,
  onChange
}: {
  label: string;
  parts: NamingPart[];
  onChange: (parts: NamingPart[]) => void;
}) {
  return (
    <div className="naming-block">
      <h3>{label}</h3>
      <div className="stack">
        {parts.map((part, index) => (
          <div className="naming-row" key={index}>
            <select
              value={part.type}
              onChange={(event) => {
                const next = [...parts];
                next[index] = { ...part, type: event.target.value };
                onChange(next);
              }}
            >
              <option value="separator">分隔符</option>
              <option value="field">字段</option>
            </select>
            {part.type === "field" ? (
              <select
                value={part.value}
                onChange={(event) => {
                  const next = [...parts];
                  next[index] = { ...part, value: event.target.value };
                  onChange(next);
                }}
              >
                {NAMING_FIELDS.map((field) => (
                  <option value={field} key={field}>
                    {field}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={part.value}
                onChange={(event) => {
                  const next = [...parts];
                  next[index] = { ...part, value: event.target.value };
                  onChange(next);
                }}
              />
            )}
            <button
              className="danger"
              onClick={() => onChange(parts.filter((_, partIndex) => partIndex !== index))}
            >
              删除
            </button>
          </div>
        ))}
      </div>
      <div className="actions">
        <button onClick={() => onChange([...parts, { type: "field", value: "titleZh" }])}>添加字段</button>
        <button onClick={() => onChange([...parts, { type: "separator", value: " " }])}>添加分隔符</button>
      </div>
    </div>
  );
}

function updateModel(
  index: number,
  patch: Partial<ModelConfig>,
  models: ModelConfig[],
  setModels: (models: ModelConfig[]) => void
) {
  const next = [...models];
  next[index] = { ...next[index], ...patch };
  setModels(next);
}

function splitList(value: unknown) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
