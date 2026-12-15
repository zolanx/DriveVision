"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import {
  CircleCheck,
  Heart,
  LoaderCircle,
  Save,
  X
} from "lucide-react";
import type { MediaType } from "@drivevision/core";
import { useToast } from "@/components/toast";

interface SubscriptionSeasonOption {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  airDate: string | null;
  subscribed: boolean;
}

interface SubscriptionOptionsData {
  title: string;
  year: number | null;
  posterUrl: string | null;
  seasons: SubscriptionSeasonOption[];
  warning?: string | null;
}

interface ApiPayload<T> {
  ok: boolean;
  data?: T;
  error?: { message?: string };
}

export function SubscriptionHeart({
  metadataSource,
  externalId,
  mediaType,
  title,
  subscribed,
  fullyIngested = false,
  disabled = false,
  className
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  subscribed: boolean;
  fullyIngested?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [confirmedSubscribed, setConfirmedSubscribed] =
    useState(subscribed);
  const [pending, setPending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    setConfirmedSubscribed(subscribed);
  }, [subscribed]);

  const classes = [
    "subscription-heart",
    fullyIngested
      ? "is-completed"
      : confirmedSubscribed
        ? "is-subscribed"
        : "",
    className ?? ""
  ]
    .filter(Boolean)
    .join(" ");

  function handleMovieClick() {
    if (pending || disabled || mediaType !== "movie") {
      return;
    }
    const nextSubscribed = !confirmedSubscribed;
    void (async () => {
      setPending(true);
      try {
        const response = await fetch(
          nextSubscribed
            ? "/api/subscriptions"
            : "/api/subscriptions/cancel",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              nextSubscribed
                ? {
                    metadataSource,
                    externalId,
                    mediaType: "movie",
                    seasonNumbers: [0]
                  }
                : {
                    metadataSource,
                    externalId,
                    mediaType: "movie"
                  }
            )
          }
        );
        const payload = (await response.json()) as ApiPayload<unknown>;
        if (!response.ok || !payload.ok) {
          throw new Error(
            payload.error?.message ??
              (nextSubscribed ? "订阅失败。" : "取消订阅失败。")
          );
        }
        setConfirmedSubscribed(nextSubscribed);
        toast.success(
          nextSubscribed
            ? `已订阅《${title}》。`
            : `已取消订阅《${title}》，已入库文件与覆盖记录已保留。`
        );
        router.refresh();
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : nextSubscribed
              ? "订阅失败。"
              : "取消订阅失败。"
        );
      } finally {
        setPending(false);
      }
    })();
  }

  function handleClick() {
    if (pending || disabled) {
      return;
    }
    if (mediaType === "movie") {
      handleMovieClick();
      return;
    }
    setDialogOpen(true);
  }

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
  const tooltip = fullyIngested
    ? `${statusLabel} · ${actionLabel}`
    : statusLabel;
  return (
    <>
      <button
        type="button"
        className={classes}
        aria-label={actionLabel}
        title={tooltip}
        aria-haspopup={mediaType === "tv" ? "dialog" : undefined}
        disabled={pending || disabled}
        onClick={handleClick}
      >
        {pending ? (
          <LoaderCircle className="spinner" size={16} aria-hidden="true" />
        ) : fullyIngested ? (
          <CircleCheck size={18} aria-hidden="true" />
        ) : (
          <Heart
            size={17}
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
  const router = useRouter();
  const toast = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [options, setOptions] = useState<SubscriptionOptionsData | null>(
    null
  );
  const [toggles, setToggles] = useState<Record<number, boolean>>({});
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = previousOverflow;
      };
    }
    if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let active = true;
    const controller = new AbortController();
    const query = new URLSearchParams({
      media_source: metadataSource,
      media_type: "tv",
      media_id: externalId
    });
    setLoading(true);
    setLoadError("");
    setSubmitError("");
    setOptions(null);
    setToggles({});
    void fetch(`/api/subscriptions/options?${query.toString()}`, {
      signal: controller.signal
    })
      .then(async (response) => {
        const payload = (await response.json()) as ApiPayload<SubscriptionOptionsData>;
        if (!response.ok || !payload.ok || !payload.data) {
          throw new Error(payload.error?.message ?? "订阅选项加载失败。");
        }
        return payload.data;
      })
      .then((data) => {
        if (!active) {
          return;
        }
        setOptions(data);
        setToggles(
          Object.fromEntries(
            data.seasons.map((season) => [
              season.seasonNumber,
              season.subscribed
            ])
          )
        );
      })
      .catch((error) => {
        if (
          !active ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setLoadError(
          error instanceof Error ? error.message : "订阅选项加载失败。"
        );
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [open, metadataSource, externalId, reloadToken]);

  const dirty = Boolean(
    options?.seasons.some(
      (season) =>
        Boolean(toggles[season.seasonNumber]) !== season.subscribed
    )
  );

  async function save() {
    if (!options || !dirty || pending) {
      return;
    }
    setPending(true);
    setSubmitError("");
    try {
      const response = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType: "tv",
          seasons: options.seasons.map((season) => ({
            seasonNumber: season.seasonNumber,
            subscribed: Boolean(toggles[season.seasonNumber])
          }))
        })
      });
      const payload = (await response.json()) as ApiPayload<{
        createdSeasons: number[];
        removedSeasons: number[];
      }>;
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error?.message ?? "保存订阅失败。");
      }
      const created = payload.data?.createdSeasons.length ?? 0;
      const removed = payload.data?.removedSeasons.length ?? 0;
      toast.success(
        created > 0 && removed > 0
          ? `订阅已更新：新增 ${created} 季，取消 ${removed} 季。`
          : created > 0
            ? `已订阅 ${created} 季。`
            : removed > 0
              ? `已取消 ${removed} 季，已入库文件与覆盖记录已保留。`
              : "订阅状态未变化。"
      );
      const nextSubscribed = options.seasons.some((season) =>
        Boolean(toggles[season.seasonNumber])
      );
      onOpenChange(false);
      onSaved(nextSubscribed);
      router.refresh();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "保存订阅失败。";
      setSubmitError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="model-dialog subscription-dialog"
      aria-labelledby={titleId}
      aria-modal="true"
      onClose={() => {
        if (open && !pending) {
          onOpenChange(false);
        }
      }}
      onCancel={(event) => {
        if (pending) {
          event.preventDefault();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pending) {
          onOpenChange(false);
        }
      }}
    >
      <div className="model-dialog-shell">
        <header className="model-dialog-head">
          <div>
            <h2 id={titleId}>订阅《{options?.title ?? title}》</h2>
            <p>按季切换订阅开关，保存后只创建或取消发生变化的季。</p>
          </div>
          <button
            className="button-ghost"
            type="button"
            aria-label="关闭订阅弹窗"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            <X size={16} />
          </button>
        </header>
        <div className="model-dialog-body">
          {loading ? (
            <div className="subscription-dialog-state" role="status">
              <LoaderCircle className="spinner" size={18} />
              <span>正在加载季列表...</span>
            </div>
          ) : null}
          {!loading && loadError ? (
            <div
              className="subscription-dialog-state is-error"
              role="alert"
            >
              <span>{loadError}</span>
              <button
                className="button-secondary"
                type="button"
                onClick={() => setReloadToken((value) => value + 1)}
              >
                重新加载
              </button>
            </div>
          ) : null}
          {!loading && !loadError && options ? (
            <>
              {options.warning ? (
                <p className="subscription-dialog-warning">
                  {options.warning}
                </p>
              ) : null}
              {options.seasons.length === 0 ? (
                <p className="muted">暂无可订阅的季。</p>
              ) : (
                <div className="subscription-season-list">
                  {options.seasons.map((season) => {
                    const checked = Boolean(
                      toggles[season.seasonNumber]
                    );
                    return (
                      <div
                        className="subscription-season-row"
                        key={season.seasonNumber}
                      >
                        <div className="subscription-season-poster">
                          {options.posterUrl ? (
                            <Image
                              src={options.posterUrl}
                              alt=""
                              fill
                              sizes="48px"
                              unoptimized
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <div className="poster-placeholder">
                              {options.title.slice(0, 1)}
                            </div>
                          )}
                        </div>
                        <div className="subscription-season-copy">
                          <div className="subscription-season-title">
                            {season.title ||
                              `第 ${season.seasonNumber} 季`}
                          </div>
                          <div className="subscription-season-meta">
                            {season.episodeCount > 0
                              ? `${season.episodeCount} 集`
                              : "集数待定"}
                            {season.airDate
                              ? ` · 首播于 ${season.airDate}`
                              : ""}
                          </div>
                          <div className="subscription-season-tags">
                            <span className="badge badge-muted">
                              第 {season.seasonNumber} 季
                            </span>
                            {season.subscribed ? (
                              <span className="badge badge-success">
                                当前已订阅
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <label className="subscription-season-switch">
                          <input
                            type="checkbox"
                            role="switch"
                            checked={checked}
                            disabled={pending}
                            aria-label={`第 ${season.seasonNumber} 季订阅`}
                            onChange={(event) => {
                              setToggles((current) => ({
                                ...current,
                                [season.seasonNumber]:
                                  event.target.checked
                              }));
                              setSubmitError("");
                            }}
                          />
                          <span
                            className="subscription-season-switch-track"
                            aria-hidden="true"
                          />
                        </label>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}
          {submitError ? (
            <p className="form-feedback is-error" role="alert">
              {submitError}
            </p>
          ) : null}
        </div>
        <div className="model-dialog-actions">
          <button
            className="button-secondary"
            type="button"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </button>
          <button
            className="button"
            type="button"
            disabled={
              loading ||
              pending ||
              !options ||
              !dirty ||
              Boolean(loadError)
            }
            onClick={() => void save()}
          >
            {pending ? (
              <LoaderCircle className="spinner" size={15} />
            ) : (
              <Save size={15} />
            )}
            {pending ? "保存中" : "保存订阅"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
