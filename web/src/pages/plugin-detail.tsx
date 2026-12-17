import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  getPlugin,
  exportPluginData,
  importPluginData,
  pluginData,
  pluginReadme,
  purgePlugin,
  runPlugin,
  savePluginConfig,
  setPluginEnabled,
  type PluginRow
} from "../api";
import { ErrorBox, Loading, formatDate } from "../ui";

export default function PluginDetailPage() {
  const { id = "" } = useParams();
  const [plugin, setPlugin] = useState<PluginRow | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [data, setData] = useState<Awaited<ReturnType<typeof pluginData>> | null>(null);
  const [readme, setReadme] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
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

  return (
    <section>
      <header className="page-header">
        <div>
          <Link className="muted" to="/plugins">
            ← 返回插件
          </Link>
          <h1>{plugin.manifest.name}</h1>
          <p className="muted">
            {plugin.id} · v{plugin.version} · {plugin.enabled ? "已启用" : "已停用"}
          </p>
        </div>
        <div className="actions">
          {plugin.manifest.ui?.entry ? (
            <Link className="button primary" to={`/plugins/${plugin.id}/view`}>
              打开界面
            </Link>
          ) : null}
          <button
            onClick={async () => {
              try {
                await setPluginEnabled(plugin.id, !plugin.enabled);
                await load();
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "切换失败");
              }
            }}
          >
            {plugin.enabled ? "停用" : "启用"}
          </button>
          <button
            onClick={async () => {
              try {
                const result = await runPlugin(plugin.id);
                setMessage(`插件返回：${result.result}`);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "运行失败");
              }
            }}
          >
            运行
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      <div className="card">
        <h2>说明</h2>
        <p>{plugin.manifest.description || "没有描述。"}</p>
        <dl className="kv">
          <dt>作者</dt>
          <dd>{plugin.manifest.author || "-"}</dd>
          <dt>能力</dt>
          <dd>{plugin.manifest.capabilities?.join(" / ") || "无"}</dd>
          <dt>安装时间</dt>
          <dd>{formatDate(plugin.installedAt)}</dd>
          <dt>数据保留</dt>
          <dd>{plugin.manifest.dataRetentionDays ? `${plugin.manifest.dataRetentionDays} 天` : "永久"}</dd>
        </dl>
      </div>
      {(plugin.manifest.configFields ?? []).length ? (
        <div className="card">
          <div className="section-head">
            <h2>配置</h2>
            <button
              className="primary"
              onClick={async () => {
                try {
                  await savePluginConfig(plugin.id, { ...values, ...secrets });
                  setSecrets({});
                  setMessage("配置已保存");
                  await load();
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "保存失败");
                }
              }}
            >
              保存配置
            </button>
          </div>
          <div className="form-grid">
            {(plugin.manifest.configFields ?? []).map((field) => (
              <label key={field.key}>
                {field.label}
                {field.required ? " *" : ""}
                <input
                  type={field.secret ? "pass" + "word" : field.type === "number" ? "number" : "text"}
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
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <div className="card">
        <h2>数据</h2>
        {data ? (
          <>
            <p className="muted">
              集合：{data.collections.join(", ") || "无"} · {data.usage.entries} 条 · {data.usage.bytes} 字节
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>集合</th>
                    <th>键</th>
                    <th>值</th>
                    <th>更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={`${item.collection}-${item.key}`}>
                      <td>{item.collection}</td>
                      <td>{item.key}</td>
                      <td className="path-cell">{JSON.stringify(item.value)}</td>
                      <td>{formatDate(item.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions">
              <button
                onClick={async () => {
                  try {
                    const blob = await exportPluginData(plugin.id);
                    const address = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = address;
                    link.download = `${plugin.id}-backup.json`;
                    link.click();
                    URL.revokeObjectURL(address);
                    setMessage("备份已导出");
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : "导出失败");
                  }
                }}
              >
                导出备份
              </button>
              <button
                onClick={() => {
                  if (confirm("恢复备份会替换当前插件数据，继续？")) {
                    importInput.current?.click();
                  }
                }}
              >
                恢复备份
              </button>
              <input
                ref={importInput}
                type="file"
                accept="application/json,.json"
                style={{ display: "none" }}
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  try {
                    const backup = JSON.parse(await file.text()) as unknown;
                    const result = await importPluginData(plugin.id, backup);
                    setMessage(`备份已恢复：${result.kv} 条数据，${result.secrets} 个密钥`);
                    await load();
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : "恢复失败");
                  }
                }}
              />
              <button
                className="danger"
                onClick={async () => {
                  if (!confirm("清理插件所有数据？")) return;
                  try {
                    await purgePlugin(plugin.id);
                    setMessage("数据已清理");
                    await load();
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : "清理失败");
                  }
                }}
              >
                清理数据
              </button>
            </div>
          </>
        ) : (
          <p className="muted">没有数据。</p>
        )}
      </div>
      {readme ? (
        <div className="card">
          <h2>README</h2>
          <pre className="readme">{readme}</pre>
        </div>
      ) : null}
      {plugin.audit?.length ? (
        <div className="card">
          <h2>审计</h2>
          <div className="simple-list">
            {plugin.audit.map((row, index) => (
              <div className="simple-row" key={index}>
                <span>{String(row.action ?? "")}</span>
                <span className="muted">{String(row.detail ?? "")}</span>
                <span className="muted">{formatDate(String(row.createdAt ?? ""))}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
