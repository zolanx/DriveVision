import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2,
  Clapperboard,
  Radar,
  UserRound
} from "lucide-react";
import {
  getSession,
  imageUrl,
  listSubscriptions,
  type CatalogEntry
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SubscriptionCardMenu } from "@/components/subscription-card-menu";
import type { CancelableSeason } from "@/components/subscription-cancel-dialog";
import {
  subscriberLabel,
  subscriptionDetailHref,
  type MediaIdentity
} from "@/lib/media-routes";

type SubscriptionFilter = "all" | "active" | "completed";

export default function SubscriptionsPage() {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [currentAccountName, setCurrentAccountName] = useState("当前用户");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<SubscriptionFilter>("active");

  async function load() {
    setError("");
    try {
      const [values, session] = await Promise.all([
        listSubscriptions(),
        getSession()
      ]);
      setEntries(values);
      setCurrentAccountName(session.username?.trim() || "当前用户");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  if (loading) return <Loading />;

  const counts: Record<SubscriptionFilter, number> = {
    all: entries.length,
    active: entries.filter(
      (entry) => entry.subscriptionStatus === "active"
    ).length,
    completed: entries.filter(
      (entry) => entry.subscriptionStatus === "completed"
    ).length
  };
  const visibleEntries =
    filter === "all"
      ? entries
      : entries.filter((entry) => entry.subscriptionStatus === filter);
  const movies = visibleEntries.filter((entry) => entry.mediaType === "movie");
  const shows = visibleEntries.filter((entry) => entry.mediaType === "tv");

  return (
    <>
      {entries.length === 0 && <ErrorBox message={error} />}
      {entries.length === 0 ? (
        <EmptyState
          icon={<Clapperboard size={25} />}
          title="还没有订阅"
          description="从推荐页或搜索页找到作品，选择季并设置目标账号或巡检顺序。"
          action={
            <Link
              to="/discover"
              className="inline-flex h-9 items-center rounded-control border border-primary bg-primary px-3.5 text-[13px] font-medium text-primary-ink"
            >
              去推荐
            </Link>
          }
        />
      ) : (
        <div className="grid gap-5">
          <Tabs
            className="page-tabs"
            value={filter}
            onValueChange={(value) =>
              setFilter(value as SubscriptionFilter)
            }
          >
            <TabsList aria-label="订阅状态">
              {(
                [
                  ["all", "全部"],
                  ["active", "订阅中"],
                  ["completed", "已完成"]
                ] as const
              ).map(([value, label]) => (
                <TabsTrigger key={value} value={value}>
                  {label}
                  <span className="text-[10px] tabular-nums text-ink-muted">
                    {counts[value]}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <ErrorBox message={error} />
          {visibleEntries.length === 0 ? (
            <EmptyState
              icon={<Clapperboard size={25} />}
              title={
                filter === "active" ? "没有订阅中的作品" : "没有已完成的作品"
              }
              description={
                filter === "active"
                  ? "当前没有仍在巡检的订阅。"
                  : "当前没有已完成的订阅。"
              }
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setFilter("all")}
                >
                  查看全部订阅
                </Button>
              }
            />
          ) : (
            <div className="grid gap-7">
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
                        currentAccountName={currentAccountName}
                        onChanged={() => void load()}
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
                        currentAccountName={currentAccountName}
                        onChanged={() => void load()}
                        key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function TvSubscriptionCard({
  entry,
  currentAccountName,
  onChanged
}: {
  entry: CatalogEntry;
  currentAccountName: string;
  onChanged: () => void;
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
  const covered = entry.seasons.reduce(
    (sum, season) => sum + season.coveredAiredEpisodes,
    0
  );
  const subscribedSeasons = entry.seasons.filter(
    (season) => season.subscriptionStatus
  );
  const hasIgnored = entry.seasons.some(
    (season) =>
      season.subscriptionStatus === "completed" &&
      season.completionMode === "manual"
  );
  const cancelableSeasons = cancelableFor(entry);
  const progress = aired > 0 ? Math.min(100, (covered / aired) * 100) : 0;
  const posterUrl = imageUrl(entry.metadataSource, entry.posterPath, "small");
  const identity = identityOf(entry);

  return (
    <div className="subscription-card-shell">
      <Link
        to={subscriptionDetailHref(identity, { from: "subscriptions" })}
        className="subscription-tv-card h-full rounded-panel border border-line bg-surface text-inherit"
      >
        <div className="subscription-tv-main">
          <div className="subscription-tv-poster">
            {posterUrl ? (
              <img
                src={posterUrl}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="poster-placeholder">
                {entry.title.slice(0, 1)}
              </div>
            )}
          </div>
          <div className="subscription-tv-content">
            <div className="subscription-tv-year-row">
              <span className="subscription-tv-year">
                {entry.year ?? "未知年份"}
              </span>
              {active ? (
                <Radar size={19} className="text-accent" />
              ) : (
                <CheckCircle2 size={19} className="text-accent" />
              )}
            </div>
            <h3 className="subscription-tv-title">{entry.title}</h3>
            <div className="subscription-tv-seasons">
              {subscribedSeasons.length > 0 ? (
                subscribedSeasons.map((season) => (
                  <span
                    className="rounded-chip border border-line bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-ink-secondary"
                    key={season.seasonNumber}
                  >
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
        <div
          className="subscription-tv-progress"
          aria-label={`订阅进度 ${Math.round(progress)}%`}
        >
          <span style={{ width: `${progress}%` }} />
        </div>
      </Link>
      <div className="absolute right-2 top-2 z-10">
        <SubscriptionCardMenu
          metadataSource={entry.metadataSource}
          externalId={entry.externalId}
          mediaType={entry.mediaType}
          title={entry.title}
          active={active}
          hasIgnored={hasIgnored}
          seasons={cancelableSeasons}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}

function SubscriptionCard({
  entry,
  currentAccountName,
  onChanged
}: {
  entry: CatalogEntry;
  currentAccountName: string;
  onChanged: () => void;
}) {
  const active = entry.subscriptionStatus === "active";
  const hasIgnored = entry.seasons.some(
    (season) =>
      season.subscriptionStatus === "completed" &&
      season.completionMode === "manual"
  );
  const total = entry.seasons.reduce(
    (sum, season) => sum + season.totalEpisodes - season.ignoredEpisodes,
    0
  );
  const aired = entry.seasons.reduce(
    (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
    0
  );
  const covered = entry.seasons.reduce(
    (sum, season) => sum + season.coveredAiredEpisodes,
    0
  );
  const cancelableSeasons = cancelableFor(entry);
  const posterUrl = imageUrl(entry.metadataSource, entry.posterPath, "small");
  const identity = identityOf(entry);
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
        to={subscriptionDetailHref(identity, { from: "subscriptions" })}
        className="subscription-movie-card h-full rounded-panel border border-line bg-surface text-inherit"
      >
        <div className="subscription-movie-poster">
          {posterUrl ? (
            <img
              src={posterUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">
              {entry.title.slice(0, 1)}
            </div>
          )}
        </div>
        <div className="subscription-movie-content">
          <div className="subscription-movie-head">
            <div className="min-w-0">
              <div className="text-meta text-ink-muted">
                {seasonText} · {entry.year ?? "未知年份"}
              </div>
              <h3 className="subscription-movie-title">{entry.title}</h3>
            </div>
            {active ? (
              <Radar size={19} className="shrink-0 text-accent" />
            ) : (
              <CheckCircle2 size={19} className="shrink-0 text-accent" />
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
            <div className="subscription-tv-progress">
              <span
                style={{
                  width: `${Math.min(100, (covered / aired) * 100)}%`
                }}
              />
            </div>
          ) : null}
          <div className="subscription-movie-badges">
            {entry.seasons
              .filter((season) => season.subscriptionStatus)
              .map((season) => (
                <span
                  className="rounded-chip border border-line bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-ink-secondary"
                  key={season.seasonNumber}
                >
                  {entry.mediaType === "movie"
                    ? "电影"
                    : `S${season.seasonNumber}`}
                  {season.targetAccountId ? " · 指定账号" : ""}
                </span>
              ))}
          </div>
          <SubscriptionSubscribers
            labels={subscriberLabels(entry, currentAccountName)}
          />
        </div>
      </Link>
      <div className="absolute right-2 top-2 z-10">
        <SubscriptionCardMenu
          metadataSource={entry.metadataSource}
          externalId={entry.externalId}
          mediaType={entry.mediaType}
          title={entry.title}
          active={active}
          hasIgnored={hasIgnored}
          seasons={cancelableSeasons}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}

function SubscriptionSubscribers({ labels }: { labels: string[] }) {
  if (labels.length === 0) return null;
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

function subscriberLabels(entry: CatalogEntry, currentAccountName: string) {
  const labels = new Set<string>();
  for (const season of entry.seasons) {
    if (!season.subscriptionStatus) continue;
    labels.add(
      subscriberLabel(
        season.subscriberSource ?? "system",
        season.subscriberName,
        currentAccountName
      )
    );
  }
  return [...labels];
}

function cancelableFor(entry: CatalogEntry): CancelableSeason[] {
  return entry.seasons.flatMap((season) =>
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
}

function identityOf(entry: CatalogEntry): MediaIdentity {
  return {
    metadataSource: entry.metadataSource,
    mediaType: entry.mediaType,
    externalId: entry.externalId
  };
}
