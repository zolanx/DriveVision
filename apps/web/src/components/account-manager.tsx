"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent
} from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Cookie,
  Database,
  LoaderCircle,
  Pencil,
  Power,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Unlink,
  X
} from "lucide-react";
import {
  PAN115_QR_CLIENTS,
  getCloudClientDefinition,
  cloudClientCredentialPlaceholder,
  type Pan115QrClient,
  type DriveOrder,
  type CloudClientId
} from "@drivevision/core";
import type {
  CloudAccountSummary,
  CloudClientSummary
} from "@/lib/cloud-accounts.server";
import {
  clampPercent,
  formatBytes,
  formatDate
} from "@/lib/format";
import { SelectMenu } from "@/components/select-menu";
import { DriveOrderSettings } from "@/components/drive-order-settings";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CloudClientCard } from "@/components/cloud-client-card";
import { useToast } from "@/components/toast";

const PAN115_QR_OPTIONS = PAN115_QR_CLIENTS.map((item) => ({
  value: item.id,
  label: item.label
}));

type QrStatus = "idle" | "waiting" | "scanned";

export function AccountManager({
  accounts,
  clients,
  initialDriveOrder
}: {
  accounts: CloudAccountSummary[];
  clients: CloudClientSummary[];
  initialDriveOrder: DriveOrder;
}) {
  const router = useRouter();
  const toast = useToast();
  const [cloudClientId, setCloudClientId] = useState<CloudClientId | null>(null);
  const [mode, setMode] = useState<"qr" | "cookie">("qr");
  const [client, setClient] = useState<Pan115QrClient>("alipaymini");
  const [qr, setQr] = useState<{ sessionId: string; svg: string } | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatus>("idle");
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cookie, setCookie] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [busyClientId, setBusyClientId] = useState<string | null>(null);
  const polling = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeSession = useRef<string | null>(null);
  const actionVersion = useRef(0);

  const definition = cloudClientId ? getCloudClientDefinition(cloudClientId) : null;
  const supportsCookie = cloudClientId === "quark" || cloudClientId === "uc";
  const enabledClients = clients.filter((item) => item.enabled);
  const disabledClients = clients.filter((item) => !item.enabled);

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, []);

  useEffect(() => {
    if (!cloudClientId) {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeLogin();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [cloudClientId]);

  function stopPolling() {
    if (polling.current) {
      clearInterval(polling.current);
      polling.current = null;
    }
    activeSession.current = null;
  }

  function openLogin(nextCloudClientId: CloudClientId) {
    const client = clients.find((item) => item.id === nextCloudClientId);
    if (!client?.enabled || !client.available) {
      return;
    }
    actionVersion.current += 1;
    stopPolling();
    setCloudClientId(nextCloudClientId);
    setMode("qr");
    setClient("alipaymini");
    setQr(null);
    setQrStatus("idle");
    setCookie("");
    setDisplayName("");
    setStarting(false);
    setSaving(false);
    setError("");
  }

  async function toggleClient(client: CloudClientSummary) {
    setBusyClientId(client.id);
    try {
      const response = await fetch(`/api/cloud-clients/${client.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !client.enabled })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "客户端状态更新失败。");
        return;
      }
      toast.success(
        client.enabled
          ? `${client.name}客户端已禁用，从下一次任务开始不再使用。`
          : `${client.name}客户端已启用。`
      );
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setBusyClientId(null);
    }
  }

  function closeLogin() {
    actionVersion.current += 1;
    stopPolling();
    setCloudClientId(null);
    setQr(null);
    setQrStatus("idle");
    setStarting(false);
    setSaving(false);
    setError("");
  }

  function selectMode(nextMode: "qr" | "cookie") {
    if (nextMode === mode) {
      return;
    }
    actionVersion.current += 1;
    stopPolling();
    setMode(nextMode);
    setQr(null);
    setQrStatus("idle");
    setStarting(false);
    setError("");
  }

  function changeClient(nextClient: Pan115QrClient) {
    if (nextClient === client) {
      return;
    }
    actionVersion.current += 1;
    stopPolling();
    setClient(nextClient);
    setQr(null);
    setQrStatus("idle");
    setStarting(false);
    setError("");
  }

  async function startQr() {
    if (!cloudClientId) {
      return;
    }
    const version = ++actionVersion.current;
    stopPolling();
    setStarting(true);
    setError("");
    setQr(null);
    setQrStatus("idle");
    try {
      const response = await fetch("/api/cloud-accounts/qr/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cloudClientId,
          client: cloudClientId === "pan115" ? client : undefined
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { sessionId: string; svg: string };
        error?: { message?: string };
      };
      if (version !== actionVersion.current) {
        return;
      }
      if (!response.ok || !payload.ok || !payload.data) {
        setError(payload.error?.message ?? "二维码获取失败。");
        return;
      }
      setQr(payload.data);
      setQrStatus("waiting");
      beginPolling(payload.data.sessionId, version);
    } catch {
      if (version === actionVersion.current) {
        setError("网络请求失败，请稍后重试。");
      }
    } finally {
      if (version === actionVersion.current) {
        setStarting(false);
      }
    }
  }

  function beginPolling(sessionId: string, version: number) {
    stopPolling();
    activeSession.current = sessionId;
    let inFlight = false;
    polling.current = setInterval(async () => {
      if (
        inFlight ||
        activeSession.current !== sessionId ||
        version !== actionVersion.current
      ) {
        return;
      }
      inFlight = true;
      try {
        const response = await fetch("/api/cloud-accounts/qr/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId })
        });
        const payload = (await response.json()) as {
          ok: boolean;
          data?: {
            status: "pending" | "scanned" | "expired" | "success";
            account?: CloudAccountSummary;
          };
          error?: { message?: string };
        };
        if (
          activeSession.current !== sessionId ||
          version !== actionVersion.current
        ) {
          return;
        }
        if (!response.ok || !payload.ok || !payload.data) {
          stopPolling();
          setError(payload.error?.message ?? "扫码状态查询失败。");
          return;
        }
        if (payload.data.status === "success") {
          const accountName =
            payload.data.account?.displayName ??
            (definition ? `${definition.name}账号` : "网盘账号");
          stopPolling();
          setCloudClientId(null);
          setQr(null);
          toast.success(`已登录 ${accountName}`);
          router.refresh();
          return;
        }
        if (payload.data.status === "expired") {
          stopPolling();
          setQr(null);
          setQrStatus("idle");
          setError("二维码已过期，请重新生成。");
          return;
        }
        setQrStatus(
          payload.data.status === "scanned" ? "scanned" : "waiting"
        );
      } catch {
        if (activeSession.current === sessionId) {
          stopPolling();
          setError("扫码状态查询失败，请重新生成二维码。");
        }
      } finally {
        inFlight = false;
      }
    }, 2_000);
  }

  async function submitCookie(event: FormEvent) {
    event.preventDefault();
    if (!cloudClientId) {
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/cloud-accounts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cloudClientId,
          credential: cookie,
          credentialType: "cookie",
          displayName: displayName.trim() || undefined
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: CloudAccountSummary;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "账号登录失败。");
        return;
      }
      setCloudClientId(null);
      setCookie("");
      setDisplayName("");
      toast.success(
        `已登录 ${payload.data?.displayName ?? `${definition?.name ?? "网盘"}账号`}`
      );
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="accounts-page">
      <section className="accounts-section">
        <div className="accounts-section-head">
          <div>
            <h2>网盘客户端</h2>
            <p>
              启用后可登录账号；禁用后从下一次任务开始不再使用，账号和文件保留。
            </p>
          </div>
        </div>
        <div className="account-client-grid">
          {enabledClients.map((item) => (
            <CloudClientCard
              key={item.id}
              client={item}
              busy={busyClientId === item.id}
              onOpen={() => openLogin(item.id)}
              onToggle={() => toggleClient(item)}
            />
          ))}
        </div>
        {enabledClients.length === 0 ? (
          <div className="account-empty">
            <span className="account-empty-icon">
              <Power size={22} />
            </span>
            <div>
              <strong>还没有启用的网盘客户端</strong>
              <span>从下方启用一个客户端，然后登录账号。</span>
            </div>
          </div>
        ) : null}
      </section>

      {disabledClients.length > 0 ? (
        <section className="accounts-section">
          <div className="accounts-section-head">
            <div>
              <h2>已禁用的客户端</h2>
              <p>
                禁用不影响已有账号和文件；重新启用后，过期账号仍需重新登录。
              </p>
            </div>
          </div>
          <div className="account-client-grid">
            {disabledClients.map((item) => (
              <CloudClientCard
                key={item.id}
                client={item}
                busy={busyClientId === item.id}
                onOpen={() => openLogin(item.id)}
                onToggle={() => toggleClient(item)}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="accounts-section">
        <div className="accounts-section-head">
          <div>
            <h2>已登录账号</h2>
            <p>管理账号名称、登录状态和网盘容量。</p>
          </div>
          {accounts.length > 0 ? (
            <span className="section-count">{accounts.length}</span>
          ) : null}
        </div>
        {accounts.length > 0 ? (
          <div className="account-card-grid">
            {accounts.map((account) => (
              <AccountCard key={account.id} account={account} />
            ))}
          </div>
        ) : (
          <div className="account-empty">
            <span className="account-empty-icon">
              <Database size={22} />
            </span>
            <div>
              <strong>登录后在这里管理账号</strong>
              <span>从上方选择网盘，登录成功后会显示账号信息与容量。</span>
            </div>
          </div>
        )}
      </section>

      <DriveOrderSettings
        accounts={accounts.map((account) => ({
          id: account.id,
          cloudClientId: account.cloudClientId,
          displayName: account.displayName
        }))}
        initialOrder={initialDriveOrder}
      />

      {cloudClientId && definition ? (
        <div className="account-modal-layer">
          <button
            className="account-modal-backdrop"
            type="button"
            aria-label="关闭登录弹窗"
            onClick={closeLogin}
          />
          <section
            className="account-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-modal-title"
          >
            <header className="account-modal-head">
              <div className="account-modal-brand">
                <span
                  className="account-drive-mark"
                  style={{ background: definition.accent }}
                >
                  {definition.mark}
                </span>
                <div>
                  <span className="account-modal-kicker">登录网盘</span>
                  <h2 id="account-modal-title">登录 {definition.name}</h2>
                </div>
              </div>
              <button
                className="account-modal-close"
                type="button"
                aria-label="关闭登录弹窗"
                onClick={closeLogin}
              >
                <X size={17} />
              </button>
            </header>

            <div className="account-modal-body">
              {supportsCookie ? (
                <div
                  className="account-modal-mode-tabs"
                  role="group"
                  aria-label="登录方式"
                >
                  <button
                    className={mode === "qr" ? "is-active" : ""}
                    type="button"
                    aria-pressed={mode === "qr"}
                    onClick={() => selectMode("qr")}
                  >
                    <QrCode size={15} />
                    扫码登录
                  </button>
                  <button
                    className={mode === "cookie" ? "is-active" : ""}
                    type="button"
                    aria-pressed={mode === "cookie"}
                    onClick={() => selectMode("cookie")}
                  >
                    <Cookie size={15} />
                    Cookie 登录
                  </button>
                </div>
              ) : (
                <div className="account-modal-note">
                  <QrCode size={14} />
                  {definition.name}仅支持扫码登录
                </div>
              )}

              {mode === "qr" ? (
                <>
                  {cloudClientId === "pan115" ? (
                    <div className="account-client-row">
                      <div className="account-client-copy">
                        <label htmlFor="account-qr-client">扫码客户端</label>
                        <span id="account-qr-client-hint">
                          选择二维码对应的 115 客户端
                        </span>
                      </div>
                      <div className="account-client-field">
                        <SelectMenu
                          id="account-qr-client"
                          value={client}
                          onValueChange={(value) =>
                            changeClient(value as Pan115QrClient)
                          }
                          options={PAN115_QR_OPTIONS}
                          ariaLabel="扫码客户端"
                          ariaDescribedBy="account-qr-client-hint"
                        />
                      </div>
                    </div>
                  ) : null}

                  <div className="account-qr-layout">
                    <div className="account-qr-box">
                      {qr ? (
                        <div
                          className="account-qr-code"
                          dangerouslySetInnerHTML={{ __html: qr.svg }}
                        />
                      ) : (
                        <div className="account-qr-placeholder">
                          <QrCode size={34} />
                          <span>二维码</span>
                        </div>
                      )}
                    </div>
                    <div className="account-qr-copy">
                      <span
                        className={`account-qr-status ${
                          qrStatus === "scanned" ? "is-scanned" : ""
                        }`}
                      >
                        {qrStatus === "scanned"
                          ? "已扫码，请在手机确认"
                          : qrStatus === "waiting"
                            ? "等待扫码"
                            : "准备登录"}
                      </span>
                      <p className="account-qr-tip">
                        {qrTip(cloudClientId, client)}
                      </p>
                      <button
                        className="button-secondary account-qr-button"
                        type="button"
                        onClick={startQr}
                        disabled={starting}
                      >
                        {starting ? (
                          <LoaderCircle className="spinner" size={14} />
                        ) : (
                          <RefreshCw size={14} />
                        )}
                        {starting
                          ? "获取中"
                          : qr
                            ? "刷新二维码"
                            : "生成二维码"}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <form className="account-cookie-form" onSubmit={submitCookie}>
                  <div className="field">
                    <label htmlFor="account-display-name">账号名称（可选）</label>
                    <input
                      id="account-display-name"
                      value={displayName}
                      maxLength={100}
                      placeholder={`例如：${definition.name}主账号`}
                      onChange={(event) => setDisplayName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="account-cookie">登录 Cookie</label>
                    <textarea
                      id="account-cookie"
                      value={cookie}
                      required
                      spellCheck={false}
                      placeholder={cloudClientCredentialPlaceholder(
                        cloudClientId,
                        "cookie"
                      )}
                      onChange={(event) => setCookie(event.target.value)}
                    />
                    <span className="field-hint">{cookieHint(cloudClientId)}</span>
                  </div>
                  <button
                    className="button account-cookie-submit"
                    type="submit"
                    disabled={saving || cookie.trim().length < 20}
                  >
                    {saving ? (
                      <LoaderCircle className="spinner" size={15} />
                    ) : (
                      <ShieldCheck size={15} />
                    )}
                    {saving ? "校验中" : "校验并登录"}
                  </button>
                </form>
              )}

              {error ? (
                <div className="error-box" role="alert">
                  {error}
                </div>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function AccountCard({ account }: { account: CloudAccountSummary }) {
  const router = useRouter();
  const definition = getCloudClientDefinition(account.cloudClientId);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(account.displayName);
  const [busy, setBusy] = useState<"rename" | "refresh" | "delete" | null>(
    null
  );
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [error, setError] = useState("");
  const free =
    account.quotaTotal !== null && account.quotaUsed !== null
      ? Math.max(0, account.quotaTotal - account.quotaUsed)
      : null;
  const usagePercent =
    account.quotaTotal && account.quotaUsed !== null
      ? clampPercent((account.quotaUsed / account.quotaTotal) * 100)
      : 0;

  useEffect(() => {
    if (!editing) {
      setName(account.displayName);
    }
  }, [account.displayName, editing]);

  function startEditing() {
    setName(account.displayName);
    setError("");
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setName(account.displayName);
    setError("");
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) {
      setError("账号名称不能为空。");
      return;
    }
    if (nextName === account.displayName) {
      cancelEditing();
      return;
    }
    setBusy("rename");
    setError("");
    try {
      const response = await fetch(`/api/cloud-accounts/${account.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: nextName })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "名称保存失败。");
        return;
      }
      setEditing(false);
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setBusy(null);
    }
  }

  async function refreshAccount() {
    setBusy("refresh");
    setError("");
    try {
      const response = await fetch(`/api/cloud-accounts/${account.id}/refresh`, {
        method: "POST"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "刷新失败。");
        return;
      }
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setBusy(null);
    }
  }

  async function removeAccount() {
    setBusy("delete");
    setError("");
    try {
      const response = await fetch(`/api/cloud-accounts/${account.id}`, {
        method: "DELETE"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "解绑失败。");
        return;
      }
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="account-card">
      <div className="account-card-head">
        <span
          className="account-drive-mark"
          style={{ background: definition.accent }}
        >
          {definition.mark}
        </span>
        <div className="account-card-identity">
          {editing ? (
            <form className="account-name-form" onSubmit={saveName}>
              <input
                value={name}
                maxLength={100}
                autoFocus
                required
                aria-label="账号名称"
                disabled={busy === "rename"}
                onChange={(event) => {
                  setName(event.target.value);
                  setError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelEditing();
                  }
                }}
              />
              <button
                className="account-icon-button is-save"
                type="submit"
                aria-label="保存账号名称"
                disabled={busy === "rename"}
              >
                {busy === "rename" ? (
                  <LoaderCircle className="spinner" size={12} />
                ) : (
                  <Check size={13} strokeWidth={2.6} />
                )}
              </button>
              <button
                className="account-icon-button"
                type="button"
                aria-label="取消修改名称"
                onClick={cancelEditing}
                disabled={busy === "rename"}
              >
                <X size={13} />
              </button>
            </form>
          ) : (
            <h3 title={account.displayName}>{account.displayName}</h3>
          )}
          <div className="account-card-subline">
            <span className={`account-status ${account.effectiveStatus}`}>
              {statusLabel(account)}
            </span>
            <span>{definition.name}</span>
          </div>
        </div>
      </div>

      <dl className="account-card-facts">
        <div>
          <dt>账号 ID</dt>
          <dd className="mono">{account.maskedAccountId ?? "未获取"}</dd>
        </div>
        <div>
          <dt>绑定日期</dt>
          <dd>{formatDate(account.createdAt)}</dd>
        </div>
      </dl>

      <div className="account-card-quota">
        <div className="account-quota-values">
          <div className="account-quota-value">
            <strong>{formatBytes(free)}</strong>
            <span>剩余容量</span>
          </div>
          <div className="account-quota-value is-total">
            <strong>{formatBytes(account.quotaTotal)}</strong>
            <span>总容量</span>
          </div>
        </div>
        <div
          className="account-quota-bar"
          role="progressbar"
          aria-label={`${account.displayName}空间使用`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(usagePercent)}
        >
          <span
            className={usagePercent >= 80 ? "is-warning" : ""}
            style={{ width: `${usagePercent}%` }}
          />
        </div>
      </div>

      {error ? <div className="error-box">{error}</div> : null}

      <div className="account-card-actions">
        <button
          className="account-card-action"
          type="button"
          onClick={startEditing}
          disabled={busy !== null || !account.clientEnabled}
        >
          <Pencil size={13} />
          改名
        </button>
        <button
          className="account-card-action"
          type="button"
          onClick={refreshAccount}
          disabled={busy !== null || !account.clientEnabled}
        >
          {busy === "refresh" ? (
            <LoaderCircle className="spinner" size={13} />
          ) : (
            <RefreshCw size={13} />
          )}
          刷新
        </button>
        <button
          className="account-card-action is-danger"
          type="button"
          onClick={() => setRemoveConfirmOpen(true)}
          disabled={busy !== null || !account.clientEnabled}
        >
          {busy === "delete" ? (
            <LoaderCircle className="spinner" size={13} />
          ) : (
            <Unlink size={13} />
          )}
          解绑
        </button>
      </div>
      <ConfirmDialog
        open={removeConfirmOpen}
        onOpenChange={setRemoveConfirmOpen}
        title={`解绑「${account.displayName}」？`}
        description={
          account.fileCount > 0
            ? "该账号已有入库文件，解绑后将停用账号而不是删除记录，已有文件不受影响。"
            : "确认解绑该网盘账号？解绑后可重新登录。"
        }
        confirmLabel="解绑账号"
        destructive
        onConfirm={removeAccount}
      />
    </article>
  );
}

