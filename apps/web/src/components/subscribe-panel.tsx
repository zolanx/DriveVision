"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  HardDrive,
  ListOrdered,
  LoaderCircle,
  Save,
  Sparkles,
  Target,
  Trash2
} from "lucide-react";
import {
  normalizeDriveOrder,
  type DriveOrder,
  type MediaType,
  type CloudClientId
} from "@drivevision/core";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DriveOrderEditor } from "@/components/drive-order-editor";
import { SelectMenu } from "@/components/select-menu";
import { useToast } from "@/components/toast";

interface SeasonOption {
  seasonNumber: number;
  episodeCount: number;
  airDate: string | null;
}

type Feedback = {
  tone: "error" | "notice";
  message: string;
} | null;

export function SubscribePanel({
  metadataSource,
  externalId,
  mediaType,
  seasons,
  seasonsWarning,
  accounts,
  activeSeasons,
  currentTarget,
  globalDriveOrder,
  currentDriveOrder
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasons: SeasonOption[];
  seasonsWarning?: string | null;
  accounts: Array<{
    id: number;
    cloudClientId: CloudClientId;
    displayName: string;
    clientName: string;
    clientMark: string;
    clientAccent: string;
    free: number | null;
  }>;
  activeSeasons: Array<{ seasonNumber: number; status: "active" | "completed" }>;
  currentTarget: number | null;
  globalDriveOrder: DriveOrder;
  currentDriveOrder: DriveOrder | null;
}) {
  const router = useRouter();
  const activeSet = useMemo(
    () => new Set(activeSeasons.map((season) => season.seasonNumber)),
    [activeSeasons]
  );
  const unsubscribedSeasons = seasons.filter((season) => !activeSet.has(season.seasonNumber));
  const [selected, setSelected] = useState<number[]>(() => {
    if (mediaType === "movie") {
      return activeSet.has(0) ? [] : [0];
    }
    return unsubscribedSeasons.length > 0 ? [unsubscribedSeasons[0]!.seasonNumber] : [];
  });
  const [target, setTarget] = useState<string>(currentTarget ? String(currentTarget) : "");
  const [customOrder, setCustomOrder] = useState(Boolean(currentDriveOrder));
  const [driveOrder, setDriveOrder] = useState<DriveOrder>(() =>
    normalizeDriveOrder(currentDriveOrder ?? globalDriveOrder, accounts)
  );
  const [createPending, setCreatePending] = useState(false);
  const [accountPending, setAccountPending] = useState(false);
  const [orderPending, setOrderPending] = useState(false);
  const [ignoreRemainingPending, setIgnoreRemainingPending] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [ignoreRemainingConfirmOpen, setIgnoreRemainingConfirmOpen] =
    useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [createFeedback, setCreateFeedback] = useState<Feedback>(null);
  const [accountFeedback, setAccountFeedback] = useState<Feedback>(null);
  const [orderFeedback, setOrderFeedback] = useState<Feedback>(null);
  const [ignoreRemainingFeedback, setIgnoreRemainingFeedback] =
    useState<Feedback>(null);
  const [cancelFeedback, setCancelFeedback] = useState<Feedback>(null);

  const hasSubscriptions = activeSeasons.length > 0;
  const hasActive = activeSeasons.some(
    (season) => season.status === "active"
  );
  const effectiveDriveOrder = normalizeDriveOrder(driveOrder, accounts);

  function toggleSeason(seasonNumber: number) {
    setCreateFeedback(null);
    setSelected((current) =>
      current.includes(seasonNumber)
        ? current.filter((value) => value !== seasonNumber)
        : [...current, seasonNumber]
    );
  }

  async function createSubscriptions() {
    setCreatePending(true);
    setCreateFeedback(null);
    try {
      const response = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType,
          seasonNumbers: selected,
          targetCloudAccountId: target ? Number(target) : null,
          driveOrder: customOrder ? effectiveDriveOrder : null
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setCreateFeedback({
          tone: "error",
          message: payload.error?.message ?? "订阅失败。"
        });
        return;
      }
      setCreateFeedback({ tone: "notice", message: "订阅已创建，等待巡检。" });
      setSelected([]);
      router.refresh();
    } catch {
      setCreateFeedback({ tone: "error", message: "网络请求失败，请稍后重试。" });
    } finally {
      setCreatePending(false);
    }
  }

  async function updateDriveOrder() {
    setOrderPending(true);
    setOrderFeedback(null);
    try {
      const response = await fetch("/api/subscriptions/order", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType,
          driveOrder: customOrder ? effectiveDriveOrder : null
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setOrderFeedback({
          tone: "error",
          message: payload.error?.message ?? "巡检顺序保存失败。"
        });
        return;
      }
      setOrderFeedback({
        tone: "notice",
        message: customOrder ? "订阅巡检顺序已更新。" : "已恢复使用全局巡检顺序。"
      });
      router.refresh();
    } catch {
      setOrderFeedback({ tone: "error", message: "网络请求失败，请稍后重试。" });
    } finally {
      setOrderPending(false);
    }
  }

  async function updateTarget() {
    setAccountPending(true);
    setAccountFeedback(null);
    try {
      const response = await fetch("/api/subscriptions/target", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType,
          targetCloudAccountId: target ? Number(target) : null
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setAccountFeedback({
          tone: "error",
          message: payload.error?.message ?? "目标账号修改失败。"
        });
        return;
      }
      setAccountFeedback({
        tone: "notice",
        message: target ? "目标账号已更新。" : "已清除目标账号。"
      });
      router.refresh();
    } catch {
      setAccountFeedback({ tone: "error", message: "网络请求失败，请稍后重试。" });
    } finally {
      setAccountPending(false);
    }
  }

  async function cancelSubscriptions() {
    setCancelPending(true);
    setCancelFeedback(null);
    try {
      const response = await fetch("/api/subscriptions/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setCancelFeedback({
          tone: "error",
          message: payload.error?.message ?? "取消订阅失败。"
        });
        return;
      }
      setCancelFeedback({
        tone: "notice",
        message: "订阅已删除，已入库文件与覆盖记录已保留。"
      });
      router.refresh();
    } catch {
      setCancelFeedback({ tone: "error", message: "网络请求失败，请稍后重试。" });
    } finally {
      setCancelPending(false);
    }
  }

  async function ignoreRemaining() {
    setIgnoreRemainingPending(true);
    setIgnoreRemainingFeedback(null);
    try {
      const response = await fetch("/api/subscriptions/ignore-remaining", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setIgnoreRemainingFeedback({
          tone: "error",
          message: payload.error?.message ?? "忽略剩余失败。"
        });
        return;
      }
      setIgnoreRemainingFeedback({
        tone: "notice",
        message: "已忽略剩余未入库的集，订阅已完成。"
      });
      router.refresh();
    } catch {
      setIgnoreRemainingFeedback({
        tone: "error",
        message: "网络请求失败，请稍后重试。"
      });
    } finally {
      setIgnoreRemainingPending(false);
    }
  }

  const hasChoices = mediaType === "movie" ? !activeSet.has(0) : unsubscribedSeasons.length > 0;

  return (
    <div className="subscribe-settings">
      <header className="subscribe-head">
        <div className="meta-label">订阅设置</div>
        <h2>{hasSubscriptions ? "管理订阅" : "创建订阅"}</h2>
        <p>
          账号和顺序分开保存，只影响后续巡检，不会迁移已有文件。
        </p>
      </header>

      <section className="subscribe-block">
        <div className="subscribe-block-head">
          <span className="subscribe-block-icon" aria-hidden="true">
            <Target size={16} />
          </span>
          <div>
            <h3>目标网盘账号</h3>
            <p>指定一个账号只写入该账号；不指定时由系统在全部账号中择优。</p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="target-account">账号</label>
          <SelectMenu
            id="target-account"
            value={target || "all"}
            onValueChange={(value) => {
              setTarget(value === "all" ? "" : value);
              setAccountFeedback(null);
            }}
            disabled={accountPending}
            ariaDescribedBy="target-account-hint"
            options={[
              {
                value: "all",
                label: "不指定 · 全部账号择优",
                description: "自动选择空间充足的账号",
                icon: Sparkles
              },
              ...accounts.map((account) => ({
                value: String(account.id),
                label: `${account.clientName} · ${account.displayName}`,
                description:
                  account.free !== null
                    ? `剩余 ${(account.free / 1024 ** 3).toFixed(1)} GB`
                    : "空间信息暂不可用",
                icon: HardDrive
              }))
            ]}
          />
          <span className="field-hint" id="target-account-hint">
            指定账号失败时不会自动改用其他账号。
          </span>
        </div>
        {hasActive ? (
          <div className="subscribe-block-actions">
            <button
              className="button-secondary"
              type="button"
              disabled={accountPending}
              onClick={updateTarget}
            >
              {accountPending ? (
                <LoaderCircle className="spinner" size={15} />
              ) : (
                <Save size={15} />
              )}
              {accountPending ? "保存中" : "保存账号设置"}
            </button>
            <FeedbackToast feedback={accountFeedback} />
          </div>
        ) : null}
      </section>

      <section className="subscribe-block">
        <div className="subscribe-block-head">
          <span className="subscribe-block-icon" aria-hidden="true">
            <ListOrdered size={16} />
          </span>
          <div>
            <h3>巡检网盘与账号顺序</h3>
            <p>先排网盘，再排同网盘内的账号；未指定目标账号时按此顺序择优。</p>
          </div>
        </div>
        <label className="drive-order-toggle">
          <input
            type="checkbox"
            checked={customOrder}
            disabled={orderPending}
            onChange={(event) => {
              setCustomOrder(event.target.checked);
              setOrderFeedback(null);
            }}
          />
          <span>为此订阅单独设置</span>
        </label>
        {customOrder ? (
          <DriveOrderEditor
            accounts={accounts}
            clients={uniqueClients(accounts)}
            value={effectiveDriveOrder}
            onChange={(value) => {
              setDriveOrder(value);
              setOrderFeedback(null);
            }}
            disabled={orderPending}
            compact
          />
        ) : (
          <div className="drive-order-inherited">
            使用全局顺序：{driveOrderSummary(globalDriveOrder, accounts)}
          </div>
        )}
        <span className="field-hint">
          指定目标账号时以目标账号为准，此顺序只用于未指定账号的订阅。
        </span>
        {hasActive ? (
          <div className="subscribe-block-actions">
            <button
              className="button-secondary"
              type="button"
              disabled={orderPending}
              onClick={updateDriveOrder}
            >
              {orderPending ? (
                <LoaderCircle className="spinner" size={15} />
              ) : (
                <Save size={15} />
              )}
              {orderPending ? "保存中" : "保存顺序设置"}
            </button>
            <FeedbackToast feedback={orderFeedback} />
          </div>
        ) : null}
      </section>

      {seasonsWarning ? (
        <div className="notice-box" role="status">
          {seasonsWarning}
        </div>
      ) : null}

      {hasChoices ? (
        <section className="subscribe-block">
          <div className="subscribe-block-head">
            <span className="subscribe-block-icon" aria-hidden="true">
              <Check size={16} />
            </span>
            <div>
              <h3>{hasSubscriptions ? "添加订阅季" : "选择订阅季"}</h3>
              <p>
                {hasSubscriptions
                  ? "新订阅季使用上方当前的账号和顺序设置。"
                  : "可一次选择多季；电影直接订阅。"}
              </p>
            </div>
          </div>
          {mediaType === "tv" ? (
            <div className="season-list">
              {unsubscribedSeasons.map((season) => (
                <label className="season-option" key={season.seasonNumber}>
                  <input
                    type="checkbox"
                    checked={selected.includes(season.seasonNumber)}
                    disabled={createPending}
                    onChange={() => toggleSeason(season.seasonNumber)}
                  />
                  <span>第 {season.seasonNumber} 季</span>
                  <small>{season.episodeCount} 集</small>
                </label>
              ))}
            </div>
          ) : (
            <div className="drive-order-inherited">电影将以当前账号和顺序设置创建订阅。</div>
          )}
          <div className="subscribe-block-actions">
            <button
              className="button"
              type="button"
              disabled={createPending || selected.length === 0}
              onClick={createSubscriptions}
            >
              {createPending ? (
                <LoaderCircle className="spinner" size={16} />
              ) : (
                <Check size={16} />
              )}
              {createPending
                ? "提交中"
                : mediaType === "movie"
                  ? "订阅电影"
                  : `订阅 ${selected.length} 季`}
            </button>
            <FeedbackToast feedback={createFeedback} />
          </div>
        </section>
      ) : !seasonsWarning ? (
        <div className="subscribe-block-note">
          {mediaType === "movie"
            ? "电影已订阅"
            : seasons.length === 0
              ? "暂无可订阅的季"
              : "全部可选季均已订阅"}
        </div>
      ) : null}

      {hasActive ? (
        <section className="subscribe-block">
          <div className="subscribe-block-head">
            <span className="subscribe-block-icon" aria-hidden="true">
              <CheckCircle2 size={16} />
            </span>
            <div>
              <h3>忽略剩余</h3>
              <p>
                忽略剩余未入库的集并结束订阅，不再参与巡检补缺；已入库文件保留。
              </p>
            </div>
          </div>
          <div className="subscribe-block-actions">
            <button
              className="button-secondary"
              type="button"
              disabled={ignoreRemainingPending}
              onClick={() => setIgnoreRemainingConfirmOpen(true)}
            >
              {ignoreRemainingPending ? (
                <LoaderCircle className="spinner" size={15} />
              ) : (
                <CheckCircle2 size={15} />
              )}
              {ignoreRemainingPending ? "忽略中" : "忽略剩余"}
            </button>
            <FeedbackToast feedback={ignoreRemainingFeedback} />
          </div>
        </section>
      ) : null}

      {hasSubscriptions ? (
        <section className="subscribe-block is-danger">
          <div className="subscribe-block-head">
            <span className="subscribe-block-icon" aria-hidden="true">
              <Trash2 size={16} />
            </span>
            <div>
              <h3>订阅状态</h3>
              <p>取消订阅会删除订阅记录和关联巡检任务，已入库文件与覆盖记录保留。</p>
            </div>
          </div>
          <div className="subscribe-current-list">
            {activeSeasons.map((season) => (
              <span
                className={`badge ${
                  season.status === "active"
                    ? "badge-success"
                    : "badge-muted"
                }`}
                key={season.seasonNumber}
              >
                {mediaType === "movie" ? "电影" : `第 ${season.seasonNumber} 季`}
                {season.status === "completed" ? " · 已完成" : ""}
              </span>
            ))}
          </div>
          <div className="subscribe-block-actions">
            <button
              className="button-danger"
              type="button"
              disabled={cancelPending}
              onClick={() => setCancelConfirmOpen(true)}
            >
              {cancelPending ? (
                <LoaderCircle className="spinner" size={15} />
              ) : (
                <Trash2 size={15} />
              )}
              {cancelPending ? "取消中" : "取消订阅"}
            </button>
            <FeedbackToast feedback={cancelFeedback} />
          </div>
        </section>
      ) : null}

      {accounts.length === 0 ? (
        <div className="error-box">
          尚未绑定网盘账号。可先创建订阅，但巡检前需要在「网盘」中完成登录。
        </div>
      ) : null}
      <ConfirmDialog
        open={ignoreRemainingConfirmOpen}
        onOpenChange={setIgnoreRemainingConfirmOpen}
        title="忽略剩余"
        description="将忽略当前作品全部活跃订阅中剩余未入库的集，并结束订阅。已入库文件保留。"
        confirmLabel="忽略剩余"
        onConfirm={ignoreRemaining}
      />
      <ConfirmDialog
        open={cancelConfirmOpen}
        onOpenChange={setCancelConfirmOpen}
        title="取消订阅"
        description="将从数据库永久删除当前作品的全部订阅记录和关联巡检任务。已入库文件与覆盖记录会保留，此操作不可撤销。"
        confirmLabel="取消订阅"
        destructive
        onConfirm={cancelSubscriptions}
      />
    </div>
  );
}

