import { useEffect, useMemo, useState } from "react";
import {
  Link2,
  LoaderCircle,
  RefreshCw,
  TriangleAlert
} from "lucide-react";
import {
  mediaLinkOptions,
  metadataDetail,
  rematchMedia,
  resolveLinkConflict,
  type MediaIdentityRef,
  type MediaLinkConflict,
  type RematchOptions,
  type SeasonMapping
} from "@/api";
import { imageUrl } from "@/api";
import type { MediaIdentity } from "@/lib/media-routes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

const conflictLabels: Record<string, string> = {
  season_mapping: "季与集映射冲突",
  subscription_settings: "订阅设置冲突",
  legacy_merge: "旧媒体库合并冲突"
};

interface SettingsSnapshot {
  targetCloudAccountId: number | null;
  targetAccountName?: string | null;
}

export function MediaLinkControls({
  identity,
  linkStatus,
  canonicalIdentity,
  seasonMappings,
  conflicts,
  onChanged
}: {
  identity: MediaIdentity;
  linkStatus: "linked" | "unlinked" | "conflict";
  canonicalIdentity: MediaIdentityRef | null;
  seasonMappings: SeasonMapping[];
  conflicts: MediaLinkConflict[];
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [rematchOpen, setRematchOpen] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const linked = linkStatus === "linked" && canonicalIdentity;

  async function resolve(conflictId: number, payload: Record<string, unknown>) {
    setBusyId(conflictId);
    try {
      await resolveLinkConflict(conflictId, payload);
      toast.success("关联冲突已处理。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "处理关联冲突失败。");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-3 grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {linked ? (
          <span className="inline-flex items-center gap-1 rounded-chip border border-success-line bg-success-soft px-2 py-0.5 text-meta font-medium text-success">
            <Link2 className="size-3" />
            已关联 TMDB #{canonicalIdentity.externalId}
          </span>
        ) : linkStatus === "conflict" ? (
          <span className="inline-flex items-center gap-1 rounded-chip border border-danger-line bg-danger-soft px-2 py-0.5 text-meta font-medium text-danger">
            <TriangleAlert className="size-3" />
            TMDB 关联冲突
          </span>
        ) : (
          <span className="rounded-chip border border-line bg-surface-hover px-2 py-0.5 text-meta text-ink-muted">
            未关联 TMDB
          </span>
        )}
        <Button type="button" size="sm" onClick={() => setRematchOpen(true)}>
          <RefreshCw className="size-3.5" />
          重新匹配 TMDB
        </Button>
      </div>
      {seasonMappings.length > 0 ? (
        <p className="m-0 text-meta text-ink-muted">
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
        <div className="grid gap-2">
          {conflicts.map((conflict) => {
            const busy = busyId === conflict.id;
            const canonicalSettings =
              conflict.kind === "subscription_settings"
                ? readSettings(conflict.detail.canonicalSettings)
                : null;
            const sourceSettings =
              conflict.kind === "subscription_settings"
                ? readSettings(conflict.detail.sourceSettings)
                : null;
            return (
              <div
                key={conflict.id}
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-control border border-warning-line bg-warning-soft px-3 py-2.5"
              >
                <div className="grid min-w-56 flex-1 gap-0.5">
                  <strong className="text-body font-medium">
                    {conflictLabels[conflict.kind] ?? "关联冲突"}
                  </strong>
                  <span className="text-meta text-ink-secondary">
                    {conflict.kind === "subscription_settings" &&
                    canonicalSettings &&
                    sourceSettings
                      ? "两处订阅的目标账号不同，请选择保留哪一组设置。"
                      : "自动合并无法安全完成，可先重新匹配后重试。"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {conflict.kind === "subscription_settings" &&
                  canonicalSettings &&
                  sourceSettings ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void resolve(conflict.id, {
                            targetCloudAccountId:
                              canonicalSettings.targetCloudAccountId
                          })
                        }
                      >
                        保留 TMDB 设置
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void resolve(conflict.id, {
                            targetCloudAccountId:
                              sourceSettings.targetCloudAccountId
                          })
                        }
                      >
                        保留来源设置
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void resolve(conflict.id, { action: "retry" })}
                    >
                      {busy ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="size-3.5" />
                      )}
                      重试合并
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void resolve(conflict.id, { action: "dismiss" })}
                  >
                    忽略
                  </Button>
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
        onChanged={onChanged}
      />
    </div>
  );
}

function RematchDialog({
  identity,
  open,
  onOpenChange,
  onChanged
}: {
  identity: MediaIdentity;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [searchText, setSearchText] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [options, setOptions] = useState<RematchOptions | null>(null);
  const [selectedExternalId, setSelectedExternalId] = useState("");
  const [mappings, setMappings] = useState<Record<number, string>>({});
  const [candidateSeasons, setCandidateSeasons] = useState<number[]>([]);
  const [candidateLoading, setCandidateLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError("");
    mediaLinkOptions(
      identity.metadataSource,
      identity.mediaType,
      identity.externalId,
      searchText
    )
      .then((value) => {
        if (!active) return;
        setOptions(value);
        setSelectedExternalId(
          value.canonicalExternalId ?? value.candidates[0]?.externalId ?? ""
        );
        setMappings(
          Object.fromEntries(
            value.seasonMappings.map((mapping) => [
              mapping.sourceSeasonNumber,
              mapping.canonicalSeasonNumbers.join(", ")
            ])
          )
        );
      })
      .catch((caught) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "候选加载失败。");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, identity.metadataSource, identity.mediaType, identity.externalId, reloadToken]);

  useEffect(() => {
    if (!open || identity.mediaType !== "tv" || !selectedExternalId) {
      setCandidateSeasons([]);
      return;
    }
    let active = true;
    setCandidateLoading(true);
    metadataDetail("tmdb", "tv", selectedExternalId)
      .then((detail) => {
        if (!active) return;
        setCandidateSeasons(
          detail.seasons
            .filter((season) => season.seasonNumber > 0 && season.episodeCount > 0)
            .map((season) => season.seasonNumber)
        );
      })
      .catch(() => {
        if (active) setCandidateSeasons([]);
      })
      .finally(() => {
        if (active) setCandidateLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, identity.mediaType, selectedExternalId]);

  const selectedCandidate = useMemo(
    () =>
      options?.candidates.find(
        (candidate) => candidate.externalId === selectedExternalId
      ) ?? null,
    [options, selectedExternalId]
  );

  function autoMap() {
    if (!options || !selectedCandidate || identity.mediaType !== "tv") return;
    setMappings(
      Object.fromEntries(
        options.sourceSeasons
          .filter((season) => season.seasonNumber > 0)
          .map((season) => [
            season.seasonNumber,
            candidateSeasons.includes(season.seasonNumber)
              ? String(season.seasonNumber)
              : ""
          ])
      )
    );
  }

  async function submit() {
    if (!options || !selectedExternalId || pending) return;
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
      await rematchMedia({
        metadataSource: identity.metadataSource,
        externalId: identity.externalId,
        mediaType: identity.mediaType,
        canonicalExternalId: selectedExternalId,
        seasonMappings
      });
      toast.success("TMDB 关联已更新，订阅状态已按新映射刷新。");
      onOpenChange(false);
      onChanged?.();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "保存关联失败。";
      setError(message);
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
          <DialogTitle>重新匹配 TMDB</DialogTitle>
          <DialogDescription>
            只修改来源别名和季映射，不创建、迁移或取消订阅。
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            value={searchText}
            placeholder="按 TMDB 片名搜索候选"
            onChange={(event) => setSearchText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                setReloadToken((value) => value + 1);
              }
            }}
          />
          <Button
            type="button"
            disabled={loading}
            onClick={() => setReloadToken((value) => value + 1)}
          >
            搜索
          </Button>
        </div>
        {loading ? (
          <div className="mt-3 flex items-center gap-2 rounded-control border border-line bg-surface-inset px-3 py-3 text-body text-ink-muted" role="status">
            <LoaderCircle className="size-4 animate-spin" />
            正在加载候选…
          </div>
        ) : null}
        {!loading && options ? (
          <div className="mt-3 grid gap-3">
            {options.candidates.length === 0 ? (
              <p className="m-0 text-body text-ink-muted">没有找到可匹配的 TMDB 作品。</p>
            ) : (
              <div className="season-list">
                {options.candidates.map((candidate) => (
                  <label
                    key={candidate.externalId}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-control border px-3 py-2.5 ${
                      selectedExternalId === candidate.externalId
                        ? "border-accent-line bg-accent-soft"
                        : "border-line bg-surface-inset"
                    }`}
                  >
                    <input
                      type="radio"
                      name="tmdb-candidate"
                      className="mt-1"
                      checked={selectedExternalId === candidate.externalId}
                      onChange={() => setSelectedExternalId(candidate.externalId)}
                    />
                    {candidate.posterPath ? (
                      <img
                        src={imageUrl("tmdb", candidate.posterPath, "small")}
                        alt=""
                        className="h-16 w-11 shrink-0 rounded-chip object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : null}
                    <span className="grid min-w-0 gap-0.5">
                      <strong className="text-body font-medium">
                        {candidate.title}
                        {candidate.year ? `（${candidate.year}）` : ""}
                      </strong>
                      <small className="text-meta text-ink-muted">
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
            {identity.mediaType === "tv" && options.sourceSeasons.length > 0 ? (
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="m-0 text-body font-medium">确认季映射</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!selectedCandidate || candidateLoading}
                    onClick={autoMap}
                  >
                    {candidateLoading ? "加载季…" : "按季号自动映射"}
                  </Button>
                </div>
                {options.sourceSeasons
                  .filter((season) => season.seasonNumber > 0)
                  .map((season) => (
                    <label className="rematch-mapping-row" key={season.seasonNumber}>
                      <span className="text-body text-ink-secondary">
                        来源 S{season.seasonNumber}
                        {season.title ? ` · ${season.title}` : ""}
                      </span>
                      <Input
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
          </div>
        ) : null}
        {error ? (
          <p className="mb-0 mt-3 text-meta text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={loading || pending || !selectedExternalId}
            onClick={() => void submit()}
          >
            {pending ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Link2 className="size-4" />
            )}
            {pending ? "保存中" : "确认匹配"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    record.targetCloudAccountId !== null &&
    typeof record.targetCloudAccountId !== "number"
  ) {
    return null;
  }
  return {
    targetCloudAccountId: record.targetCloudAccountId as number | null,
    targetAccountName:
      typeof record.targetAccountName === "string"
        ? record.targetAccountName
        : null
  };
}