function statusLabel(account: CloudAccountSummary): string {
  if (account.status === "expired") {
    return "登录失效";
  }
  if (!account.clientEnabled) {
    return "客户端已禁用";
  }
  if (!account.clientAvailable) {
    return "客户端待接入";
  }
  if (account.effectiveStatus === "connected") {
    return "已连接";
  }
  return "不可用";
}

function qrTip(cloudClientId: CloudClientId, client: Pan115QrClient): string {
  if (cloudClientId === "pan115") {
    const item = PAN115_QR_CLIENTS.find((entry) => entry.id === client);
    const label = (item?.label ?? "115 客户端").replace(/（[^）]+）/g, "");
    return `打开 ${label} 扫描二维码，并在手机端确认登录。`;
  }
  if (cloudClientId === "quark") {
    return "打开夸克 App 扫描二维码，并在手机端确认登录。";
  }
  return "打开 UC 网盘 App 扫描二维码，并在手机端确认登录。";
}

function cookieHint(cloudClientId: CloudClientId): string {
  if (cloudClientId === "quark") {
    return "在浏览器登录 pan.quark.cn，从开发者工具的网络请求中复制完整 Cookie。";
  }
  if (cloudClientId === "uc") {
    return "在浏览器登录 drive.uc.cn，从开发者工具的网络请求中复制完整 Cookie。";
  }
  return "在浏览器登录对应网盘，从开发者工具的网络请求中复制完整 Cookie。";
}
