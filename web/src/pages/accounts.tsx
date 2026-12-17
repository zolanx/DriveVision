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
import { ErrorBox, Loading, PageHeader, StatusBadge, formatBytes } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";

export default function AccountsPage() {
  const toast = useToast();
  const [clients, setClients] = useState<CloudClient[]>([]);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [clientId, setClientId] = useState("");
  const [credential, setCredential] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [qr, setQr] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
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
    try {
      await createCloudAccount({
        cloudClientId: clientId,
        credential,
        credentialType: "cookie",
        displayName
      });
      setCredential("");
      setDisplayName("");
      toast.success("账号已绑定");
      load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "绑定失败");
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
              toast.success("扫码登录成功");
              load();
            }
            if (["expired", "failed", "error"].includes(state)) {
              window.clearInterval(timer);
              toast.error("二维码已过期，请重试");
            }
          } catch {
            window.clearInterval(timer);
          }
        }, 2000);
      }
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "二维码登录不可用");
    } finally {
      setBusy("");
    }
  };

  const current = clients.find((client) => client.id === clientId);

  return (
    <section>
      <PageHeader
        title="网盘账号"
        description="绑定网盘后，巡检才能把分享转存到目标账号。"
        actions={
          <Button size="sm" onClick={load}>
            刷新
          </Button>
        }
      />
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">客户端</h2>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {clients.map((client) => (
                <div className="flex items-center gap-3 rounded-panel border border-line bg-surface-inset p-3" key={client.id}>
                  <span
                    className="grid size-9 shrink-0 place-items-center rounded-control text-sm font-semibold text-white"
                    style={{ background: client.accent }}
                  >
                    {client.mark}
                  </span>
                  <div className="min-w-0 flex-1">
                    <strong className="block text-[13px]">{client.name}</strong>
                    <p className="m-0 truncate text-[11px] text-ink-muted">{client.description}</p>
                  </div>
                  <label className="flex shrink-0 items-center gap-1.5 text-xs text-ink-muted">
                    <Checkbox
                      checked={client.enabled}
                      onCheckedChange={async (checked) => {
                        try {
                          await setCloudClientEnabled(client.id, checked === true);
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
          </Card>
          <Card className="p-4">
            <form className="grid gap-3 md:grid-cols-2" onSubmit={submit}>
              <h2 className="m-0 text-[15px] font-semibold md:col-span-2">绑定账号</h2>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-ink-secondary">客户端</span>
                <Select value={clientId} onValueChange={setClientId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((client) => (
                      <SelectItem value={client.id} key={client.id}>
                        {client.name}
                        {client.available ? "" : "（插件未安装）"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-ink-secondary">显示名称</span>
                <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="可选" />
              </label>
              <label className="flex flex-col gap-1.5 md:col-span-2">
                <span className="text-xs font-medium text-ink-secondary">Cookie / 凭据</span>
                <Textarea
                  value={credential}
                  onChange={(event) => setCredential(event.target.value)}
                  placeholder={current ? `${current.name} 的完整 Cookie` : ""}
                  rows={4}
                />
              </label>
              <div className="flex flex-wrap gap-2 md:col-span-2">
                <Button variant="primary" type="submit" disabled={busy !== ""}>
                  {busy === "bind" ? "绑定中…" : "绑定"}
                </Button>
                {current?.loginMethods.includes("qr") ? (
                  <Button type="button" onClick={startQR} disabled={busy !== ""}>
                    {busy === "qr" ? "获取中…" : "扫码登录"}
                  </Button>
                ) : null}
              </div>
              {qr ? (
                <div className="qr-box md:col-span-2">
                  {typeof qr.svg === "string" ? (
                    <div className="qr-code" dangerouslySetInnerHTML={{ __html: qr.svg }} />
                  ) : typeof qr.qrUrl === "string" ? (
                    <a href={qr.qrUrl} target="_blank" rel="noreferrer" className="text-ink">
                      打开扫码页面
                    </a>
                  ) : (
                    <pre className="text-xs text-ink">{JSON.stringify(qr, null, 2)}</pre>
                  )}
                </div>
              ) : null}
            </form>
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 mt-0 text-[15px] font-semibold">已绑定账号</h2>
            {accounts.length === 0 ? (
              <p className="m-0 text-[13px] text-ink-muted">还没有绑定账号。</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>账号</TableHead>
                    <TableHead>客户端</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>容量</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {accounts.map((account) => (
                    <TableRow key={account.id}>
                      <TableCell className="font-medium text-ink">{account.displayName}</TableCell>
                      <TableCell>
                        {clients.find((client) => client.id === account.cloudClientId)?.name ?? account.cloudClientId}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={account.status} />
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {account.quotaUsed !== null && account.quotaTotal !== null
                          ? `${formatBytes(account.quotaUsed)} / ${formatBytes(account.quotaTotal)}`
                          : "-"}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            size="sm"
                            onClick={async () => {
                              try {
                                await refreshCloudAccount(account.id);
                                toast.success("账号信息已刷新");
                                load();
                              } catch (caught) {
                                toast.error(caught instanceof Error ? caught.message : "刷新失败");
                              }
                            }}
                          >
                            刷新
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              if (!confirm(`删除账号 ${account.displayName}？`)) return;
                              try {
                                await deleteCloudAccount(account.id);
                                toast.success("账号已删除");
                                load();
                              } catch (caught) {
                                toast.error(caught instanceof Error ? caught.message : "删除失败");
                              }
                            }}
                          >
                            删除
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </div>
      )}
    </section>
  );
}
