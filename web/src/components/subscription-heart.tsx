import { useEffect, useMemo, useState } from "react";
import {
  CircleCheck,
  Heart,
  LoaderCircle,
  Save
} from "lucide-react";
import {
  cancelSubscriptions,
  createSubscriptions,
  subscriptionOptions,
  type SubscriptionOptions
} from "@/api";
import { cn } from "@/lib/utils";
import type { MediaType } from "@/lib/media-routes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

export function SubscriptionHeart({
  metadataSource,
  externalId,
  mediaType,
  title,
  subscribed,
  fullyIngested = false,
  disabled = false,
  overlay = false,
  className,
  onChanged
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  subscribed: boolean;
  fullyIngested?: boolean;
  disabled?: boolean;
  overlay?: boolean;
  className?: string;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [confirmedSubscribed, setConfirmedSubscribed] = useState(subscribed);
  const [pending, setPending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    setConfirmedSubscribed(subscribed);
  }, [subscribed]);

  const actionLabel =
    mediaType === "movie"
      ? confirmedSubscribed
        ? `取消订阅《${title}》`
        : `订阅《${title}》`
      : confirmedSubscribed
        ? `管理《${title}》的订阅`
        : `订阅《${title}》`;
  const statusLabel = fullyIngested
    ? "完整入库"
    : confirmedSubscribed
      ? "订阅中"
      : "未订阅";

  async function toggleMovie() {
    if (pending || disabled || mediaType !== "movie") return;
    const nextSubscribed = !confirmedSubscribed;
    setPending(true);
    try {
      if (nextSubscribed) {
        await createSubscriptions({
          metadataSource,
          externalId,
          mediaType: "movie",
          seasonNumbers: [0]
        });
      } else {
        await cancelSubscriptions({
          metadataSource,
          externalId,
          mediaType: "movie"
        });
      }
      setConfirmedSubscribed(nextSubscribed);
      toast.success(
        nextSubscribed
          ? `已订阅《${title}》。`
          : `已取消订阅《${title}》，已入库文件与覆盖记录已保留。`
      );
      onChanged?.();
    } catch (caught) {
      toast.error(
        caught instanceof Error
          ? caught.message
          : nextSubscribed
            ? "订阅失败。"
            : "取消订阅失败。"
      );
    } finally {
      setPending(false);
    }
  }

  function handleClick() {
    if (pending || disabled) return;
    if (mediaType === "movie") {
      void toggleMovie();
      return;
    }
    setDialogOpen(true);
  }

  return (
    <>
      <button
        type="button"
        className={cn(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-control border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none disabled:opacity-55",
          overlay
            ? "border-transparent bg-media-overlay text-media-overlay-ink hover:border-accent"
            : fullyIngested
              ? "border-success-line bg-success-soft text-success"
              : confirmedSubscribed
                ? "border-heart-line bg-heart-soft text-heart"
                : "border-line-strong bg-surface-raised text-ink-secondary hover:border-accent-line hover:bg-surface-hover hover:text-ink",
          overlay && fullyIngested && "text-success",
          overlay && confirmedSubscribed && !fullyIngested && "text-heart",
          className
        )}
        aria-label={actionLabel}
        title={
          fullyIngested
            ? `${statusLabel} · ${actionLabel}`
            : statusLabel
        }
        aria-haspopup={mediaType === "tv" ? "dialog" : undefined}
        disabled={pending || disabled}
        onClick={handleClick}
      >
        {pending ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        ) : fullyIngested ? (
          <CircleCheck className="size-[18px]" aria-hidden="true" />
        ) : (
          <Heart
            className="size-[17px]"
            fill={confirmedSubscribed ? "currentColor" : "none"}
            aria-hidden="true"
          />
        )}
      </button>
      {mediaType === "tv" ? (
        <SubscriptionDialog
          metadataSource={metadataSource}
          externalId={externalId}
          title={title}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onSaved={(nextSubscribed) => {
            setConfirmedSubscribed(nextSubscribed);
            onChanged?.();
          }}
        />
      ) : null}
    </>
  );
}

