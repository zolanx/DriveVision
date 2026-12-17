import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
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
import { ErrorBox, Loading, formatDate } from "../ui";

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
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [tab, setTab] = useState<"installed" | "repositories">("installed");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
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
      setMessage("插件已安装");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "安装失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>插件</h1>
          <p className="muted">内置插件由 Go 宿主运行；第三方 WASM 插件包通过沙箱托管界面与数据。</p>
        </div>
        <label className="button primary">
          {busy === "upload" ? "安装中…" : "安装本地插件"}
          <input type="file" accept=".zip" hidden onChange={(event) => upload(event.target.files?.[0])} />
        </label>
      </header>
      <div className="tabs">
        <button className={tab === "installed" ? "active" : ""} onClick={() => setTab("installed")}>
          已安装 {plugins.length}
        </button>
        <button className={tab === "repositories" ? "active" : ""} onClick={() => setTab("repositories")}>
          插件仓库 {repositories.length}
        </button>
      </div>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : tab === "installed" ? (
        plugins.length === 0 ? (
          <div className="card empty">
            <h2>还没有插件</h2>
            <p className="muted">上传 manifest.json、plugin.wasm 和 ui/ 组成的 zip 包。</p>
          </div>
        ) : (
          <div className="plugin-list">
            {plugins.map((plugin) => (
              <article className="card plugin-card" key={plugin.id}>
                <div className="plugin-head">
                  <div className="plugin-title">
                    <img src={`/api/plugins/${plugin.id}/icon`} alt="" onError={(event) => (event.currentTarget.style.display = "none")} />
                    <div>
                      <h2>{plugin.manifest.name}</h2>
                      <p className="muted">
                        {plugin.id} · v{plugin.version} · {plugin.source}
                      </p>
                    </div>
                  </div>
                  <span className={`badge ${plugin.enabled ? "ok" : ""}`}>{plugin.enabled ? "已启用" : "已停用"}</span>
                </div>
                <p className="muted">{plugin.manifest.description || "没有描述。"}</p>
                <p className="muted">
                  能力：{plugin.manifest.capabilities?.join(" / ") || "无"} · 安装于 {formatDate(plugin.installedAt)}
                </p>
                <div className="actions">
                  {plugin.manifest.activation === "toggle" ? (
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
                  ) : null}
                  <button
                    onClick={async () => {
                      try {
                        const result = await runPlugin(plugin.id);
                        setMessage(`插件返回：${result.result}`);
                        await load();
                      } catch (caught) {
                        setError(caught instanceof Error ? caught.message : "运行失败");
                      }
                    }}
                  >
                    运行
                  </button>
                  <Link className="button" to={`/plugins/${plugin.id}`}>
                    管理
                  </Link>
                  {plugin.manifest.ui?.entry ? (
                    <Link className="button" to={`/plugins/${plugin.id}/view`}>
                      打开界面
                    </Link>
                  ) : null}
                  <button
                    onClick={async () => {
                      if (!confirm("清理插件数据？")) return;
                      try {
                        await purgePlugin(plugin.id);
                        setMessage("插件数据已清理");
                      } catch (caught) {
                        setError(caught instanceof Error ? caught.message : "清理失败");
                      }
                    }}
                  >
                    清理数据
                  </button>
                  {plugin.source !== "builtin" ? (
                    <button
                      className="danger"
                      onClick={async () => {
                        const retain = confirm("卸载时保留数据？点击“确定”保留，点击“取消”同时清除数据。");
                        try {
                          await uninstallPlugin(plugin.id, retain);
                          setMessage("插件已卸载");
                          await load();
                        } catch (caught) {
                          setError(caught instanceof Error ? caught.message : "卸载失败");
                        }
                      }}
                    >
                      卸载
                    </button>
                  ) : null}
                </div>
                {plugin.lastRunStatus ? (
                  <p className="muted">
                    上次运行：{plugin.lastRunStatus} · {plugin.lastRunMessage ?? ""}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        )
      ) : (
        <div className="stack">
          <form
            className="toolbar card"
            onSubmit={async (event: FormEvent) => {
              event.preventDefault();
              try {
                await addRepository(repositoryUrl);
                setRepositoryUrl("");
                setMessage("仓库已添加");
                await load();
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "添加失败");
              }
            }}
          >
            <input
              value={repositoryUrl}
              onChange={(event) => setRepositoryUrl(event.target.value)}
              placeholder="https://github.com/owner/repo"
            />
            <button className="primary" type="submit">
              添加仓库
            </button>
          </form>
          {repositories.map((repository) => (
            <article className="card" key={repository.id}>
              <div className="section-head">
                <div>
                  <h2>{repository.label}</h2>
                  <p className="muted">
                    {repository.pluginCount} 个插件 · 更新于 {formatDate(repository.fetchedAt)}
                    {repository.error ? ` · ${repository.error}` : ""}
                  </p>
                </div>
                <div className="actions">
                  <button
                    onClick={async () => {
                      try {
                        await refreshRepository(repository.id);
                        await load();
                      } catch (caught) {
                        setError(caught instanceof Error ? caught.message : "刷新失败");
                      }
                    }}
                  >
                    刷新
                  </button>
                  <button
                    className="danger"
                    onClick={async () => {
                      if (!confirm(`移除仓库 ${repository.label}？`)) return;
                      try {
                        await deleteRepository(repository.id);
                        await load();
                      } catch (caught) {
                        setError(caught instanceof Error ? caught.message : "移除失败");
                      }
                    }}
                  >
                    移除
                  </button>
                </div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>插件</th>
                      <th>版本</th>
                      <th>说明</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(repository.plugins ?? {}).map(([pluginId, entry]) => (
                      <tr key={pluginId}>
                        <td>
                          {entry.name}
                          <span className="muted"> · {pluginId}</span>
                        </td>
                        <td>{entry.version}</td>
                        <td className="path-cell">{entry.description}</td>
                        <td>
                          <button
                            disabled={!entry.release}
                            onClick={async () => {
                              try {
                                await installRepositoryPlugin(repository.id, pluginId);
                                setMessage(`已安装 ${entry.name}`);
                                await load();
                              } catch (caught) {
                                setError(caught instanceof Error ? caught.message : "安装失败");
                              }
                            }}
                          >
                            安装
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
