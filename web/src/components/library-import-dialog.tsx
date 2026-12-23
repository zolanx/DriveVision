import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  HardDrive,
  LoaderCircle
} from "lucide-react";
import {
  browseLibraryImportFolders,
  createLibraryImport,
  listCloudAccounts,
  type CloudAccount,
  type LibraryImportFoldersView
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

type Step = "configure" | "confirm";

export function LibraryImportDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const [step, setStep] = useState<Step>("configure");
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountsError, setAccountsError] = useState("");
  const [accountId, setAccountId] = useState<number | null>(null);
  const [folder, setFolder] = useState<LibraryImportFoldersView | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [migrate, setMigrate] = useState(true);
  const [rename, setRename] = useState(true);
  const [subscribe, setSubscribe] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const folderRequest = useRef(0);

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === accountId) ?? null,
    [accounts, accountId]
  );
  const capabilities = selectedAccount?.fileCapabilities;
  const browseSupported = Boolean(capabilities?.browse);
  const copySupported = Boolean(capabilities?.copy);
  const deleteSupported = Boolean(capabilities?.delete);
  const migrateSupported = copySupported && deleteSupported;
  const renameSupported = Boolean(capabilities?.rename);
  const browseReason = capabilities?.browseReason || "当前网盘客户端不支持浏览目录。";
  const migrateReason = !copySupported
    ? capabilities?.copyReason || "当前网盘客户端不支持文件复制。"
    : capabilities?.deleteReason || "当前网盘客户端不支持删除文件。";
  const renameReason = capabilities?.renameReason || "当前网盘客户端不支持文件重命名。";
  const canContinue = Boolean(
    selectedAccount && browseSupported && folder && !folderLoading && !folderError && !accountsLoading
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStep("configure");
    setError("");
    setAccounts([]);
    setAccountsError("");
    setAccountId(null);
    setFolder(null);
    setFolderError("");
    setMigrate(false);
    setRename(false);
    setSubscribe(true);
    setAccountsLoading(true);
    folderRequest.current += 1;
    listCloudAccounts()
      .then((rows) => {
        if (cancelled) return;
        const eligible = rows.filter(
          (account) => account.clientEnabled && account.effectiveStatus === "connected"
        );
        setAccounts(eligible);
        if (eligible.length === 0) return;
        const first = eligible[0];
        setAccountId(first.id);
        setMigrate(
          Boolean(first.fileCapabilities?.copy && first.fileCapabilities?.delete)
        );
        setRename(Boolean(first.fileCapabilities?.rename));
        if (first.fileCapabilities?.browse) {
          void loadFolder(first.id, "", "");
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setAccountsError(caught instanceof Error ? caught.message : "读取网盘账号失败。");
        }
      })
      .finally(() => {
        if (!cancelled) setAccountsLoading(false);
      });
    return () => {
      cancelled = true;
      folderRequest.current += 1;
    };
  }, [open]);

  async function loadFolder(account: number, parentId: string, nameHint: string) {
    const requestId = ++folderRequest.current;
    setFolderLoading(true);
    setFolderError("");
    try {
      const view = await browseLibraryImportFolders(account, parentId, nameHint);
      if (requestId !== folderRequest.current) return;
      setFolder(view);
    } catch (caught) {
      if (requestId !== folderRequest.current) return;
      setFolder(null);
      setFolderError(caught instanceof Error ? caught.message : "读取文件夹失败。");
    } finally {
      if (requestId === folderRequest.current) setFolderLoading(false);
    }
  }

  function selectAccount(value: string) {
    const id = Number(value);
    const account = accounts.find((item) => item.id === id);
    if (!account) return;
    setAccountId(id);
    setMigrate(
      Boolean(account.fileCapabilities?.copy && account.fileCapabilities?.delete)
    );
    setRename(Boolean(account.fileCapabilities?.rename));
    setSubscribe(true);
    setFolder(null);
    setFolderError("");
    setError("");
    if (account.fileCapabilities?.browse) {
      void loadFolder(id, "", "");
    } else {
      folderRequest.current += 1;
      setFolderLoading(false);
    }
  }

  function openFolder(id: string, name: string) {
    if (!accountId) return;
    void loadFolder(accountId, id, id ? name : "");
  }

  async function submit() {
    if (!selectedAccount || !folder || !browseSupported || pending) return;
    setPending(true);
    setError("");
    try {
      const created = await createLibraryImport({
        cloudAccountId: selectedAccount.id,
        folderId: folder.parentId,
        migrateFiles: migrate && migrateSupported,
        renameFiles: rename && renameSupported,
        addSubscriptions: subscribe
      });
      toast.success("导入任务已创建，正在后台扫描。");
      onOpenChange(false);
      navigate(`/tasks/import/${created.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "创建导入任务失败。");
    } finally {
      setPending(false);
    }
  }

  const selectedOptionLabels = [
    migrate && migrateSupported ? "迁移到媒体库目录" : null,
    rename && renameSupported ? "文件重命名" : null,
    subscribe ? "添加到订阅" : null
  ].filter((label): label is string => Boolean(label));
  const folderPath = folder?.folderPath || "/";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="w-[min(680px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderInput className="size-4 text-accent" />
            从现有文件导入
          </DialogTitle>
          <DialogDescription>
            选择网盘账号和文件夹，确认后直接创建后台任务，不提供扫描预览。
          </DialogDescription>
        </DialogHeader>

        {step === "configure" ? (
          <div className="grid gap-4">
            <section className="grid gap-1.5">
              <label
                htmlFor="library-import-account"
                className="text-xs font-medium text-ink-secondary"
              >
                网盘账号
              </label>
              <Select
                value={accountId ? String(accountId) : undefined}
                onValueChange={selectAccount}
                disabled={accountsLoading || accounts.length === 0}
              >
                <SelectTrigger id="library-import-account">
                  <SelectValue placeholder="选择网盘账号" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={String(account.id)}>
                      <span className="inline-flex items-center gap-2">
                        <HardDrive className="size-4 text-ink-muted" />
                        {account.cloudClientName || account.cloudClientId} · {account.displayName}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {accountsLoading ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  正在读取已连接的网盘账号…
                </span>
              ) : null}
              {accountsError ? (
                <p className="m-0 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                  {accountsError}
                </p>
              ) : null}
              {!accountsLoading && !accountsError && accounts.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-surface-inset px-3 py-2.5 text-xs text-ink-muted">
                  <span>没有已启用且已连接的网盘账号。</span>
                  <Button asChild variant="ghost" size="sm">
                    <Link to="/accounts" onClick={() => onOpenChange(false)}>
                      去网盘账号
                    </Link>
                  </Button>
                </div>
              ) : null}
            </section>

            {selectedAccount && !browseSupported ? (
              <p className="m-0 rounded-control border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                {browseReason}
              </p>
            ) : null}

            {selectedAccount && browseSupported ? (
              <section className="grid gap-1.5">
                <span className="text-xs font-medium text-ink-secondary">文件夹</span>
                <div className="rounded-panel border border-line bg-surface-inset p-3">
                  <div className="flex flex-wrap items-center gap-1 text-xs">
                    {(folder?.breadcrumbs ?? []).map((crumb, index) => (
                      <span key={crumb.id || "root"} className="inline-flex items-center gap-1">
                        {index > 0 ? <ChevronRight className="size-3.5 text-ink-muted" /> : null}
                        <button
                          type="button"
                          disabled={folderLoading}
                          onClick={() => openFolder(crumb.id, crumb.name)}
                          className="rounded px-1 py-0.5 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                        >
                          {crumb.name}
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-2 rounded-control border border-line bg-surface px-2.5 py-2 text-xs text-ink-secondary">
                    <FolderOpen className="size-4 shrink-0 text-accent" />
                    <span
                      className="min-w-0 flex-1 truncate font-mono"
                      title={folderPath}
                    >
                      {folderPath}
                    </span>
                    <span className="shrink-0 text-ink-muted">当前选择</span>
                  </div>
                  <div className="mt-2 max-h-56 overflow-y-auto">
                    {folderLoading ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted">
                        <LoaderCircle className="size-4 animate-spin" />
                        正在读取文件夹…
                      </div>
                    ) : folderError ? (
                      <p className="m-0 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                        {folderError}
                      </p>
                    ) : !folder ? (
                      <div className="py-8 text-center text-xs text-ink-muted">
                        选择账号后浏览文件夹。
                      </div>
                    ) : folder.folders.length === 0 ? (
                      <div className="py-8 text-center text-xs text-ink-muted">
                        没有子文件夹，可以直接导入当前文件夹。
                      </div>
                    ) : (
                      <ul className="m-0 grid list-none gap-1 p-0">
                        {folder.folders.map((entry) => (
                          <li key={entry.id}>
                            <button
                              type="button"
                              onClick={() => openFolder(entry.id, entry.name)}
                              className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px] text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                            >
                              <Folder className="size-4 shrink-0 text-ink-muted" />
                              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                              <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                <span className="text-[11px] text-ink-muted">
                  通过面包屑返回上级；导入范围是当前文件夹及其子文件夹。
                </span>
              </section>
            ) : null}

            <section className="grid gap-2">
              <span className="text-xs font-medium text-ink-secondary">附加功能</span>
              <ImportOption
                id="library-import-migrate"
                checked={migrate && migrateSupported}
                disabled={!selectedAccount || !migrateSupported}
                onChange={setMigrate}
                title="迁移到媒体库目录"
                description="先复制到媒体库规范目录，确认存在后改名并删除原文件；不移动来源文件夹。"
                reason={migrateReason}
              />
              <ImportOption
                id="library-import-rename"
                checked={rename && renameSupported}
                disabled={!selectedAccount || !renameSupported}
                onChange={setRename}
                title="文件重命名"
                description="按当前电影 / 剧集命名规则重命名已入库的视频和匹配字幕。"
                reason={renameReason}
              />
              <ImportOption
                id="library-import-subscribe"
                checked={subscribe}
                disabled={!selectedAccount}
                onChange={setSubscribe}
                title="添加到订阅"
                description="只为缺失的电影或季创建订阅；已有订阅保持不变。"
                reason=""
              />
            </section>

            {error ? (
              <p className="m-0 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                {error}
              </p>
            ) : null}

            <DialogFooter className="mt-1">
              <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!canContinue || pending}
                onClick={() => {
                  setError("");
                  setStep("confirm");
                }}
              >
                下一步
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="grid gap-3 rounded-panel border border-line bg-surface-inset p-4 text-[13px]">
              <SummaryRow
                label="网盘账号"
                value={
                  selectedAccount
                    ? `${selectedAccount.cloudClientName || selectedAccount.cloudClientId} · ${selectedAccount.displayName}`
                    : "—"
                }
              />
              <SummaryRow label="文件夹" value={folderPath} mono />
              <SummaryRow
                label="附加功能"
                value={selectedOptionLabels.length > 0 ? selectedOptionLabels.join("、") : "不启用附加功能"}
              />
            </div>
            <p className="m-0 text-xs text-ink-muted">
              确认后立即创建后台任务并开始扫描，不展示扫描预览。迁移会先复制并确认目标文件，再按需重命名并删除源文件。
            </p>
            {error ? (
              <p className="m-0 rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                {error}
              </p>
            ) : null}
            <DialogFooter className="mt-1">
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setError("");
                  setStep("configure");
                }}
              >
                <ArrowLeft className="size-4" />
                上一步
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={pending || !selectedAccount || !folder || !browseSupported}
                onClick={() => void submit()}
              >
                {pending ? <LoaderCircle className="size-4 animate-spin" /> : <FolderInput className="size-4" />}
                {pending ? "创建中…" : "开始导入"}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ImportOption({
  id,
  checked,
  disabled,
  onChange,
  title,
  description,
  reason
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  description: string;
  reason: string;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex items-start gap-3 rounded-control border border-line bg-surface-inset px-3 py-2.5 transition-colors",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-line-strong"
      )}
    >
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
        className="mt-0.5"
      />
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-ink">{title}</span>
        <span className="mt-0.5 block text-xs text-ink-muted">{description}</span>
        {disabled && reason ? (
          <span className="mt-1 block text-xs text-warning">{reason}</span>
        ) : null}
      </span>
    </label>
  );
}

function SummaryRow({
  label,
  value,
  mono = false
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="shrink-0 text-ink-muted">{label}</span>
      <span className={cn("min-w-0 break-all text-right text-ink", mono && "font-mono text-xs")}>
        {value}
      </span>
    </div>
  );
}
