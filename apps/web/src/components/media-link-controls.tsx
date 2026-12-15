"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, LoaderCircle, RefreshCw, TriangleAlert, X } from "lucide-react";
import type { CanonicalSeasonMapping, MediaType } from "@drivevision/core";
import { useToast } from "@/components/toast";

interface Identity {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
}

interface CanonicalIdentity {
  metadataSource: "tmdb";
  mediaType: MediaType;
  externalId: string;
}

interface ConflictView {
  id: number;
  kind: "season_mapping" | "subscription_settings" | "legacy_merge";
  detail: Record<string, unknown>;
}

interface RematchOptions {
  linkStatus: "linked" | "unlinked" | "conflict";
  canonicalExternalId: string | null;
  seasonMappings: CanonicalSeasonMapping[];
  sourceSeasons: Array<{
    seasonNumber: number;
    title: string;
    episodeCount: number;
    airDate: string | null;
  }>;
  candidates: Array<{
    externalId: string;
    title: string;
    originalTitle: string;
    year: number | null;
    posterUrl: string | null;
    seasons: Array<{
      seasonNumber: number;
      title: string;
      episodeCount: number;
      airDate: string | null;
    }>;
  }>;
}

interface ApiPayload<T> {
  ok: boolean;
  data?: T;
  error?: { message?: string };
}

interface SettingsSnapshot {
  subscriptionId?: number;
  targetCloudAccountId: number | null;
  targetAccountName?: string | null;
  driveOrder?: unknown;
}

const conflictKindLabels: Record<ConflictView["kind"], string> = {
  season_mapping: "季与集映射冲突",
  subscription_settings: "订阅设置冲突",
  legacy_merge: "旧媒体库合并冲突"
};