function SubscriptionDialog({
  metadataSource,
  externalId,
  title,
  open,
  onOpenChange,
  onSaved
}: {
  metadataSource: string;
  externalId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (subscribed: boolean) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [options, setOptions] = useState<SubscriptionOptions | null>(null);
  const [toggles, setToggles] = useState<Record<number, boolean>>({});
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setLoadError("");
    setSubmitError("");
    setOptions(null);
    setToggles({});
    subscriptionOptions(metadataSource, "tv", externalId)
      .then((value) => {
        if (!active) return;
        setOptions(value);
        setToggles(
          Object.fromEntries(
            value.seasons.map((season) => [
              season.seasonNumber,
              season.subscribed
            ])
          )
        );
      })
      .catch((caught) => {
        if (!active) return;
        setLoadError(caught instanceof Error ? caught.message : "订阅选项加载失败。");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, metadataSource, externalId, reloadToken]);

  const dirty = useMemo(
    () =>
      Boolean(
        options?.seasons.some(
          (season) =>
            Boolean(toggles[season.seasonNumber]) !== season.subscribed
        )
      ),
    [options, toggles]
  );

  async function save() {
    if (!options || !dirty || pending) return;
    setPending(true);
    setSubmitError("");
    try {
      const result = (await createSubscriptions({
        metadataSource,
        externalId,
        mediaType: "tv",
        seasons: options.seasons.map((season) => ({
          seasonNumber: season.seasonNumber,
          subscribed: Boolean(toggles[season.seasonNumber])
        }))
      })) as { createdSeasons?: number[]; removedSeasons?: number[] };
      const created = result.createdSeasons?.length ?? 0;
      const removed = result.removedSeasons?.length ?? 0;
      toast.success(
        created > 0 && removed > 0
          ? `订阅已更新：新增 ${created} 季，取消 ${removed} 季。`
          : created > 0
            ? `已订阅 ${created} 季。`
            : removed > 0
              ? `已取消 ${removed} 季，已入库文件与覆盖记录已保留。`
              : "订阅状态未变化。"
      );
      onOpenChange(false);
      onSaved(
        options.seasons.some((season) => Boolean(toggles[season.seasonNumber]))
      );
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "保存订阅失败。";
      setSubmitError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>订阅《{options?.title ?? title}》</DialogTitle>
          <DialogDescription>
            按季切换订阅开关，保存后只创建或取消发生变化的季。
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="flex items-center gap-2 rounded-control border border-line bg-surface-inset px-3 py-4 text-body text-ink-muted" role="status">
            <LoaderCircle className="size-4 animate-spin" />
            正在加载季列表…
          </div>
        ) : null}
        {!loading && loadError ? (
          <div className="flex items-center justify-between gap-3 rounded-control border border-danger-line bg-danger-soft px-3 py-3 text-body text-danger" role="alert">
            <span>{loadError}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setReloadToken((value) => value + 1)}>
              重新加载
            </Button>
          </div>
        ) : null}
        {!loading && !loadError && options ? (
          <>
            {options.warning ? (
              <p className="mb-3 rounded-control border border-warning-line bg-warning-soft px-3 py-2 text-meta text-warning">
                {options.warning}
              </p>
            ) : null}
            {options.seasons.length === 0 ? (
              <p className="text-body text-ink-muted">暂无可订阅的季。</p>
            ) : (
              <div className="season-list">
                {options.seasons.map((season) => {
                  const checked = Boolean(toggles[season.seasonNumber]);
                  return (
                    <div
                      key={season.seasonNumber}
                      className="flex items-center gap-3 rounded-control border border-line bg-surface-inset p-2.5"
                    >
                      <div className="relative w-12 shrink-0 overflow-hidden rounded-chip bg-surface-raised" style={{ aspectRatio: "2 / 3" }}>
                        {options.posterUrl ? (
                          <img
                            src={options.posterUrl}
                            alt=""
                            className="h-full w-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="grid h-full w-full place-items-center text-sm font-semibold text-ink-muted">
                            {options.title.slice(0, 1)}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium">
                          {season.title || `第 ${season.seasonNumber} 季`}
                        </div>
                        <div className="mt-0.5 text-meta text-ink-muted">
                          {season.episodeCount > 0 ? `${season.episodeCount} 集` : "集数待定"}
                          {season.airDate ? ` · 首播于 ${season.airDate}` : ""}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          <span className="rounded-chip border border-line bg-surface-hover px-1.5 py-0.5 text-meta text-ink-muted">
                            第 {season.seasonNumber} 季
                          </span>
                          {season.subscribed ? (
                            <span className="rounded-chip border border-success-line bg-success-soft px-1.5 py-0.5 text-meta text-success">
                              当前已订阅
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <Switch
                        checked={checked}
                        disabled={pending}
                        aria-label={`第 ${season.seasonNumber} 季订阅`}
                        onCheckedChange={(next) => {
                          setToggles((current) => ({
                            ...current,
                            [season.seasonNumber]: next
                          }));
                          setSubmitError("");
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
        {submitError ? (
          <p className="mt-3 text-meta text-danger" role="alert">
            {submitError}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={loading || pending || !options || !dirty || Boolean(loadError)}
            onClick={() => void save()}
          >
            {pending ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
            {pending ? "保存中" : "保存订阅"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
