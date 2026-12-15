import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, HardDrive, PlayCircle } from "lucide-react";
import {
  isAired,
  type CanonicalSeasonMapping,
  type MediaType
} from "@drivevision/core";
import {
  getCatalogEntry,
  getEpisodeStates,
  type CatalogEntry,
  type EpisodeState
} from "@/lib/catalog.server";
import { getSettings } from "@/lib/settings.server";
import {
  getOpenConflictsForWork,
  resolveMediaIdentity,
  type MediaIdentityResolution
} from "@/lib/media-links.server";
import {
  subscriptionDetailHref,
  type MediaRouteIdentity
} from "@/lib/media-routes";
import { EmptyState } from "@/components/empty-state";
import { LibraryDelete } from "@/components/library-delete";
import { LibraryMaintenance } from "@/components/library-maintenance";
import { metadataImageUrlForSource } from "@/lib/metadata.server";

export async function LibraryDetail({
  identity
}: {
  identity: MediaRouteIdentity;
}) {
  const mediaType = identity.mediaType;
  const settings = await getSettings();
  const requestIdentity = {
    metadataSource: identity.metadataSource,
    externalId: identity.externalId,
    mediaType
  };
  const resolution = await resolveMediaIdentity(settings, requestIdentity, {
    lookup: true,
    persist: true
  });
  const conflicts = await getOpenConflictsForWork({
    canonicalIdentity: resolution.canonicalIdentity,
    sourceIdentity: requestIdentity
  });
  let dataIdentity = requestIdentity;
  let entry: CatalogEntry | null = null;
  let episodeStates: EpisodeState[] = [];
  if (
    resolution.linkStatus === "linked" &&
    resolution.canonicalIdentity &&
    conflicts.length === 0 &&
    (mediaType === "movie" || resolution.seasonMappings.length > 0)
  ) {
    const canonicalIdentity = {
      metadataSource: resolution.canonicalIdentity.metadataSource,
      externalId: resolution.canonicalIdentity.externalId,
      mediaType
    };
    const canonicalEntry = await getCatalogEntry(canonicalIdentity);
    if (canonicalEntry) {
      const canonicalEpisodes =
        mediaType === "tv"
          ? await getEpisodeStates(canonicalIdentity)
          : [];
      entry = mapCanonicalEntryForSource(canonicalEntry, resolution);
      episodeStates = mapCanonicalEpisodesForSource(
        canonicalEpisodes,
        resolution.seasonMappings
      );
      dataIdentity = canonicalIdentity;
    }
  }
  if (!entry) {
    entry = await getCatalogEntry(requestIdentity);
    episodeStates =
      mediaType === "tv"
        ? await getEpisodeStates(requestIdentity)
        : [];
    dataIdentity = requestIdentity;
  }
  if (!entry && resolution.canonicalIdentity) {
    const canonicalIdentity = {
      metadataSource: resolution.canonicalIdentity.metadataSource,
      externalId: resolution.canonicalIdentity.externalId,
      mediaType
    };
    const canonicalEntry = await getCatalogEntry(canonicalIdentity);
    if (canonicalEntry) {
      entry = canonicalEntry;
      episodeStates =
        mediaType === "tv"
          ? await getEpisodeStates(canonicalIdentity)
          : [];
      dataIdentity = canonicalIdentity;
    }
  }
  if (!entry) {
    return (
      <>
        <Link href="/library" className="button-ghost">
          <ArrowLeft size={15} />
          返回媒体库
        </Link>
        <EmptyState
          title="媒体库中没有该作品"
          description="订阅后需要完成一次文件入库，媒体库条目才会创建。"
          action={
            <Link
              href={subscriptionDetailHref(identity, {
                from: "library"
              })}
              className="button"
            >
              创建订阅
            </Link>
          }
        />
      </>
    );
  }

  const totalEpisodes = entry.seasons.reduce((sum, season) => sum + season.totalEpisodes, 0);
  const airedEpisodes = entry.seasons.reduce((sum, season) => sum + season.airedEpisodes, 0);
  const coveredEpisodes = entry.seasons.reduce(
    (sum, season) => sum + season.coveredEpisodes,
    0
  );
  const ignoredEpisodes = entry.seasons.reduce(
    (sum, season) => sum + season.ignoredEpisodes,
    0
  );
  const ignoredAiredEpisodes = entry.seasons.reduce(
    (sum, season) => sum + season.ignoredAiredEpisodes,
    0
  );
  const visibleTotalEpisodes = Math.max(0, totalEpisodes - ignoredEpisodes);
  const visibleAiredEpisodes = Math.max(0, airedEpisodes - ignoredAiredEpisodes);
  const coveredAiredEpisodes = entry.seasons.reduce(
    (sum, season) => sum + season.coveredAiredEpisodes,
    0
  );
  const missingEpisodes = Math.max(
    0,
    visibleAiredEpisodes - coveredAiredEpisodes
  );

  const visibleEpisodeStates = episodeStates.filter(
    (episode) => episode.state !== "ignored"
  );
  const seasons = [
    ...new Set(visibleEpisodeStates.map((episode) => episode.season_number))
  ].sort((left, right) => left - right);
  const backdropUrl = metadataImageUrlForSource(
    settings,
    entry.metadataSource,
    entry.backdropPath,
    "original"
  );
  const posterUrl = metadataImageUrlForSource(
    settings,
    entry.metadataSource,
    entry.posterPath,
    "medium"
  );

  return (
    <>
      <div className="row page-back">
        <Link href="/library" className="button-ghost">
          <ArrowLeft size={15} />
          返回媒体库
        </Link>
      </div>
      <section className="detail-hero">
        <div className="detail-backdrop">
          {backdropUrl ? (
            <Image
              src={backdropUrl}
              alt=""
              fill
              priority
              sizes="1000px"
              unoptimized
              referrerPolicy="no-referrer"
            />
          ) : null}
        </div>
        <div className="detail-inner">
          <div className="detail-poster">
            {posterUrl ? (
              <Image
                src={posterUrl}
                alt=""
                fill
                priority
                sizes="210px"
                unoptimized
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="poster-placeholder">{entry.title.slice(0, 1)}</div>
            )}
          </div>
          <div className="detail-copy">
            <div className="meta-label mono path-label" title={entry.directoryPath}>
              {entry.directoryPath}
            </div>
            <h1>{entry.title}</h1>
            <div className="detail-meta">
              <span>{entry.year ?? "未知年份"}</span>
              <span>{entry.metadataStatus || "状态未知"}</span>
              <span>{entry.subscriptionStatus === "active" ? "订阅中" : entry.subscriptionStatus === "completed" ? "已完成" : "已取消"}</span>
            </div>
            <p>{entry.overview || "暂无简介。"}</p>
            <div className="row wrap">
              <Link
                href={subscriptionDetailHref(
                  identity,
                  { from: "library" }
                )}
                className="button-secondary"
              >
                <PlayCircle size={15} />
                订阅设置
              </Link>
              <LibraryMaintenance
                mediaType={entry.mediaType}
                metadataSource={dataIdentity.metadataSource}
                externalId={dataIdentity.externalId}
              />
              <LibraryDelete
                mediaType={entry.mediaType}
                metadataSource={dataIdentity.metadataSource}
                externalId={dataIdentity.externalId}
                title={entry.title}
                hasActiveSubscription={entry.subscriptionStatus === "active"}
              />
            </div>
          </div>
        </div>
      </section>

      <div className="stat-grid">
        <div className="stat">
          <div className="stat-label">{entry.mediaType === "movie" ? "入库状态" : "已入库"}</div>
          <div className="stat-value">
            {entry.mediaType === "movie" ? (coveredEpisodes > 0 ? "已入库" : "未入库") : coveredEpisodes}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">{entry.mediaType === "movie" ? "上映状态" : "已播出"}</div>
          <div className="stat-value">
            {entry.mediaType === "movie"
              ? isAired(entry.releaseDate)
                ? "已上映"
                : "未上映"
              : visibleAiredEpisodes}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">{entry.mediaType === "movie" ? "订阅季" : "总集数"}</div>
          <div className="stat-value">
            {entry.mediaType === "movie" ? 1 : visibleTotalEpisodes}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">缺集</div>
          <div className="stat-value">{missingEpisodes}</div>
        </div>
      </div>

      <div className="two-column">
        <div className="card panel">
          <div className="row between panel-head">
            <h2>{entry.mediaType === "movie" ? "电影状态" : "入库详情"}</h2>
            <div className="legend">
              <span><i className="legend-dot is-covered" />已入库</span>
              <span><i className="legend-dot is-missing" />已播未入库</span>
              <span><i className="legend-dot is-ahead" />超前</span>
              <span><i className="legend-dot is-pending" />未播出</span>
            </div>
          </div>
          {entry.mediaType === "movie" ? (
            <MovieState entry={entry} />
          ) : seasons.length === 0 ? (
            <p className="muted">
              {episodeStates.length > 0
                ? "当前没有入库剧集。"
                : "暂无剧集数据，首次巡检时会自动获取剧集信息。"}
            </p>
          ) : (
            seasons.map((seasonNumber) => {
              const seasonEpisodes = visibleEpisodeStates.filter(
                (episode) => episode.season_number === seasonNumber
              );
              const summary = entry.seasons.find(
                (season) => season.seasonNumber === seasonNumber
              );
              const seasonTotal = summary
                ? summary.totalEpisodes - summary.ignoredEpisodes
                : seasonEpisodes.length;
              const seasonAired = summary
                ? summary.airedEpisodes - summary.ignoredAiredEpisodes
                : seasonEpisodes.length;
              return (
                <div className="season-block" key={seasonNumber}>
                  <div className="season-heading">
                    <h3>第 {seasonNumber} 季</h3>
                    <span className="tertiary season-summary">
                      {summary
                        ? `${summary.coveredAiredEpisodes}/${seasonAired} 已入库 · ${seasonTotal} 集`
                        : `${seasonEpisodes.length} 集`}
                    </span>
                  </div>
                  <div className="episode-grid">
                    {seasonEpisodes.map((episode) => (
                      <div
                        key={`${episode.season_number}-${episode.episode_number}`}
                        className={`episode-cell ${
                          episode.state === "covered"
                            ? "covered"
                            : episode.state === "ahead"
                              ? "ahead"
                              : episode.state === "missing"
                                ? "missing"
                                : ""
                        }`}
                        title={`${episode.title} · ${
                          episode.state === "covered"
                            ? `已入库${episode.accountName ? ` · ${episode.accountName}` : ""}`
                            : episode.state === "ahead"
                              ? "超前"
                              : episode.state === "missing"
                                ? "已播未入库"
                                : "未播出"
                        }`}
                      >
                        {episode.episode_number}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <aside className="stack">
          <div className="card panel">
            <h2>账号分布</h2>
            {entry.accountDistribution.length === 0 ? (
              <p className="muted">暂无入库文件。</p>
            ) : (
              <div className="list">
                {entry.accountDistribution.map((account) => (
                  <div className="list-row" key={account.accountId}>
                    <HardDrive size={17} className="accent" />
                    <div className="list-row-main">
                      <div className="list-row-title">{account.accountName}</div>
                      <div className="list-row-sub">{account.episodes} 个已覆盖条目</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="card panel">
            <h2>订阅</h2>
            <div className="list">
              {entry.seasons
                .filter((season) => season.subscriptionStatus)
                .map((season) => (
                  <div className="list-row" key={season.seasonNumber}>
                    <div className="list-row-main">
                      <div className="list-row-title">
                        {entry.mediaType === "movie" ? "电影" : `第 ${season.seasonNumber} 季`}
                      </div>
                      <div className="list-row-sub">
                        {season.targetAccountName
                          ? `目标：${season.targetAccountName}`
                          : "目标：全部账号择优"}
                      </div>
                    </div>
                    <span
                      className={`badge ${
                        season.subscriptionStatus === "active" ? "badge-success" : "badge-muted"
                      }`}
                    >
                      {season.subscriptionStatus === "active"
                        ? "订阅中"
                        : season.subscriptionStatus === "completed"
                          ? "已完成"
                          : "已取消"}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

function mapCanonicalEntryForSource(
  entry: CatalogEntry,
  resolution: MediaIdentityResolution
): CatalogEntry {
  if (
    entry.mediaType === "movie" ||
    resolution.linkStatus !== "linked" ||
    !resolution.canonicalIdentity ||
    resolution.seasonMappings.length === 0
  ) {
    return entry;
  }
  const seasons = resolution.seasonMappings.map((mapping) => {
    const matched = entry.seasons.filter((season) =>
      mapping.canonicalSeasonNumbers.includes(season.seasonNumber)
    );
    const current =
      matched.find((season) => season.subscriptionStatus === "active") ??
      matched.find((season) => season.subscriptionStatus === "completed") ??
      matched[0] ??
      null;
    const subscriptionStatus = matched.some(
      (season) => season.subscriptionStatus === "active"
    )
      ? ("active" as const)
      : matched.some((season) => season.subscriptionStatus === "completed")
        ? ("completed" as const)
        : current?.subscriptionStatus ?? null;
    return {
      seasonNumber: mapping.sourceSeasonNumber,
      subscriptionStatus,
      completionMode: current?.completionMode ?? null,
      targetAccountId: current?.targetAccountId ?? null,
      targetAccountName: current?.targetAccountName ?? null,
      subscriberSource: current?.subscriberSource ?? null,
      subscriberName: current?.subscriberName ?? null,
      totalEpisodes: sumBy(matched, (season) => season.totalEpisodes),
      airedEpisodes: sumBy(matched, (season) => season.airedEpisodes),
      coveredEpisodes: sumBy(matched, (season) => season.coveredEpisodes),
      coveredAiredEpisodes: sumBy(
        matched,
        (season) => season.coveredAiredEpisodes
      ),
      ignoredEpisodes: sumBy(matched, (season) => season.ignoredEpisodes),
      ignoredAiredEpisodes: sumBy(
        matched,
        (season) => season.ignoredAiredEpisodes
      )
    };
  });
  return {
    ...entry,
    seasons,
    subscriptionStatus: seasons.some(
      (season) => season.subscriptionStatus === "active"
    )
      ? "active"
      : seasons.some(
            (season) => season.subscriptionStatus === "completed"
          )
        ? "completed"
        : null
  };
}

function mapCanonicalEpisodesForSource(
  episodes: EpisodeState[],
  mappings: CanonicalSeasonMapping[]
): EpisodeState[] {
  const mapped = new Map<string, EpisodeState>();
  for (const episode of episodes) {
    for (const mapping of mappings) {
      if (!mapping.canonicalSeasonNumbers.includes(episode.season_number)) {
        continue;
      }
      const key = `${mapping.sourceSeasonNumber}:${episode.episode_number}`;
      const candidate: EpisodeState = {
        ...episode,
        season_number: mapping.sourceSeasonNumber
      };
      const existing = mapped.get(key);
      if (
        !existing ||
        episodeStateRank(candidate.state) > episodeStateRank(existing.state)
      ) {
        mapped.set(key, candidate);
      }
    }
  }
  return [...mapped.values()].sort(
    (left, right) =>
      left.season_number - right.season_number ||
      left.episode_number - right.episode_number
  );
}

function episodeStateRank(state: EpisodeState["state"]): number {
  const ranks: Record<EpisodeState["state"], number> = {
    covered: 4,
    ahead: 3,
    missing: 2,
    unaired: 1,
    ignored: 0
  };
  return ranks[state];
}

function sumBy<T>(items: T[], pick: (item: T) => number): number {
  return items.reduce((sum, item) => sum + pick(item), 0);
}

function MovieState({ entry }: { entry: NonNullable<Awaited<ReturnType<typeof getCatalogEntry>>> }) {
  const season = entry.seasons[0];
  const covered = (season?.coveredEpisodes ?? 0) > 0;
  const released = isAired(entry.releaseDate);
  return (
    <div className="list">
      <div className="list-row">
        <div className="list-row-main">
          <div className="list-row-title">{covered ? "已入库" : released ? "已上映，待巡检入库" : "未上映"}</div>
          <div className="list-row-sub">
            {entry.releaseDate ? `上映日期 ${entry.releaseDate}` : "上映日期未定"}
          </div>
        </div>
        <span className={`badge ${covered ? "badge-success" : released ? "badge-danger" : "badge-warning"}`}>
          {covered ? "已覆盖" : released ? "缺资源" : "等待上映"}
        </span>
      </div>
    </div>
  );
}
