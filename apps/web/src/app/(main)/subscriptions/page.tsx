import Image from "next/image";
import Link from "next/link";
import { CheckCircle2, Clapperboard, Radar, UserRound } from "lucide-react";
import {
  SYSTEM_SUBSCRIPTION_SOURCE,
  subscriptionSubscriberLabel
} from "@drivevision/core";
import { getCatalogEntries, type CatalogEntry } from "@/lib/catalog.server";
import { getSettings, type AppSettings } from "@/lib/settings.server";
import { metadataImageUrlForSource } from "@/lib/metadata.server";
import { subscriptionDetailHref } from "@/lib/media-routes";
import { requireSession } from "@/lib/auth.server";
import { EmptyState } from "@/components/empty-state";
import { SubscriptionCardMenu } from "@/components/subscription-card-menu";

export const metadata = { title: "订阅" };

export default async function SubscriptionsPage() {
  const [session, entries, settings] = await Promise.all([
    requireSession(),
    getCatalogEntries({ onlySubscribed: true }),
    getSettings()
  ]);
  const currentAccountName = session.sub.trim() || "当前用户";
  const movies = entries.filter((entry) => entry.mediaType === "movie");
  const shows = entries.filter((entry) => entry.mediaType === "tv");

  return (
    <>
      {entries.length === 0 ? (
        <EmptyState
          icon={<Clapperboard size={25} />}
          title="还没有订阅"
          description="从推荐页或搜索页找到作品，选择季并设置目标账号或巡检顺序。"
          action={
            <Link href="/discover" className="button">
              去推荐
            </Link>
          }
        />
      ) : (
        <div className="stack section-stack">
          {shows.length > 0 ? (
            <section>
              <h2 className="subscription-section-title">
                电视剧
                <span className="section-count">{shows.length}</span>
              </h2>
              <div className="subscription-grid">
                {shows.map((entry) => (
                  <TvSubscriptionCard
                    entry={entry}
                    settings={settings}
                    currentAccountName={currentAccountName}
                    key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`}
                  />
                ))}
              </div>
            </section>
          ) : null}
          {movies.length > 0 ? (
            <section>
              <h2 className="subscription-section-title">
                电影
                <span className="section-count">{movies.length}</span>
              </h2>
              <div className="subscription-grid">
                {movies.map((entry) => (
                  <SubscriptionCard
                    entry={entry}
                    settings={settings}
                    currentAccountName={currentAccountName}
                    key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}

function TvSubscriptionCard({
  entry,
  settings,
  currentAccountName
}: {
  entry: CatalogEntry;
  settings: AppSettings;
  currentAccountName: string;
}) {
  const active = entry.subscriptionStatus === "active";
  const total = entry.seasons.reduce(
    (sum, season) => sum + season.totalEpisodes - season.ignoredEpisodes,
    0
  );
  const aired = entry.seasons.reduce(
    (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
    0
  );
  const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
  const subscribedSeasons = entry.seasons.filter((season) => season.subscriptionStatus);
  const cancelableSeasons = entry.seasons.flatMap((season) =>
    season.subscriptionStatus === "active" ||
    season.subscriptionStatus === "completed"
      ? [
          {
            seasonNumber: season.seasonNumber,
            status: season.subscriptionStatus
          }
        ]
      : []
  );
  const progress = aired > 0 ? Math.min(100, (covered / aired) * 100) : 0;
  const posterUrl = metadataImageUrlForSource(
    settings,
    entry.metadataSource,
    entry.posterPath,
    "small"
  );

  return (
    <div className="subscription-card-shell">
      <Link
        href={titleHref(entry)}
        className="card subscription-tv-card"
      >
        <div className="subscription-tv-main">
          <div className="subscription-tv-poster">
            {posterUrl ? (
              <Image
                src={posterUrl}
                alt=""
                fill
                sizes="90px"
                unoptimized
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="poster-placeholder">{entry.title.slice(0, 1)}</div>
            )}
          </div>
          <div className="subscription-tv-content">
            <div className="subscription-tv-year-row">
              <span className="subscription-tv-year">{entry.year ?? "未知年份"}</span>
              {active ? (
                <Radar size={19} className="accent" />
              ) : (
                <CheckCircle2 size={19} className="accent" />
              )}
            </div>
            <h3 className="subscription-tv-title">{entry.title}</h3>
            <div className="subscription-tv-seasons">
              {subscribedSeasons.length > 0 ? (
                subscribedSeasons.map((season) => (
                  <span className="badge badge-muted" key={season.seasonNumber}>
                    S{season.seasonNumber}
                  </span>
                ))
              ) : (
                <span className="subscription-tv-status">未订阅季</span>
              )}
            </div>
            <div className="subscription-tv-status">
              {covered} 已入库 · {aired} 已播出 · {total} 总集数
            </div>
            <SubscriptionSubscribers
              labels={subscriberLabels(entry, currentAccountName)}
            />
          </div>
        </div>
        <div className="subscription-tv-progress" aria-label={`订阅进度 ${Math.round(progress)}%`}>
          <span style={{ width: `${progress}%` }} />
        </div>
      </Link>
      <SubscriptionCardMenu
        metadataSource={entry.metadataSource}
        externalId={entry.externalId}
        mediaType={entry.mediaType}
        title={entry.title}
        active={active}
        seasons={cancelableSeasons}
      />
    </div>
  );
}

function SubscriptionCard({
  entry,
  settings,
  currentAccountName
}: {
  entry: CatalogEntry;
  settings: AppSettings;
  currentAccountName: string;
}) {
  const active = entry.subscriptionStatus === "active";
  const total = entry.seasons.reduce(
    (sum, season) => sum + season.totalEpisodes - season.ignoredEpisodes,
    0
  );
  const aired = entry.seasons.reduce(
    (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
    0
  );
  const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
  const cancelableSeasons = entry.seasons.flatMap((season) =>
    season.subscriptionStatus === "active" ||
    season.subscriptionStatus === "completed"
      ? [
          {
            seasonNumber: season.seasonNumber,
            status: season.subscriptionStatus
          }
        ]
      : []
  );
  const posterUrl = metadataImageUrlForSource(
    settings,
    entry.metadataSource,
    entry.posterPath,
    "small"
  );
  const seasonText =
    entry.mediaType === "movie"
      ? "电影"
      : entry.seasons
          .filter((season) => season.subscriptionStatus)
          .map((season) => `第 ${season.seasonNumber} 季`)
          .join(" · ") || "电视剧";

  return (
    <div className="subscription-card-shell">
      <Link
        href={titleHref(entry)}
        className="card subscription-movie-card"
      >
        <div className="subscription-movie-poster">
          {posterUrl ? (
            <Image
              src={posterUrl}
              alt=""
              fill
              sizes="90px"
              unoptimized
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{entry.title.slice(0, 1)}</div>
          )}
        </div>
        <div className="subscription-movie-content">
          <div className="row between subscription-movie-head">
            <div>
              <div className="result-sub">
                {seasonText} · {entry.year ?? "未知年份"}
              </div>
              <h3 className="subscription-movie-title">{entry.title}</h3>
            </div>
            {active ? (
              <Radar size={19} className="accent" />
            ) : (
              <CheckCircle2 size={19} className="accent" />
            )}
          </div>
          <div className="subscription-movie-status">
            {entry.mediaType === "movie"
              ? covered > 0
                ? "已入库"
                : aired > 0
                  ? "已上映 · 待入库"
                  : "未上映"
              : `${covered} 已入库 · ${aired} 已播出 · ${total} 总集数`}
          </div>
          {entry.mediaType === "tv" && aired > 0 ? (
            <div className="progress">
              <span style={{ width: `${Math.min(100, (covered / aired) * 100)}%` }} />
            </div>
          ) : null}
          <div className="subscription-movie-badges">
            {entry.seasons
              .filter((season) => season.subscriptionStatus)
              .map((season) => (
                <span className="badge badge-muted" key={season.seasonNumber}>
                  {entry.mediaType === "movie" ? "电影" : `S${season.seasonNumber}`}
                  {season.targetAccountId ? " · 指定账号" : ""}
                </span>
              ))}
          </div>
          <SubscriptionSubscribers
            labels={subscriberLabels(entry, currentAccountName)}
          />
        </div>
      </Link>
      <SubscriptionCardMenu
        metadataSource={entry.metadataSource}
        externalId={entry.externalId}
        mediaType={entry.mediaType}
        title={entry.title}
        active={active}
        seasons={cancelableSeasons}
      />
    </div>
  );
}

function SubscriptionSubscribers({ labels }: { labels: string[] }) {
  if (labels.length === 0) {
    return null;
  }
  return (
    <div className="subscription-subscribers">
      {labels.map((label) => (
        <span className="subscription-subscriber" key={label}>
          <span className="subscription-subscriber-avatar" aria-hidden="true">
            <UserRound size={12} />
          </span>
          <strong title={label}>{label}</strong>
        </span>
      ))}
    </div>
  );
}

function subscriberLabels(entry: CatalogEntry, currentAccountName: string): string[] {
  const labels = new Set<string>();
  for (const season of entry.seasons) {
    if (!season.subscriptionStatus) {
      continue;
    }
    labels.add(
      subscriptionSubscriberLabel(
        season.subscriberSource ?? SYSTEM_SUBSCRIPTION_SOURCE,
        season.subscriberName,
        currentAccountName
      )
    );
  }
  return [...labels];
}

function titleHref(entry: CatalogEntry): string {
  return subscriptionDetailHref(
    {
      metadataSource: entry.metadataSource,
      mediaType: entry.mediaType,
      externalId: entry.externalId
    },
    { from: "subscriptions" }
  );
}
