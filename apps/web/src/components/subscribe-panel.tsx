"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Check,
  HardDrive,
  LoaderCircle,
  Save,
  Sparkles,
  Target
} from "lucide-react";
import type { CloudClientId, MediaType } from "@drivevision/core";
import { SelectMenu } from "@/components/select-menu";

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
  currentTarget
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
  activeSeasons: Array<{
    seasonNumber: number;
    status: "active" | "completed";
  }>;
  currentTarget: number | null;
}) {
  const router = useRouter();
  const activeSet = useMemo(
    () => new Set(activeSeasons.map((season) => season.seasonNumber)),
    [activeSeasons]
  );
  const unsubscribedSeasons = seasons.filter(
    (season) => !activeSet.has(season.seasonNumber)
  );
  const [selected, setSelected] = useState<number[]>(() => {
    if (mediaType === "movie") {
      return activeSet.has(0) ? [] : [0];
    }
    return unsubscribedSeasons.length > 0
      ? [unsubscribedSeasons[0]!.seasonNumber]
      : [];
  });
  const [target, setTarget] = useState<string>(
    currentTarget ? String(currentTarget) : ""
  );
  const [createPending, setCreatePending] = useState(false);
  const [accountPending, setAccountPending] = useState(false);
  const [createFeedback, setCreateFeedback] = useState<Feedback>(null);
  const [accountFeedback, setAccountFeedback] = useState<Feedback>(null);

  const hasSubscriptions = activeSeasons.length > 0;
  const hasActive = activeSeasons.some(
    (season) => season.status === "active"
  );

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
          targetCloudAccountId: target ? Number(target) : null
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
      setCreateFeedback({
        tone: "error",
        message: "网络请求失败，请稍后重试。"
      });
    } finally {
      setCreatePending(false);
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
      setAccountFeedback({
        tone: "error",
        message: "网络请求失败，请稍后重试。"
      });
    } finally {
      setAccountPending(false);
    }
  }

  const hasChoices =
    mediaType === "movie"
      ? !activeSet.has(0)
      : unsubscribedSeasons.length > 0;

  return (
    <div className="subscribe-settings">
      <header className="subscribe-head">
        <div className="meta-label">订阅设置</div>
        <h2>{hasSubscriptions ? "管理订阅" : "创建订阅"}</h2>
        <p>目标账号只影响后续巡检，不会迁移已有文件。</p>
      </header>

      <section className="subscribe-block">
        <div className="subscribe-block-head">
          <span className="subscribe-block-icon" aria-hidden="true">
            <Target size={16} />
          </span>
          <div>
            <h3>目标网盘账号</h3>
            <p>指定一个账号只写入该账号；不指定时按全局网盘与账号顺序择优。</p>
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
                description: "使用全局网盘与账号顺序",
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
                  ? "新订阅季沿用当前目标账号设置。"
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
            <div className="drive-order-inherited">
              电影将以当前目标账号设置创建订阅。
            </div>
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

      {accounts.length === 0 ? (
        <div className="error-box">
          尚未绑定网盘账号。可先创建订阅，但巡检前需要在「网盘」中完成登录。
        </div>
      ) : null}
    </div>
  );
}

function FeedbackToast({ feedback }: { feedback: Feedback }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!feedback) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 4000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  if (!feedback || !visible) {
    return null;
  }

  return (
    <span
      className={`inline-feedback ${
        feedback.tone === "error" ? "is-error" : "is-notice"
      }`}
      role="status"
    >
      {feedback.message}
    </span>
  );
}