function FeedbackToast({ feedback }: { feedback: Feedback }) {
  const toast = useToast();

  useEffect(() => {
    if (!feedback) {
      return;
    }
    if (feedback.tone === "error") {
      toast.error(feedback.message);
    } else {
      toast.success(feedback.message);
    }
  }, [feedback, toast]);

  return null;
}

function driveOrderSummary(
  order: DriveOrder,
  accounts: Array<{
    id: number;
    cloudClientId: CloudClientId;
    displayName: string;
    clientName: string;
  }>
): string {
  const accountMap = new Map(accounts.map((account) => [account.id, account]));
  const clientNames = new Map(
    accounts.map((account) => [account.cloudClientId, account.clientName])
  );
  const groups = new Map<CloudClientId, string[]>();
  for (const accountId of order.accountOrder) {
    const account = accountMap.get(accountId);
    if (!account) {
      continue;
    }
    const names = groups.get(account.cloudClientId) ?? [];
    names.push(account.displayName);
    groups.set(account.cloudClientId, names);
  }
  return (
    order.cloudClientOrder
      .filter((cloudClientId) => groups.has(cloudClientId))
      .map(
        (cloudClientId) =>
          `${clientNames.get(cloudClientId) ?? cloudClientId}（${groups
            .get(cloudClientId)!
            .join("、")}）`
      )
      .join(" → ") || "尚未登录网盘账号"
  );
}

function uniqueClients(
  accounts: Array<{
    cloudClientId: CloudClientId;
    clientName: string;
    clientMark: string;
    clientAccent: string;
  }>
) {
  const clients = new Map<
    CloudClientId,
    { id: CloudClientId; name: string; mark: string; accent: string }
  >();
  for (const account of accounts) {
    if (!clients.has(account.cloudClientId)) {
      clients.set(account.cloudClientId, {
        id: account.cloudClientId,
        name: account.clientName,
        mark: account.clientMark,
        accent: account.clientAccent
      });
    }
  }
  return [...clients.values()];
}