export function MediaLinkControls({
  identity,
  linkStatus,
  canonicalIdentity,
  seasonMappings,
  conflicts
}: {
  identity: Identity;
  linkStatus: "linked" | "unlinked" | "conflict";
  canonicalIdentity: CanonicalIdentity | null;
  seasonMappings: CanonicalSeasonMapping[];
  conflicts: ConflictView[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [rematchOpen, setRematchOpen] = useState(false);
  const [busyConflictId, setBusyConflictId] = useState<number | null>(null);

  async function resolveConflict(
    conflictId: number,
    payload:
      | { action: "retry" | "dismiss" }
      | {
          targetCloudAccountId: number | null;
          driveOrder: unknown;
        }
  ) {
    setBusyConflictId(conflictId);
    try {
      const response = await fetch(
        `/api/media-links/conflicts/${conflictId}/resolve`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        }
      );
      const result = (await response.json()) as ApiPayload<unknown>;
      if (!response.ok || !result.ok) {
        throw new Error(result.error?.message ?? "处理关联冲突失败。");
      }
      toast.success("关联冲突已处理。");
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "处理关联冲突失败。"
      );
    } finally {
      setBusyConflictId(null);
    }
  }

  const linked = linkStatus === "linked" && canonicalIdentity;

  return (
    <div className="media-link-controls">
      <div className="row">
        {linked ? (
          <span className="badge badge-success">
            <Link2 size={12} /> 已关联 TMDB #{canonicalIdentity.externalId}
          </span>
        ) : linkStatus === "conflict" ? (
          <span className="badge badge-danger">
            <TriangleAlert size={12} /> TMDB 关联冲突
          </span>
        ) : (
          <span className="badge badge-muted">未关联 TMDB</span>
        )}
        <button
          type="button"
          className="button-secondary"
          onClick={() => setRematchOpen(true)}
        >
          <RefreshCw size={14} />
          重新匹配 TMDB
        </button>
      </div>
      {seasonMappings.length > 0 ? (
        <p className="toolbar-note">
          季映射：
          {seasonMappings
            .map(
              (mapping) =>
                `S${mapping.sourceSeasonNumber} → ${mapping.canonicalSeasonNumbers
                  .map((season) => `S${season}`)
                  .join(" + ")}`
            )
            .join("；")}
        </p>
      ) : null}
      {conflicts.length > 0 ? (
        <div className="media-link-conflicts">
          {conflicts.map((conflict) => {
            const busy = busyConflictId === conflict.id;
            const canonicalSettings =
              conflict.kind === "subscription_settings"
                ? readSettings(conflict.detail.canonicalSettings)
                : null;
            const sourceSettings =
              conflict.kind === "subscription_settings"
                ? readSettings(conflict.detail.sourceSettings)
                : null;
            return (
              <div className="media-link-conflict" key={conflict.id}>
                <div className="media-link-conflict-copy">
                  <strong>{conflictKindLabels[conflict.kind]}</strong>
                  {conflict.kind === "subscription_settings" &&
                  canonicalSettings &&
                  sourceSettings ? (
                    <span>
                      两处订阅的目标账号或巡检顺序不同，请选择保留哪一组设置。
                    </span>
                  ) : (
                    <span>自动合并无法安全完成，可先重新匹配后重试。</span>
                  )}
                </div>
                <div className="row">
                  {conflict.kind === "subscription_settings" &&
                  canonicalSettings &&
                  sourceSettings ? (
                    <>
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() =>
                          void resolveConflict(conflict.id, {
                            targetCloudAccountId:
                              canonicalSettings.targetCloudAccountId,
                            driveOrder: canonicalSettings.driveOrder ?? null
                          })
                        }
                      >
                        保留 TMDB 设置
                      </button>
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() =>
                          void resolveConflict(conflict.id, {
                            targetCloudAccountId:
                              sourceSettings.targetCloudAccountId,
                            driveOrder: sourceSettings.driveOrder ?? null
                          })
                        }
                      >
                        保留来源设置
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={busy}
                      onClick={() =>
                        void resolveConflict(conflict.id, { action: "retry" })
                      }
                    >
                      {busy ? (
                        <LoaderCircle className="spinner" size={14} />
                      ) : (
                        <RefreshCw size={14} />
                      )}
                      重试合并
                    </button>
                  )}
                  <button
                    type="button"
                    className="button-ghost"
                    disabled={busy}
                    onClick={() =>
                      void resolveConflict(conflict.id, { action: "dismiss" })
                    }
                  >
                    忽略
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      <RematchDialog
        identity={identity}
        open={rematchOpen}
        onOpenChange={setRematchOpen}
      />
    </div>
  );
}

function RematchDialog({
  identity,
  open,
  onOpenChange
}: {
  identity: Identity;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [searchText, setSearchText] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [options, setOptions] = useState<RematchOptions | null>(null);
  const [selectedExternalId, setSelectedExternalId] = useState("");
  const [mappings, setMappings] = useState<Record<number, string>>({});

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      return;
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
      media_source: identity.metadataSource,
      media_type: identity.mediaType,
      media_id: identity.externalId
    });
    if (searchText.trim()) {
      query.set("query", searchText.trim());
    }
    setLoading(true);
    setError("");
    void fetch(`/api/media-links/options?${query.toString()}`, {
      signal: controller.signal
    })
      .then(async (response) => {
        const payload = (await response.json()) as ApiPayload<RematchOptions>;
        if (!response.ok || !payload.ok || !payload.data) {
          throw new Error(payload.error?.message ?? "候选加载失败。");
        }
        return payload.data;
      })
      .then((data) => {
        if (!active) {
          return;
        }
        setOptions(data);
        setSelectedExternalId(
          data.canonicalExternalId ?? data.candidates[0]?.externalId ?? ""
        );
        setMappings(
          Object.fromEntries(
            data.seasonMappings.map((mapping) => [
              mapping.sourceSeasonNumber,
              mapping.canonicalSeasonNumbers.join(", ")
            ])
          )
        );
      })
      .catch((err) => {
        if (
          !active ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : "候选加载失败。");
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
  }, [
    open,
    identity.metadataSource,
    identity.mediaType,
    identity.externalId,
    reloadToken
  ]);

  const selectedCandidate =
    options?.candidates.find(
      (candidate) => candidate.externalId === selectedExternalId
    ) ?? null;

  function autoMapSeasons() {
    if (!options || !selectedCandidate || identity.mediaType !== "tv") {
      return;
    }
    setMappings(
      Object.fromEntries(
        options.sourceSeasons
          .filter((season) => season.seasonNumber > 0)
          .map((season) => [
            season.seasonNumber,
            selectedCandidate.seasons.some(
              (candidateSeason) =>
                candidateSeason.seasonNumber === season.seasonNumber
            )
              ? String(season.seasonNumber)
              : ""
          ])
      )
    );
  }

  async function submit() {
    if (!options || !selectedExternalId || pending) {
      return;
    }
    const seasonMappings =
      identity.mediaType === "movie"
        ? []
        : options.sourceSeasons
            .filter((season) => season.seasonNumber > 0)
            .map((season) => ({
              sourceSeasonNumber: season.seasonNumber,
              canonicalSeasonNumbers: parseSeasonNumbers(
                mappings[season.seasonNumber] ?? ""
              )
            }))
            .filter((mapping) => mapping.canonicalSeasonNumbers.length > 0);
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/media-links/rematch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource: identity.metadataSource,
          externalId: identity.externalId,
          mediaType: identity.mediaType,
          canonicalExternalId: selectedExternalId,
          seasonMappings
        })
      });
      const payload = (await response.json()) as ApiPayload<unknown>;
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error?.message ?? "保存关联失败。");
      }
      toast.success("TMDB 关联已更新，订阅状态已按新映射刷新。");
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "保存关联失败。";
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="model-dialog"
      aria-labelledby={titleId}
      aria-modal="true"
      onClose={() => {
        if (open && !pending) {
          onOpenChange(false);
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
            <h2 id={titleId}>重新匹配 TMDB</h2>
            <p>只修改来源别名和季映射，不创建、迁移或取消订阅。</p>
          </div>
          <button
            type="button"
            className="button-ghost"
            aria-label="关闭重新匹配"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            <X size={16} />
          </button>
        </header>
        <div className="model-dialog-body">
          <div className="row">
            <input
              className="input"
              value={searchText}
              placeholder="按 TMDB 片名搜索候选"
              onChange={(event) => setSearchText(event.target.value)}
            />
            <button
              type="button"
              className="button-secondary"
              disabled={loading}
              onClick={() => setReloadToken((value) => value + 1)}
            >
              搜索
            </button>
          </div>
          {loading ? (
            <div className="subscription-dialog-state" role="status">
              <LoaderCircle className="spinner" size={18} />
              <span>正在加载候选...</span>
            </div>
          ) : null}
          {!loading && options ? (
            <>
              {options.candidates.length === 0 ? (
                <p className="muted">没有找到可匹配的 TMDB 作品。</p>
              ) : (
                <div className="rematch-candidate-list">
                  {options.candidates.map((candidate) => (
                    <label
                      key={candidate.externalId}
                      className={`rematch-candidate${
                        selectedExternalId === candidate.externalId
                          ? " is-selected"
                          : ""
                      }`}
                    >
                      <input
                        type="radio"
                        name="tmdb-candidate"
                        checked={
                          selectedExternalId === candidate.externalId
                        }
                        onChange={() =>
                          setSelectedExternalId(candidate.externalId)
                        }
                      />
                      <span>
                        <strong>
                          {candidate.title}
                          {candidate.year ? `（${candidate.year}）` : ""}
                        </strong>
                        <small>
                          TMDB #{candidate.externalId}
                          {candidate.originalTitle &&
                          candidate.originalTitle !== candidate.title
                            ? ` · ${candidate.originalTitle}`
                            : ""}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {identity.mediaType === "tv" &&
              options.sourceSeasons.length > 0 ? (
                <div className="rematch-mapping-list">
                  <div className="row">
                    <h3>确认季映射</h3>
                    <button
                      type="button"
                      className="button-ghost"
                      disabled={!selectedCandidate}
                      onClick={autoMapSeasons}
                    >
                      按季号自动映射
                    </button>
                  </div>
                  {options.sourceSeasons
                    .filter((season) => season.seasonNumber > 0)
                    .map((season) => (
                      <label
                        className="rematch-mapping-row"
                        key={season.seasonNumber}
                      >
                        <span>
                          来源 S{season.seasonNumber}
                          {season.title ? ` · ${season.title}` : ""}
                        </span>
                        <input
                          className="input"
                          value={mappings[season.seasonNumber] ?? ""}
                          placeholder="TMDB 季号，多个用逗号分隔"
                          onChange={(event) =>
                            setMappings((current) => ({
                              ...current,
                              [season.seasonNumber]: event.target.value
                            }))
                          }
                        />
                      </label>
                    ))}
                </div>
              ) : null}
            </>
          ) : null}
          {error ? (
            <p className="form-feedback is-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="model-dialog-actions">
          <button
            type="button"
            className="button-secondary"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="button"
            disabled={loading || pending || !selectedExternalId}
            onClick={() => void submit()}
          >
            {pending ? (
              <LoaderCircle className="spinner" size={15} />
            ) : (
              <Link2 size={15} />
            )}
            {pending ? "保存中" : "确认匹配"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function parseSeasonNumbers(value: string): number[] {
  return [
    ...new Set(
      value
        .split(/[,，\s]+/)
        .map((part) => Number(part.trim()))
        .filter((season) => Number.isInteger(season) && season > 0)
    )
  ].sort((left, right) => left - right);
}

function readSettings(value: unknown): SettingsSnapshot | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    record.targetCloudAccountId !== null &&
    typeof record.targetCloudAccountId !== "number"
  ) {
    return null;
  }
  return {
    subscriptionId:
      typeof record.subscriptionId === "number"
        ? record.subscriptionId
        : undefined,
    targetCloudAccountId: record.targetCloudAccountId as number | null,
    targetAccountName:
      typeof record.targetAccountName === "string"
        ? record.targetAccountName
        : null,
    driveOrder: record.driveOrder
  };
}
