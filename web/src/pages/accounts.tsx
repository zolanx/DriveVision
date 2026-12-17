import { FormEvent, useEffect, useState } from "react";
import {
  createCloudAccount,
  deleteCloudAccount,
  listCloudAccounts,
  listCloudClients,
  qrPoll,
  qrStart,
  refreshCloudAccount,
  setCloudClientEnabled,
  type CloudAccount,
  type CloudClient
} from "../api";
import { ErrorBox, Loading, StatusBadge, formatBytes } from "../ui";

export default function AccountsPage() {
  const [clients, setClients] = useState<CloudClient[]>([]);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [clientId, setClientId] = useState("");
  const [credential, setCredential] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [qr, setQr] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = () => {
    setLoading(true);
    Promise.all([listCloudClients(), listCloudAccounts()])
      .then(([clientResult, accountResult]) => {
        setClients(clientResult.clients ?? []);
        setAccounts(accountResult ?? []);
        if (!clientId && clientResult.clients?.length) {
          setClientId(clientResult.clients[0].id);
        }
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("bind");
    setError("");
    setMessage("");
    try {
      await createCloudAccount({
        cloudClientId: clientId,
        credential,
        credentialType: "cookie",
        displayName
      });
      setCredential("");
      setDisplayName("");
      setMessage("账号已绑定");
      load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "绑定失败");
    } finally {
      setBusy("");
    }
  };

  const startQR = async () => {
    setBusy("qr");
    setError("");
    setQr(null);
    try {
      const result = await qrStart(clientId);
      setQr(result);
      const sessionId = String(result.sessionId ?? result.session_id ?? "");
      if (sessionId) {
        const timer = window.setInterval(async () => {
          try {
            const status = await qrPoll(clientId, sessionId);
            setQr(status);
            const state = String(status.status ?? status.state ?? "");
            if (["confirmed", "success", "connected", "done"].includes(state)) {
              window.clearInterval(timer);
              setMessage("扫码登录成功");
              load();
            }
            if (["expired", "failed", "error"].includes(state)) {
              window.clearInterval(timer);
              setError("二维码已过期，请重试");
            }
          } catch {
            window.clearInterval(timer);
          }
        }, 2000);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "二维码登录不可用");
    } finally {
      setBusy("");
    }
  };

  const current = clients.find((client) => client.id === clientId);

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>网盘账号</h1>
          <p className="muted">绑定网盘后，巡检才能把分享转存到目标账号。</p>
        </div>
        <button onClick={load}>刷新</button>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : (
        <>
          <div className="card">
            <h2>客户端</h2>
            <div className="client-grid">
              {clients.map((client) => (
                <div className="client-item" key={client.id}>
                  <span className="client-mark" style={{ background: client.accent }}>
                    {client.mark}
                  </span>
                  <div>
                    <strong>{client.name}</strong>
                    <p className="muted">{client.description}</p>
                  </div>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={client.enabled}
                      onChange={async (event) => {
                        try {
                          await setCloudClientEnabled(client.id, event.target.checked);
                          load();
                        } catch (caught) {
                          setError(caught instanceof Error ? caught.message : "切换失败");
                        }
                      }}
                    />
                    启用
                  </label>
                </div>
              ))}
            </div>
          </div>
          <form className="card form" onSubmit={submit}>
            <h2>绑定账号</h2>
            <label>
              客户端
              <select value={clientId} onChange={(event) => setClientId(event.target.value)}>
                {clients.map((client) => (
                  <option value={client.id} key={client.id}>
                    {client.name}
                    {client.available ? "" : "（插件未安装）"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              显示名称
              <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="可选" />
            </label>
            <label>
              Cookie / 凭据
              <textarea
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
                placeholder={current ? `${current.name} 的完整 Cookie` : ""}
                rows={4}
              />
            </label>
            <div className="actions">
              <button className="primary" type="submit" disabled={busy !== ""}>
                {busy === "bind" ? "绑定中…" : "绑定"}
              </button>
              {current?.loginMethods.includes("qr") ? (
                <button type="button" onClick={startQR} disabled={busy !== ""}>
                  {busy === "qr" ? "获取中…" : "扫码登录"}
                </button>
              ) : null}
            </div>
            {qr ? (
              <div className="qr-box">
                {typeof qr.svg === "string" ? (
                  <div className="qr-code" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                ) : typeof qr.qrUrl === "string" ? (
                  <a href={qr.qrUrl} target="_blank" rel="noreferrer">
                    打开扫码页面
                  </a>
                ) : (
                  <pre>{JSON.stringify(qr, null, 2)}</pre>
                )}
              </div>
            ) : null}
          </form>
          <div className="card">
            <h2>已绑定账号</h2>
            {accounts.length === 0 ? (
              <p className="muted">还没有绑定账号。</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>账号</th>
                      <th>客户端</th>
                      <th>状态</th>
                      <th>容量</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.map((account) => (
                      <tr key={account.id}>
                        <td>{account.displayName}</td>
                        <td>{clients.find((client) => client.id === account.cloudClientId)?.name ?? account.cloudClientId}</td>
                        <td>
                          <StatusBadge status={account.status} />
                        </td>
                        <td>
                          {account.quotaUsed !== null && account.quotaTotal !== null
                            ? `${formatBytes(account.quotaUsed)} / ${formatBytes(account.quotaTotal)}`
                            : "-"}
                        </td>
                        <td>
                          <div className="actions">
                            <button
                              onClick={async () => {
                                try {
                                  await refreshCloudAccount(account.id);
                                  setMessage("账号信息已刷新");
                                  load();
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
                                if (!confirm(`删除账号 ${account.displayName}？`)) return;
                                try {
                                  await deleteCloudAccount(account.id);
                                  setMessage("账号已删除");
                                  load();
                                } catch (caught) {
                                  setError(caught instanceof Error ? caught.message : "删除失败");
                                }
                              }}
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
