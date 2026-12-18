import { useEffect, useMemo, useState } from "react";
import {
  Check,
  HardDrive,
  LoaderCircle,
  Save,
  Sparkles,
  Target
} from "lucide-react";
import {
  createSubscriptions,
  updateSubscriptionTarget
} from "@/api";
import type { MediaType } from "@/lib/media-routes";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";

export interface SubscribeAccountOption {
  id: number;
  cloudClientId: string;
  displayName: string;
  clientName: string;
  clientMark: string;
  free: number | null;
}

export interface SubscribeSeasonOption {
  seasonNumber: number;
  episodeCount: number;
  airDate: string | null;
}

export interface ActiveSeasonOption {
  seasonNumber: number;
  status: "active" | "completed";
}

export function SubscribePanel({
  metadataSource,
  externalId,
  mediaType,
  seasons,
  seasonsWarning,
  accounts,
  activeSeasons,
  currentTarget,
  onChanged
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasons: SubscribeSeasonOption[];
  seasonsWarning?: string | null;
  accounts: SubscribeAccountOption[];
  activeSeasons: ActiveSeasonOption[];
  currentTarget: number | null;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const activeSet = useMemo(
    () => new Set(activeSeasons.map((season) => season.seasonNumber)),
    [activeSeasons]
  );
  const unsubscribedSeasons = useMemo(
    () =>
      seasons
        .filter((season) => season.seasonNumber > 0 && season.episodeCount > 0)
        .filter((season) => !activeSet.has(season.seasonNumber)),
    [seasons, activeSet]
  );
  const [selected, setSelected] = useState<number[]>(() => {
    if (mediaType === "movie") {
      return activeSet.has(0) ? [] : [0];
    }
    return unsubscribedSeasons.length > 0
      ? [unsubscribedSeasons[0].seasonNumber]
      : [];
  });
  const [target, setTarget] = useState(currentTarget ? String(currentTarget) : "auto");
  const [createPending, setCreatePending] = useState(false);
  const [accountPending, setAccountPending] = useState(false);

  useEffect(() => {
    setTarget(currentTarget ? String(currentTarget) : "auto");
  }, [currentTarget]);

  useEffect(() => {
    setSelected((current) => {
      const remaining = current.filter(
        (seasonNumber) => !activeSet.has(seasonNumber)
      );
      if (remaining.length > 0) return remaining;
      if (mediaType === "movie") {
        return activeSet.has(0) ? [] : [0];
      }
      const first = unsubscribedSeasons[0];
      return first ? [first.seasonNumber] : [];
    });
  }, [activeSet, mediaType, unsubscribedSeasons]);

  const hasSubscriptions = activeSeasons.length > 0;
  const hasActive = activeSeasons.some((season) => season.status === "active");

  function toggleSeason(seasonNumber: number) {
    setSelected((current) =>
      current.includes(seasonNumber)
        ? current.filter((value) => value !== seasonNumber)
        : [...current, seasonNumber]
    );
  }

  async function create() {
    if (createPending || selected.length === 0) return;
    setCreatePending(true);
    try {
      await createSubscriptions({
        metadataSource,
        externalId,
        mediaType,
        seasonNumbers: selected,
        targetCloudAccountId: target === "auto" ? null : Number(target)
      });
      toast.success("订阅已创建，等待巡检。");
      setSelected([]);
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "订阅失败。");
    } finally {
      setCreatePending(false);
    }
  }

  async function saveTarget() {
    if (accountPending) return;
    setAccountPending(true);
    try {
      await updateSubscriptionTarget({
        metadataSource,
        externalId,
        mediaType,
        targetCloudAccountId: target === "auto" ? null : Number(target)
      });
      toast.success(target === "auto" ? "已清除目标账号。" : "目标账号已更新。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "目标账号修改失败。");
    } finally {
      setAccountPending(false);
    }
  }

  const hasChoices =
    mediaType === "movie"
      ? !activeSet.has(0)
      : unsubscribedSeasons.length > 0;

  return (
    <div className="grid gap-4">
      <header>
        <h2 className="m-0 text-section font-semibold">
          {hasSubscriptions ? "管理订阅" : "创建订阅"}
        </h2>
        <p className="mb-0 mt-1 text-meta text-ink-muted">
          目标账号只影响后续巡检，不会迁移已有文件。
        </p>
      </header>

      <section className="border-t border-line pt-4">
        <div className="flex items-start gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-control border border-line bg-surface-inset text-accent">
            <Target className="size-4" />
          </span>
          <div>
            <h3 className="m-0 text-body font-medium">目标入库账号</h3>
            <p className="mb-0 mt-1 text-meta text-ink-muted">
              指定入库账号；不指定时按全局网盘与账号顺序择优；只影响后续巡检。
            </p>
          </div>
        </div>
        <div className="mt-3 grid gap-1.5">
          <label htmlFor="target-account" className="text-meta font-medium text-ink-secondary">
            账号
          </label>
          <Select value={target} onValueChange={setTarget} disabled={accountPending}>
            <SelectTrigger id="target-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="size-4 text-ink-muted" />
                  不指定 · 全部账号择优
                </span>
              </SelectItem>
              {accounts.map((account) => (
                <SelectItem value={String(account.id)} key={account.id}>
                  <span className="inline-flex items-center gap-2">
                    <HardDrive className="size-4 text-ink-muted" />
                    {account.clientName} · {account.displayName}
                    {account.free !== null ? ` · 剩余 ${(account.free / 1024 ** 3).toFixed(1)} GB` : ""}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-meta text-ink-muted">指定账号失败时不会自动改用其他账号。</span>
        </div>
        {hasActive ? (
          <div className="mt-3">
            <Button
              type="button"
              size="sm"
              disabled={accountPending}
              onClick={() => void saveTarget()}
            >
              {accountPending ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Save className="size-4" />
              )}
              {accountPending ? "保存中" : "保存账号设置"}
            </Button>
          </div>
        ) : null}
      </section>

      {seasonsWarning ? (
        <div className="rounded-control border border-warning-line bg-warning-soft px-3 py-2 text-meta text-warning" role="status">
          {seasonsWarning}
        </div>
      ) : null}

      {hasChoices ? (
        <section className="border-t border-line pt-4">
          <div className="flex items-start gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-control border border-line bg-surface-inset text-accent">
              <Check className="size-4" />
            </span>
            <div>
              <h3 className="m-0 text-body font-medium">
                {hasSubscriptions ? "添加订阅季" : "选择订阅季"}
              </h3>
              <p className="mb-0 mt-1 text-meta text-ink-muted">
                {hasSubscriptions
                  ? "新订阅季沿用当前目标账号设置。"
                  : "可一次选择多季；电影直接订阅。"}
              </p>
            </div>
          </div>
          {mediaType === "tv" ? (
            <div className="season-list mt-3">
              {unsubscribedSeasons.map((season) => (
                <label
                  key={season.seasonNumber}
                  className="flex cursor-pointer items-center gap-2.5 rounded-chip border border-line bg-surface-inset px-2.5 py-2 transition-colors hover:border-line-strong hover:bg-surface-hover"
                >
                  <Checkbox
                    checked={selected.includes(season.seasonNumber)}
                    disabled={createPending}
                    onCheckedChange={() => toggleSeason(season.seasonNumber)}
                  />
                  <span className="text-body">第 {season.seasonNumber} 季</span>
                  <small className="ml-auto text-meta text-ink-muted">
                    {season.episodeCount} 集
                  </small>
                </label>
              ))}
            </div>
          ) : (
            <div className="mt-3 rounded-control border border-line bg-surface-inset px-3 py-2 text-meta text-ink-muted">
              电影将以当前目标账号设置创建订阅。
            </div>
          )}
          <div className="mt-3">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={createPending || selected.length === 0}
              onClick={() => void create()}
            >
              {createPending ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" />
              )}
              {createPending
                ? "提交中"
                : mediaType === "movie"
                  ? "订阅电影"
                  : `订阅 ${selected.length} 季`}
            </Button>
          </div>
        </section>
      ) : !seasonsWarning ? (
        <div className="border-t border-line pt-4 text-meta text-ink-muted">
          {mediaType === "movie"
            ? "电影已订阅"
            : seasons.length === 0
              ? "暂无可订阅的季"
              : "全部可选季均已订阅"}
        </div>
      ) : null}

      {accounts.length === 0 ? (
        <div className="rounded-control border border-warning-line bg-warning-soft px-3 py-2 text-meta text-warning">
          尚未绑定网盘账号。可先创建订阅，但巡检前需要在「网盘」中完成登录。
        </div>
      ) : null}
    </div>
  );
}
