import { usePageActive } from "@/lib/page-lifecycle";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Cookie,
  Database,
  GripVertical,
  KeyRound,
  LoaderCircle,
  LogIn,
  Pencil,
  Power,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Unlink
} from "lucide-react";
import {
  createCloudAccount,
  deleteCloudAccount,
  listCloudAccounts,
  listCloudClients,
  qrPoll,
  refreshCloudAccount,
  setCloudOrder,
  startCloudLoginQR,
  updateCloudAccount,
  type CloudAccount,
  type CloudClient
} from "../api";
import { ErrorBox, Loading, formatBytes, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";

type LoginMode = "qr" | "manual";
type QrStatus = "idle" | "waiting" | "scanned";

interface DriveOrder {
  cloudClientOrder: string[];
  accountOrder: string[];
}

export default function AccountsPage() {
  const toast = useToast();
  const [clients, setClients] = useState<CloudClient[]>([]);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [order, setOrder] = useState<DriveOrder>({ cloudClientOrder: [], accountOrder: [] });
  const [savedOrder, setSavedOrder] = useState<DriveOrder>({ cloudClientOrder: [], accountOrder: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [savingOrder, setSavingOrder] = useState(false);
  const [loginClient, setLoginClient] = useState<CloudClient | null>(null);
  const [reconnectAccount, setReconnectAccount] = useState<CloudAccount | null>(null);
  const [mode, setMode] = useState<LoginMode>("qr");
  const [qrClient, setQrClient] = useState("");
  const [qr, setQr] = useState<Record<string, unknown> | null>(null);
  const [qrStatus, setQrStatus] = useState<QrStatus>("idle");
  const [credential, setCredential] = useState("");
  const pageActive = usePageActive();
  const [displayName, setDisplayName] = useState("");
  const pollingRef = useRef<number | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const actionVersionRef = useRef(0);

  const load = () => {
    setLoading(true);
    setError("");
    Promise.all([listCloudClients(), listCloudAccounts()])
      .then(([clientResult, accountResult]) => {
        setClients(clientResult.clients ?? []);
        setAccounts(accountResult ?? []);
        const nextOrder = normalizeOrder(clientResult.order, accountResult ?? []);
        setOrder(current => JSON.stringify(current) === JSON.stringify(savedOrder) ? nextOrder : current);
        setSavedOrder(nextOrder);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (pageActive) load();
  }, [pageActive]);

  useEffect(() => () => stopPolling(), []);

  const definition = loginClient;
  const canQr = definition?.loginMethods.includes("qr") ?? false;
  const manualType = definition ? firstManualType(definition) : null;
  const canManual = Boolean(manualType && definition?.loginMethods.includes(manualType));

  function stopPolling() {
    if (pollingRef.current !== null) {
      window.clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
    activeSessionRef.current = null;
  }

  function openLogin(client: CloudClient, target: CloudAccount | null = null) {
    if (!client.enabled || !client.available) return;
    actionVersionRef.current += 1;
    stopPolling();
    setLoginClient(client);
    setReconnectAccount(target);
    setMode(client.loginMethods.includes("qr") ? "qr" : "manual");
    setQrClient(client.qrClients?.[0]?.id ?? "");
    setQr(null);
    setQrStatus("idle");
    setCredential("");
    setDisplayName("");
    setBusy("");
    setError("");
  }

  function closeLogin() {
    actionVersionRef.current += 1;
    stopPolling();
    setLoginClient(null);
    setReconnectAccount(null);
    setQr(null);
    setQrStatus("idle");
    setBusy("");
  }

  function selectMode(nextMode: LoginMode) {
    if (nextMode === mode) return;
    actionVersionRef.current += 1;
    stopPolling();
    setMode(nextMode);
    setQr(null);
    setQrStatus("idle");
    setBusy("");
  }

  async function startQr() {
    if (!definition) return;
    const version = ++actionVersionRef.current;
    stopPolling();
    setBusy("qr");
    setError("");
    setQr(null);
    setQrStatus("idle");
    try {
      const result = await startCloudLoginQR({
        cloudClientId: definition.id,
        client: qrClient || undefined,
        reconnectAccountId: reconnectAccount?.id
      });
      if (version !== actionVersionRef.current) return;
      setQr(result);
      setQrStatus("waiting");
      const sessionId = String(result.sessionId ?? result.session_id ?? "");
      if (sessionId) beginPolling(sessionId, version);
    } catch (caught) {
      if (version === actionVersionRef.current) {
        toast.error(caught instanceof Error ? caught.message : "二维码获取失败。");
      }
    } finally {
      if (version === actionVersionRef.current) setBusy("");
    }
  }

  function beginPolling(sessionId: string, version: number) {
    stopPolling();
    activeSessionRef.current = sessionId;
    let inFlight = false;
    pollingRef.current = window.setInterval(async () => {
      if (!definition || inFlight || activeSessionRef.current !== sessionId || version !== actionVersionRef.current) {
        return;
      }
      inFlight = true;
      try {
        const status = await qrPoll(definition.id, sessionId);
        if (activeSessionRef.current !== sessionId || version !== actionVersionRef.current) return;
        const state = String(status.status ?? status.state ?? "");
        if (["confirmed", "success", "connected", "done"].includes(state)) {
          const name = String(status.displayName ?? reconnectAccount?.displayName ?? `${definition.name}账号`);
          stopPolling();
          setLoginClient(null);
          setReconnectAccount(null);
          setQr(null);
          toast.success(`${reconnectAccount ? "已重新登录" : "已登录"} ${name}`);
          load();
          return;
        }
        if (["expired", "failed", "error"].includes(state)) {
          stopPolling();
          setQr(null);
          setQrStatus("idle");
          toast.error("二维码已过期，请重新生成。");
          return;
        }
        setQrStatus(state === "scanned" ? "scanned" : "waiting");
      } catch (caught) {
        if (activeSessionRef.current === sessionId) {
          stopPolling();
          toast.error(caught instanceof Error ? caught.message : "扫码状态查询失败。");
        }
      } finally {
        inFlight = false;
      }
    }, 2000);
  }

  async function submitCredential(event: FormEvent) {
    event.preventDefault();
    if (!definition || !manualType) return;
    setBusy("bind");
    setError("");
    try {
      const account = await createCloudAccount({
        cloudClientId: definition.id,
        credential,
        credentialType: manualType,
        displayName: reconnectAccount ? undefined : displayName,
        reconnectAccountId: reconnectAccount?.id
      });
      const name = account.displayName ?? reconnectAccount?.displayName ?? `${definition.name}账号`;
      setLoginClient(null);
      setReconnectAccount(null);
      setCredential("");
      setDisplayName("");
      toast.success(`${reconnectAccount ? "已重新登录" : "已登录"} ${name}`);
      load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "账号登录失败。");
    } finally {
      setBusy("");
    }
  }

  async function saveOrder() {
    setSavingOrder(true);
    try {
      const result = await setCloudOrder(order);
      const nextOrder = normalizeOrder(result, accounts);
      setOrder(nextOrder);
      setSavedOrder(nextOrder);
      toast.success("巡检顺序已保存，将用于未指定目标账号的订阅。");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "顺序保存失败。");
    } finally {
      setSavingOrder(false);
    }
  }

  const groups = useMemo(() => groupAccounts(accounts, clients, order), [accounts, clients, order]);
  const orderDirty = JSON.stringify(order) !== JSON.stringify(savedOrder);

  return (
    <section className="space-y-5">
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : (
        <>
          <Card className="p-4">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2 className="m-0 text-[15px] font-semibold">网盘客户端</h2>
                <p className="mb-0 mt-1 text-xs text-ink-muted">点击客户端卡片登录。夸克、UC、光鸭和 123 的离线下载可在插件页按协议开启。</p>
              </div>
              <a className="text-xs text-ink-muted hover:text-ink" href="/plugins">
                插件页
              </a>
            </div>
            {clients.length === 0 ? (
              <EmptyHint icon={<Power className="size-5" />} title="还没有可用的网盘客户端" description="请先在插件页安装并启用网盘客户端。" />
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {clients.map((client) => {
                  const canOpen = client.enabled && client.available;
                  const status = !client.available
                    ? "客户端待接入"
                    : client.enabled
                      ? `${client.accountCount ?? 0} 个账号`
                      : "请在插件页启用";
                  return (
                    <button
                      className="flex flex-col gap-3 rounded-panel border border-line bg-surface-inset p-3 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-55"
                      key={client.id}
                      type="button"
                      disabled={!canOpen}
                      onClick={() => openLogin(client)}
                    >
                      <span className="flex items-center gap-3">
                        <span
                          className="grid size-9 shrink-0 place-items-center rounded-control text-sm font-semibold text-white"
                          style={{ background: client.accent }}
                        >
                          {client.mark}
                        </span>
                        <span className="min-w-0">
                          <strong className="block text-[13px]">{client.name}</strong>
                          <span className="block truncate text-[11px] text-ink-muted">{status}</span>
                        </span>
                      </span>
                      <span className="flex flex-wrap gap-1.5">
                        {loginMethodLabels(client.loginMethods).map((label) => (
                          <span className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[10px] text-ink-muted" key={label}>
                            {label === "扫码" ? <QrCode className="size-3" /> : label === "Cookie" ? <Cookie className="size-3" /> : <KeyRound className="size-3" />}
                            {label}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="m-0 text-[15px] font-semibold">已登录账号</h2>
                <p className="mb-0 mt-1 text-xs text-ink-muted">管理账号名称、登录状态和网盘容量。</p>
              </div>
              {accounts.length > 0 ? (
                <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-muted">{accounts.length}</span>
              ) : null}
            </div>
            {accounts.length === 0 ? (
              <EmptyHint icon={<Database className="size-5" />} title="登录后在这里管理账号" description="从上方选择网盘，登录成功后会显示账号信息与容量。" />
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {accounts.map((account) => (
                  <AccountCard
                    key={account.id}
                    account={account}
                    onRelogin={(target) => {
                      const client = clients.find((item) => item.id === target.cloudClientId);
                      if (client) openLogin(client, target);
                    }}
                    onChanged={load}
                  />
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <div className="mb-4">
              <h2 className="m-0 text-[15px] font-semibold">巡检顺序</h2>
              <p className="mb-0 mt-1 text-xs text-ink-muted">
                客户端从上到下搜索；同一客户端内按账号顺序选择写入账号。指定目标账号的订阅不受此顺序影响。
              </p>
            </div>
            {groups.length === 0 ? (
              <p className="m-0 text-[13px] text-ink-muted">登录网盘账号后可调整巡检顺序。</p>
            ) : (
              <div className="space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  {groups.map((group, groupIndex) => {
                    const client = group.client;
                    return (
                      <article className="rounded-panel border border-line bg-surface-inset p-3" key={group.cloudClientId}>
                        <header className="mb-2 flex items-center gap-2">
                          <span className="grid size-7 place-items-center rounded-control text-[11px] font-semibold text-white" style={{ background: client?.accent ?? "#64748b" }}>
                            {client?.mark ?? group.cloudClientId.slice(0, 2).toUpperCase()}
                          </span>
                          <span className="min-w-0 flex-1">
                            <strong className="block text-[13px]">{client?.name ?? group.cloudClientId}</strong>
                            <span className="text-[11px] text-ink-muted">{group.accounts.length} 个账号</span>
                          </span>
                          <MoveButtons
                            label={client?.name ?? group.cloudClientId}
                            canUp={groupIndex > 0}
                            canDown={groupIndex < groups.length - 1}
                            disabled={savingOrder}
                            onMove={(offset) => setOrder((current) => moveClient(current, groups, group.cloudClientId, offset))}
                          />
                        </header>
                        <div className="space-y-1.5">
                          {group.accounts.map((account, accountIndex) => (
                            <div className="flex items-center gap-2 rounded-control border border-line bg-surface px-2 py-1.5" key={account.id}>
                              <GripVertical className="size-3.5 shrink-0 text-ink-muted" />
                              <span className="min-w-0 flex-1 truncate text-xs">
                                {accountIndex + 1}. {account.displayName}
                              </span>
                              <MoveButtons
                                label={account.displayName}
                                canUp={accountIndex > 0}
                                canDown={accountIndex < group.accounts.length - 1}
                                disabled={savingOrder}
                                onMove={(offset) => setOrder((current) => moveAccount(current, accounts, account.id, offset))}
                              />
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
                <Button onClick={saveOrder} disabled={!orderDirty || savingOrder}>
                  {savingOrder ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                  {savingOrder ? "保存中" : "保存巡检顺序"}
                </Button>
              </div>
            )}
          </Card>
        </>
      )}

      <Dialog open={loginClient !== null} onOpenChange={(open) => !open && closeLogin()}>
        <DialogContent className="w-[min(620px,calc(100vw-32px))]">
          {definition ? (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <span className="grid size-9 place-items-center rounded-control text-sm font-semibold text-white" style={{ background: definition.accent }}>
                    {definition.mark}
                  </span>
                  <div>
                    <span className="block text-[11px] text-ink-muted">{reconnectAccount ? "重新登录" : "登录网盘"}</span>
                    <DialogTitle>
                      {reconnectAccount ? `重新登录：${reconnectAccount.displayName}` : `登录 ${definition.name}`}
                    </DialogTitle>
                  </div>
                </div>
                <DialogDescription>
                  {reconnectAccount
                    ? `仅恢复「${reconnectAccount.displayName}」，账号 ID、名称、订阅、文件和巡检顺序保持不变。`
                    : "登录后账号会出现在页面下方，可管理名称、状态和容量。"}
                </DialogDescription>
              </DialogHeader>

              {canQr && canManual ? (
                <div className="mb-4 inline-flex gap-1 rounded-panel border border-line bg-surface-inset p-1">
                  <button
                    className={`inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-xs font-medium ${mode === "qr" ? "bg-surface text-ink shadow-sm" : "text-ink-muted"}`}
                    type="button"
                    onClick={() => selectMode("qr")}
                  >
                    <QrCode className="size-3.5" />
                    扫码登录
                  </button>
                  <button
                    className={`inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-xs font-medium ${mode === "manual" ? "bg-surface text-ink shadow-sm" : "text-ink-muted"}`}
                    type="button"
                    onClick={() => selectMode("manual")}
                  >
                    <Cookie className="size-3.5" />
                    {manualLoginLabel(manualType)} 登录
                  </button>
                </div>
              ) : null}

              {mode === "qr" && canQr ? (
                <div className="space-y-4">
                  {definition.qrClients?.length > 0 ? (
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-ink-secondary">扫码客户端</span>
                      <Select value={qrClient} onValueChange={setQrClient}>
                        <SelectTrigger>
                          <SelectValue placeholder="选择二维码对应的客户端" />
                        </SelectTrigger>
                        <SelectContent>
                          {definition.qrClients.map((item) => (
                            <SelectItem value={item.id} key={item.id}>{item.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </label>
                  ) : null}
                  <div className="grid gap-4 sm:grid-cols-[200px_1fr] sm:items-center">
                    <div className="grid aspect-square w-full max-w-[200px] place-items-center rounded-panel border border-line bg-white p-3">
                      {qr && typeof qr.svg === "string" ? (
                        <div className="h-full w-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-slate-400">
                          <QrCode className="size-9" />
                          <span className="text-xs">二维码</span>
                        </div>
                      )}
                    </div>
                    <div className="space-y-2">
                      <span className="block text-sm font-medium">
                        {qrStatus === "scanned" ? "已扫码，请在手机确认" : qrStatus === "waiting" ? "等待扫码" : "准备登录"}
                      </span>
                      <p className="m-0 text-xs leading-5 text-ink-muted">
                        {qrTip(definition, qrClient)}
                      </p>
                      <Button type="button" onClick={startQr} disabled={busy !== ""}>
                        {busy === "qr" ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                        {busy === "qr" ? "获取中" : qr ? "刷新二维码" : "生成二维码"}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : canManual ? (
                <form className="space-y-3" onSubmit={submitCredential}>
                  {!reconnectAccount ? (
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-ink-secondary">账号名称（可选）</span>
                      <Input value={displayName} maxLength={100} placeholder={`例如：${definition.name}主账号`} onChange={(event) => setDisplayName(event.target.value)} />
                    </label>
                  ) : null}
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-ink-secondary">{manualLoginLabel(manualType)}</span>
                    <Textarea
                      value={credential}
                      required
                      spellCheck={false}
                      rows={4}
                      placeholder={manualPlaceholder(definition, manualType)}
                      onChange={(event) => setCredential(event.target.value)}
                    />
                    <span className="text-[11px] text-ink-muted">{manualHelp(definition, manualType)}</span>
                  </label>
                  <Button
                    type="submit"
                    disabled={busy !== "" || credential.trim().length < (manualType === "cookie" ? 20 : 8)}
                  >
                    {busy === "bind" ? <LoaderCircle className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                    {busy === "bind" ? "校验中" : "校验并登录"}
                  </Button>
                </form>
              ) : (
                <p className="m-0 text-[13px] text-ink-muted">该客户端没有可用登录方式。</p>
              )}

            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function AccountCard({
  account,
  onRelogin,
  onChanged
}: {
  account: CloudAccount;
  onRelogin: (account: CloudAccount) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(account.displayName);
  const [busy, setBusy] = useState("");
  const [removeOpen, setRemoveOpen] = useState(false);
  const free = account.quotaTotal !== null && account.quotaUsed !== null ? Math.max(0, account.quotaTotal - account.quotaUsed) : null;
  const usage = account.quotaTotal && account.quotaUsed !== null ? clampPercent((account.quotaUsed / account.quotaTotal) * 100) : 0;
  const disabledReason = !account.clientEnabled
    ? "请先在插件页启用该客户端"
    : !account.clientAvailable
      ? "该网盘客户端尚未接入"
      : "";

  useEffect(() => {
    if (!editing) setName(account.displayName);
  }, [account.displayName, editing]);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) {
      toast.error("账号名称不能为空。");
      return;
    }
    if (nextName === account.displayName) {
      setEditing(false);
      return;
    }
    setBusy("rename");
    try {
      await updateCloudAccount(account.id, { displayName: nextName });
      setEditing(false);
      toast.success("账号名称已保存");
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "名称保存失败。");
    } finally {
      setBusy("");
    }
  }

  async function refresh() {
    setBusy("refresh");
    try {
      await refreshCloudAccount(account.id);
      toast.success("账号信息已刷新");
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "刷新失败。");
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    setBusy("delete");
    try {
      await deleteCloudAccount(account.id);
      setRemoveOpen(false);
      toast.success(account.fileCount > 0 ? "账号已停用" : "账号已解绑");
      onChanged();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "解绑失败。");
    } finally {
      setBusy("");
    }
  }

  return (
    <article className="rounded-panel border border-line bg-surface-inset p-4">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-control text-sm font-semibold text-white" style={{ background: account.cloudClientAccent || "#64748b" }}>
          {account.cloudClientMark || account.cloudClientId.slice(0, 2).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          {editing ? (
            <form className="flex items-center gap-1.5" onSubmit={saveName}>
              <Input value={name} maxLength={100} autoFocus required aria-label="账号名称" disabled={busy === "rename"} onChange={(event) => setName(event.target.value)} />
              <Button size="sm" type="submit" disabled={busy === "rename"}>保存</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)} disabled={busy === "rename"}>取消</Button>
            </form>
          ) : (
            <h3 className="m-0 truncate text-[14px] font-semibold" title={account.displayName}>{account.displayName}</h3>
          )}
          <div className="mt-1 flex items-center gap-2 text-[11px] text-ink-muted">
            <span className={`rounded-full border px-1.5 py-0.5 ${statusTone(account)}`}>{statusLabel(account)}</span>
            <span>{account.cloudClientName || account.cloudClientId}</span>
          </div>
          {account.offlineDownload?.protocols?.length ? (
            <details className="mt-1 text-[11px] text-ink-muted">
              <summary className="cursor-pointer">
                离线下载 · {account.offlineDownload.protocols.map((protocol) => protocol === "ed2k" ? "ED2K" : "Magnet").join(" / ")}
              </summary>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt>下载进度</dt><dd>{account.offlineDownload.progress ? "支持" : "仅任务状态"}</dd>
                {account.offlineDownload.protocols.includes("magnet") && (
                  <><dt>磁力合集</dt><dd>{account.offlineDownload.fileSelection ? "支持下载前选取" : "下载后筛选"}</dd></>
                )}
                <dt>远端取消</dt><dd>{account.offlineDownload.cancel ? "支持" : "暂不支持"}</dd>
                <dt>记录清理</dt><dd>{account.offlineDownload.removeTask ? "支持" : "暂不支持"}</dd>
              </dl>
            </details>
          ) : null}
        </div>
      </div>

      <dl className="my-3 grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-[11px] text-ink-muted">账号 ID</dt>
          <dd className="m-0 mt-0.5 truncate font-mono text-ink">{account.maskedAccountId || "未获取"}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-muted">绑定日期</dt>
          <dd className="m-0 mt-0.5 text-ink">{formatDate(account.createdAt)}</dd>
        </div>
      </dl>

      <div className="rounded-control border border-line bg-surface p-3">
        <div className="mb-2 flex items-end justify-between gap-2">
          <div>
            <strong className="block text-sm">{free === null ? "-" : formatBytes(free)}</strong>
            <span className="text-[11px] text-ink-muted">剩余容量</span>
          </div>
          <div className="text-right">
            <strong className="block text-sm">{account.quotaTotal === null ? "-" : formatBytes(account.quotaTotal)}</strong>
            <span className="text-[11px] text-ink-muted">总容量</span>
          </div>
        </div>
        <Progress value={usage} />
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={busy !== "" || !account.clientEnabled}>
          <Pencil className="size-3.5" />
          改名
        </Button>
        {account.status === "expired" ? (
          <Button
            size="sm"
            onClick={() => onRelogin(account)}
            disabled={busy !== "" || disabledReason !== ""}
            title={disabledReason || undefined}
          >
            <LogIn className="size-3.5" />
            重新登录
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={refresh} disabled={busy !== "" || !account.clientEnabled}>
            {busy === "refresh" ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            刷新
          </Button>
        )}
        <Button size="sm" variant="danger" onClick={() => setRemoveOpen(true)} disabled={busy !== "" || !account.clientEnabled}>
          <Unlink className="size-3.5" />
          解绑
        </Button>
      </div>

      <Dialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>解绑「{account.displayName}」？</DialogTitle>
            <DialogDescription>
              {account.fileCount > 0
                ? "该账号已有入库文件，解绑后将停用账号而不是删除记录，已有文件不受影响。"
                : "确认解绑该网盘账号？解绑后可重新登录。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRemoveOpen(false)} disabled={busy === "delete"}>取消</Button>
            <Button type="button" variant="danger" onClick={remove} disabled={busy === "delete"}>
              {busy === "delete" ? "解绑中…" : "解绑账号"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

function EmptyHint({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }) {
  return (
    <div className="flex items-center gap-3 rounded-panel border border-dashed border-line p-4">
      <span className="grid size-10 place-items-center rounded-control bg-surface-inset text-ink-muted">{icon}</span>
      <div>
        <strong className="block text-[13px]">{title}</strong>
        <span className="text-[11px] text-ink-muted">{description}</span>
      </div>
    </div>
  );
}

function MoveButtons({
  label,
  canUp,
  canDown,
  disabled,
  onMove
}: {
  label: string;
  canUp: boolean;
  canDown: boolean;
  disabled: boolean;
  onMove: (offset: -1 | 1) => void;
}) {
  return (
    <span className="flex shrink-0 gap-0.5">
      <button
        className="grid size-6 place-items-center rounded-control text-ink-muted hover:bg-surface-hover disabled:opacity-30"
        type="button"
        aria-label={`上移${label}`}
        title="上移"
        disabled={disabled || !canUp}
        onClick={() => onMove(-1)}
      >
        <ChevronUp className="size-3.5" />
      </button>
      <button
        className="grid size-6 place-items-center rounded-control text-ink-muted hover:bg-surface-hover disabled:opacity-30"
        type="button"
        aria-label={`下移${label}`}
        title="下移"
        disabled={disabled || !canDown}
        onClick={() => onMove(1)}
      >
        <ChevronDown className="size-3.5" />
      </button>
    </span>
  );
}

function normalizeOrder(raw: unknown, accounts: CloudAccount[]): DriveOrder {
  const value = raw && typeof raw === "object" ? (raw as Partial<DriveOrder>) : {};
  const accountIds = new Set(accounts.map((account) => String(account.id)));
  const clientIds = new Set(accounts.map((account) => account.cloudClientId));
  const cloudClientOrder = (Array.isArray(value.cloudClientOrder) ? value.cloudClientOrder : [])
    .map(String)
    .filter((id, index, all) => clientIds.has(id) && all.indexOf(id) === index);
  for (const id of clientIds) if (!cloudClientOrder.includes(id)) cloudClientOrder.push(id);
  const accountOrder = (Array.isArray(value.accountOrder) ? value.accountOrder : [])
    .map(String)
    .filter((id, index, all) => accountIds.has(id) && all.indexOf(id) === index);
  for (const account of accounts) if (!accountOrder.includes(String(account.id))) accountOrder.push(String(account.id));
  return { cloudClientOrder, accountOrder };
}

function groupAccounts(accounts: CloudAccount[], clients: CloudClient[], order: DriveOrder) {
  const orderedAccounts = [...accounts].sort((left, right) => {
    const leftIndex = order.accountOrder.indexOf(String(left.id));
    const rightIndex = order.accountOrder.indexOf(String(right.id));
    return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) - (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
  });
  const groups: Array<{ cloudClientId: string; client: CloudClient | undefined; accounts: CloudAccount[] }> = [];
  for (const cloudClientId of order.cloudClientOrder) {
    const groupAccounts = orderedAccounts.filter((account) => account.cloudClientId === cloudClientId);
    if (groupAccounts.length === 0) continue;
    groups.push({
      cloudClientId,
      client: clients.find((client) => client.id === cloudClientId),
      accounts: groupAccounts
    });
  }
  return groups;
}

function moveClient(order: DriveOrder, groups: ReturnType<typeof groupAccounts>, cloudClientId: string, offset: -1 | 1): DriveOrder {
  const ids = groups.map((group) => group.cloudClientId);
  const index = ids.indexOf(cloudClientId);
  const next = index + offset;
  if (index < 0 || next < 0 || next >= ids.length) return order;
  [ids[index], ids[next]] = [ids[next], ids[index]];
  return { ...order, cloudClientOrder: ids };
}

function moveAccount(order: DriveOrder, accounts: CloudAccount[], accountId: number, offset: -1 | 1): DriveOrder {
  const account = accounts.find((item) => item.id === accountId);
  if (!account) return order;
  const groupIds = accounts
    .filter((item) => item.cloudClientId === account.cloudClientId)
    .sort((left, right) => order.accountOrder.indexOf(String(left.id)) - order.accountOrder.indexOf(String(right.id)))
    .map((item) => String(item.id));
  const index = groupIds.indexOf(String(accountId));
  const next = index + offset;
  if (index < 0 || next < 0 || next >= groupIds.length) return order;
  const remaining = order.accountOrder.filter((id) => !groupIds.includes(id));
  const firstOriginalIndex = Math.min(...groupIds.map((id) => order.accountOrder.indexOf(id)));
  const insertAt = remaining.findIndex((id) => order.accountOrder.indexOf(id) > firstOriginalIndex);
  [groupIds[index], groupIds[next]] = [groupIds[next], groupIds[index]];
  remaining.splice(insertAt < 0 ? remaining.length : insertAt, 0, ...groupIds);
  return { ...order, accountOrder: remaining };
}

function firstManualType(client: CloudClient): "cookie" | "token" | "sson" | null {
  for (const type of ["cookie", "token", "sson"] as const) {
    if (client.credentialTypes.includes(type) && client.loginMethods.includes(type)) return type;
  }
  return null;
}

function manualLoginLabel(type: "cookie" | "token" | "sson" | null) {
  if (type === "cookie") return "Cookie";
  if (type === "sson") return "SSON";
  if (type === "token") return "Token";
  return "账号";
}

function manualPlaceholder(client: CloudClient, type: "cookie" | "token" | "sson" | null) {
  return (type ? client.credentialHints?.[type]?.placeholder : undefined) ?? `粘贴${client.name}${manualLoginLabel(type)}`;
}

function manualHelp(client: CloudClient, type: "cookie" | "token" | "sson" | null) {
  return (type ? client.credentialHints?.[type]?.help : undefined) ?? `在浏览器登录${client.name}后复制${manualLoginLabel(type)}。`;
}

function qrTip(client: CloudClient, qrClientId: string) {
  const label = (client.qrClients?.find((item) => item.id === qrClientId)?.label ?? client.name).replace(/（[^）]+）/g, "");
  return `打开 ${label} 扫描二维码，并在手机端确认登录。`;
}

function loginMethodLabels(methods: string[]) {
  return methods.flatMap((method) => {
    if (method === "qr") return ["扫码"];
    if (method === "cookie") return ["Cookie"];
    if (method === "sson") return ["SSON"];
    if (method === "token") return ["Token"];
    return [];
  });
}

function clampPercent(value: number) {
  return Math.min(100, Math.max(0, value));
}

function statusLabel(account: CloudAccount) {
  if (account.status === "expired") return "登录失效";
  if (!account.clientEnabled) return "客户端已禁用";
  if (!account.clientAvailable) return "客户端待接入";
  if (account.effectiveStatus === "connected") return "已连接";
  return "不可用";
}

function statusTone(account: CloudAccount) {
  if (account.effectiveStatus === "connected") return "border-success/35 text-success";
  if (account.status === "expired") return "border-warning/35 text-warning";
  return "border-line text-ink-muted";
}
