import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, HardDrive, PlayCircle } from "lucide-react";
import {
  catalogEntry,
  episodes as fetchEpisodes,
  imageUrl,
  mediaStatus,
  type CatalogEntry,
  type EpisodeState,
  type MediaStatus
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { EpisodeGrid, EpisodeLegend } from "@/components/episode-grid";
import { LibraryDeleteButton } from "@/components/library-delete";
import { LibraryMaintenance } from "@/components/library-maintenance";
import {
  isAiredDate,
  subscriptionDetailHref,
  type MediaIdentity
} from "@/lib/media-routes";
import {
  mapCanonicalEntryForSource,
  mapCanonicalEpisodesForSource
} from "@/lib/media-status";

export function LibraryDetail({ identity }: { identity: MediaIdentity }) {
  const navigate = useNavigate();
  const [entry, setEntry] = useState<CatalogEntry | null>(null);
  const [episodeStates, setEpisodeStates] = useState<EpisodeState[]>([]);
  const [dataIdentity, setDataIdentity] = useState<MediaIdentity>(identity);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load(showLoading: boolean) {
    if (showLoading) setLoading(true);
    setError("");
    try {
      const resolution = await mediaStatus(
        identity.metadataSource,
        identity.mediaType,
        identity.externalId
      ).catch(() => null);
      let nextEntry: CatalogEntry | null = null;
      let nextEpisodes: EpisodeState[] = [];
      let nextIdentity = identity;
      const conflicts = resolution?.conflicts ?? [];
      const seasonMappings = resolution?.seasonMappings ?? [];

      if (
        resolution &&
        resolution.linkStatus === "linked" &&
        resolution.canonicalIdentity &&
        conflicts.length === 0 &&
        (identity.mediaType === "movie" || seasonMappings.length > 0)
      ) {
        const canonicalIdentity = identityFromCanonical(
          resolution,
          identity.mediaType
        );
        if (canonicalIdentity) {
          const canonicalEntry = await catalogEntry(
            canonicalIdentity.metadataSource,
            canonicalIdentity.mediaType,
            canonicalIdentity.externalId
          ).catch(() => null);
          if (canonicalEntry) {
            nextEntry =
              identity.mediaType === "tv"
                ? mapCanonicalEntryForSource(
                    canonicalEntry,
                    seasonMappings
                  )
                : canonicalEntry;
            nextIdentity = canonicalIdentity;
            if (identity.mediaType === "tv") {
              const canonicalEpisodes = await fetchEpisodes(
                canonicalIdentity.metadataSource,
                "tv",
                canonicalIdentity.externalId
              ).catch(() => []);
              nextEpisodes = mapCanonicalEpisodesForSource(
                canonicalEpisodes,
                seasonMappings
              );
            }
          }
        }
      }

      if (!nextEntry) {
        const direct = await catalogEntry(
          identity.metadataSource,
          identity.mediaType,
          identity.externalId
        ).catch(() => null);
        if (direct) {
          nextEntry = direct;
          nextIdentity = identity;
          if (identity.mediaType === "tv") {
            nextEpisodes = await fetchEpisodes(
              identity.metadataSource,
              "tv",
              identity.externalId
            ).catch(() => []);
          }
        }
      }

      if (!nextEntry && resolution?.canonicalIdentity) {
        const canonicalIdentity = identityFromCanonical(
          resolution,
          identity.mediaType
        );
        if (canonicalIdentity) {
          const canonicalEntry = await catalogEntry(
            canonicalIdentity.metadataSource,
            canonicalIdentity.mediaType,
            canonicalIdentity.externalId
          ).catch(() => null);
          if (canonicalEntry) {
            nextEntry = canonicalEntry;
            nextIdentity = canonicalIdentity;
            if (identity.mediaType === "tv") {
              nextEpisodes = await fetchEpisodes(
                canonicalIdentity.metadataSource,
                "tv",
                canonicalIdentity.externalId
              ).catch(() => []);
            }
          }
        }
      }

      setEntry(nextEntry);
      setEpisodeStates(nextEpisodes);
      setDataIdentity(nextIdentity);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity.metadataSource, identity.mediaType, identity.externalId]);

  if (loading) return <Loading />;
  if (!entry) {
    return (
      <>
        <BackLink />
        <ErrorBox message={error} />
        <EmptyState
          title="媒体库中没有该作品"
          description="订阅后需要完成一次文件入库，媒体库条目才会创建。"
          action={
            <Button asChild variant="primary">
              <Link to={subscriptionDetailHref(identity, { from: "library" })}>
                创建订阅
              </Link>
            </Button>
          }
        />
      </>
    );
  }

  const seasons = entry.seasons ?? [];
  const accountDistribution = entry.accountDistribution ?? [];
  const totalEpisodes = seasons.reduce(
    (sum, season) => sum + season.totalEpisodes,
    0
  );
  const airedEpisodes = seasons.reduce(
    (sum, season) => sum + season.airedEpisodes,
    0
  );
  const coveredEpisodes = seasons.reduce(
    (sum, season) => sum + season.coveredEpisodes,
    0
  );
  const ignoredEpisodes = seasons.reduce(
    (sum, season) => sum + season.ignoredEpisodes,
    0
  );
  const ignoredAiredEpisodes = seasons.reduce(
    (sum, season) => sum + season.ignoredAiredEpisodes,
    0
  );
  const visibleTotalEpisodes = Math.max(0, totalEpisodes - ignoredEpisodes);
  const visibleAiredEpisodes = Math.max(0, airedEpisodes - ignoredAiredEpisodes);
  const coveredAiredEpisodes = seasons.reduce(
    (sum, season) => sum + season.coveredAiredEpisodes,
    0
  );
  const missingEpisodes = Math.max(
    0,
    visibleAiredEpisodes - coveredAiredEpisodes
  );
  const backdropUrl = imageUrl(
    entry.metadataSource,
    entry.backdropPath,
    "original"
  );
  const posterUrl = imageUrl(
    entry.metadataSource,
    entry.posterPath,
    "medium"
  );
  const subscriptionLabel =
    entry.subscriptionStatus === "active"
      ? "订阅中"
      : entry.subscriptionStatus === "completed"
        ? "已完成"
        : "已取消";
  const visibleEpisodeCount = episodeStates.filter(
    (episode) => episode.state !== "ignored"
  ).length;
  const episodeEmptyText =
    episodeStates.length > 0
      ? "当前没有入库剧集。"
      : "暂无剧集数据，首次巡检时会自动获取剧集信息。";

  return (
    <>
      <BackLink />
      <section className="detail-hero">
        <div className="detail-backdrop">
          {backdropUrl ? (
            <img
              src={backdropUrl}
              alt=""
              referrerPolicy="no-referrer"
            />
          ) : null}
        </div>
        <div className="detail-inner">
          <div className="detail-poster">
            {posterUrl ? (
              <img
                src={posterUrl}
                alt=""
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="poster-placeholder">
                {entry.title.slice(0, 1)}
              </div>
            )}
          </div>
          <div className="detail-copy">
            <div
              className="truncate font-mono text-meta text-ink-muted"
              title={entry.directoryPath}
            >
              {entry.directoryPath}
            </div>
            <h1>{entry.title}</h1>
            <div className="detail-meta">
              <span>{entry.year ?? "未知年份"}</span>
              <span>{entry.metadataStatus || "状态未知"}</span>
              <span>{subscriptionLabel}</span>
            </div>
            <p>{entry.overview || "暂无简介。"}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild>
                <Link to={subscriptionDetailHref(identity, { from: "library" })}>
                  <PlayCircle />
                  订阅设置
                </Link>
              </Button>
              <LibraryMaintenance
                mediaType={dataIdentity.mediaType}
                metadataSource={dataIdentity.metadataSource}
                externalId={dataIdentity.externalId}
                onChanged={() => void load(false)}
              />
              <LibraryDeleteButton
                mediaType={dataIdentity.mediaType}
                metadataSource={dataIdentity.metadataSource}
                externalId={dataIdentity.externalId}
                title={entry.title}
                hasActiveSubscription={entry.subscriptionStatus === "active"}
                onDeleted={() => navigate("/library")}
              />
            </div>
          </div>
        </div>
      </section>

      <div className="stat-grid">
        <Stat
          label={entry.mediaType === "movie" ? "入库状态" : "已入库"}
          value={
            entry.mediaType === "movie"
              ? coveredEpisodes > 0
                ? "已入库"
                : "未入库"
              : String(coveredEpisodes)
          }
        />
        <Stat
          label={entry.mediaType === "movie" ? "上映状态" : "已播出"}
          value={
            entry.mediaType === "movie"
              ? isAiredDate(entry.releaseDate)
                ? "已上映"
                : "未上映"
              : String(visibleAiredEpisodes)
          }
        />
        <Stat
          label={entry.mediaType === "movie" ? "订阅季" : "总集数"}
          value={entry.mediaType === "movie" ? "1" : String(visibleTotalEpisodes)}
        />
        <Stat label="缺集" value={String(missingEpisodes)} />
      </div>

      <div className="two-column">
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="m-0 text-section font-semibold">
              {entry.mediaType === "movie" ? "电影状态" : "入库详情"}
            </h2>
            <EpisodeLegend includeIgnored={false} />
          </div>
          {entry.mediaType === "movie" ? (
            <MovieState entry={entry} />
          ) : visibleEpisodeCount === 0 ? (
            <p className="m-0 text-body text-ink-muted">{episodeEmptyText}</p>
          ) : (
            <EpisodeGrid
              episodes={episodeStates}
              includeIgnored={false}
              seasonSummaries={seasons}
              emptyText={episodeEmptyText}
            />
          )}
        </Card>

        <aside className="grid gap-4">
          <Card className="p-5">
            <h2 className="m-0 mb-3 text-section font-semibold">账号分布</h2>
            {accountDistribution.length === 0 ? (
              <p className="m-0 text-body text-ink-muted">暂无入库文件。</p>
            ) : (
              <div className="divide-y divide-line">
                {accountDistribution.map((account) => (
                  <div
                    className="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0"
                    key={account.accountId}
                  >
                    <HardDrive size={17} className="shrink-0 text-accent" />
                    <div className="min-w-0">
                      <div className="truncate text-body font-medium">
                        {account.accountName}
                      </div>
                      <div className="mt-0.5 text-meta text-ink-muted">
                        {account.episodes} 个已覆盖条目
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card className="p-5">
            <h2 className="m-0 mb-3 text-section font-semibold">订阅</h2>
            <div className="divide-y divide-line">
              {seasons
                .filter((season) => season.subscriptionStatus)
                .map((season) => (
                  <div
                    className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                    key={season.seasonNumber}
                  >
                    <div className="min-w-0">
                      <div className="text-body font-medium">
                        {entry.mediaType === "movie"
                          ? "电影"
                          : `第 ${season.seasonNumber} 季`}
                      </div>
                      <div className="mt-0.5 text-meta text-ink-muted">
                        {season.targetAccountName
                          ? `目标：${season.targetAccountName}`
                          : "目标：全部账号择优"}
                      </div>
                    </div>
                    <Badge
                      variant={
                        season.subscriptionStatus === "active"
                          ? "success"
                          : "default"
                      }
                    >
                      {season.subscriptionStatus === "active"
                        ? "订阅中"
                        : season.subscriptionStatus === "completed"
                          ? "已完成"
                          : "已取消"}
                    </Badge>
                  </div>
                ))}
            </div>
          </Card>
        </aside>
      </div>
    </>
  );
}

function BackLink() {
  return (
    <div className="mb-4">
      <Button asChild variant="ghost" size="sm">
        <Link to="/library">
          <ArrowLeft />
          返回媒体库
        </Link>
      </Button>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

function MovieState({ entry }: { entry: CatalogEntry }) {
  const season = entry.seasons?.[0];
  const covered = (season?.coveredEpisodes ?? 0) > 0;
  const released = isAiredDate(entry.releaseDate);
  return (
    <div className="divide-y divide-line">
      <div className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
        <div className="min-w-0">
          <div className="text-body font-medium">
            {covered
              ? "已入库"
              : released
                ? "已上映，待巡检入库"
                : "未上映"}
          </div>
          <div className="mt-0.5 text-meta text-ink-muted">
            {entry.releaseDate
              ? `上映日期 ${entry.releaseDate}`
              : "上映日期未定"}
          </div>
        </div>
        <Badge
          variant={covered ? "success" : released ? "danger" : "warning"}
        >
          {covered ? "已覆盖" : released ? "缺资源" : "等待上映"}
        </Badge>
      </div>
    </div>
  );
}

function identityFromCanonical(
  status: MediaStatus,
  mediaType: MediaIdentity["mediaType"]
): MediaIdentity | null {
  const canonical = status.canonicalIdentity;
  if (!canonical) return null;
  return {
    metadataSource: canonical.metadataSource,
    mediaType,
    externalId: canonical.externalId
  };
}
