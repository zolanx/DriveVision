import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Settings2,
  Star,
  StarHalf,
  UserRound
} from "lucide-react";
import {
  getSettings,
  imageUrl,
  mediaStatus,
  metadataDetail,
  type MediaStatus,
  type MetadataDetail
} from "../api";
import { Loading } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { MediaLinkControls } from "@/components/media-link-controls";
import { SubscriptionHeart } from "@/components/subscription-heart";
import {
  mediaTypeLabel,
  parseMediaIdentity,
  subscriptionDetailHref,
  type MediaIdentity
} from "@/lib/media-routes";

const regionNames = new Intl.DisplayNames(["zh-CN"], { type: "region" });
const numberFormat = new Intl.NumberFormat("zh-CN");

export default function MediaPage() {
  const [params] = useSearchParams();
  const parsed = parseMediaIdentity(params);
  if (parsed.status !== "valid") {
    return (
      <EmptyState
        title="页面不存在"
        description={parsed.status === "invalid" ? "页面地址无效。" : "缺少作品信息。"}
      />
    );
  }
  return (
    <MediaDetailView
      key={`${parsed.identity.metadataSource}-${parsed.identity.mediaType}-${parsed.identity.externalId}`}
      identity={parsed.identity}
      from={params.get("from") ?? ""}
      q={params.get("q") ?? ""}
      explore={params.get("explore") ?? ""}
    />
  );
}

function MediaDetailView({
  identity,
  from,
  q,
  explore
}: {
  identity: MediaIdentity;
  from: string;
  q: string;
  explore: string;
}) {
  const [detail, setDetail] = useState<MetadataDetail | null>(null);
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [providerName, setProviderName] = useState(identity.metadataSource);
  const [canSubscribe, setCanSubscribe] = useState(identity.mediaType === "movie");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const searchHref = q ? `/search?q=${encodeURIComponent(q)}` : "/search";
  const backLink =
    from === "discover"
      ? { href: "/discover", label: "返回推荐" }
      : from === "explore"
        ? { href: explore ? `/explore?${explore}` : "/explore", label: "返回探索" }
      : { href: searchHref, label: "返回搜索" };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([
      metadataDetail(
        identity.metadataSource,
        identity.mediaType,
        identity.externalId
      ),
      mediaStatus(
        identity.metadataSource,
        identity.mediaType,
        identity.externalId
      ),
      getSettings()
    ])
      .then(([detailValue, statusValue, settings]) => {
        if (cancelled) return;
        const provider = settings.metadataProviders.find(
          (item) => item.id === identity.metadataSource
        );
        setDetail(detailValue);
        setStatus(statusValue);
        setProviderName(provider?.name ?? identity.metadataSource);
        setCanSubscribe(
          identity.mediaType === "movie" ||
            Boolean(provider?.capabilities?.season)
        );
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [identity.metadataSource, identity.mediaType, identity.externalId]);

  const subscribedSeasonSet = useMemo(
    () => new Set(status?.subscribedSeasons ?? []),
    [status]
  );

  async function refreshStatus() {
    try {
      setStatus(
        await mediaStatus(
          identity.metadataSource,
          identity.mediaType,
          identity.externalId
        )
      );
    } catch {
      // Keep the current state when a background refresh fails.
    }
  }

  if (loading) return <Loading />;
  if (!detail) {
    return (
      <>
        <BackLink href={backLink.href} label={backLink.label} />
        <EmptyState
          title="无法加载作品"
          description={error || "请稍后重试。"}
        />
      </>
    );
  }

  const credits = detail.credits;
  const directors = credits?.directors ?? [];
  const writers = credits?.writers ?? [];
  const cast = credits?.cast ?? [];
  const hasSubscription = status?.subscribed ?? false;
  const fullyIngested = status?.fullyIngested ?? false;
  const subscribeHref = subscriptionDetailHref(identity, { from: "media" });
  const backdropUrl = imageUrl(
    identity.metadataSource,
    detail.backdropPath,
    "original"
  );
  const posterUrl = imageUrl(
    identity.metadataSource,
    detail.posterPath,
    "medium"
  );

  return (
    <>
      <BackLink href={backLink.href} label={backLink.label} />
      <section className="media-detail-hero">
        <div className="media-detail-backdrop">
          {backdropUrl ? (
            <img
              src={backdropUrl}
              alt=""
              referrerPolicy="no-referrer"
            />
          ) : null}
        </div>
        <div className="media-detail-inner">
          <div className="media-detail-poster">
            {posterUrl ? (
              <img
                src={posterUrl}
                alt=""
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="poster-placeholder">
                {detail.title.slice(0, 1)}
              </div>
            )}
          </div>
          <div className="media-detail-copy">
            <div className="media-detail-kicker">
              {providerName} ·{" "}
              {mediaTypeLabel(detail.mediaType, detail.genreIds)}
            </div>
            <h1>
              {detail.title}
              {detail.year ? <span>（{detail.year}）</span> : null}
            </h1>
            {detail.originalTitle && detail.originalTitle !== detail.title ? (
              <div className="media-detail-original">
                {detail.originalTitle}
              </div>
            ) : null}
            <div className="media-detail-facts">
              {detail.runtime ? <span>{detail.runtime} 分钟</span> : null}
              {detail.genres.length > 0 ? (
                <span>
                  {detail.genres.map((genre) => genre.name).join("、")}
                </span>
              ) : null}
              {detail.countries.length > 0 ? (
                <span>
                  {detail.countries.map(countryLabel).join("、")}
                </span>
              ) : null}
              {detail.status ? (
                <span>{mediaStatusLabel(detail.status)}</span>
              ) : null}
            </div>
            <div className="media-detail-actions">
              {canSubscribe ? (
                <>
                  <SubscriptionHeart
                    metadataSource={identity.metadataSource}
                    externalId={identity.externalId}
                    mediaType={identity.mediaType}
                    title={detail.title}
                    subscribed={hasSubscription}
                    fullyIngested={fullyIngested}
                    onChanged={() => void refreshStatus()}
                  />
                  {hasSubscription ? (
                    <Button asChild>
                      <Link to={subscribeHref}>
                        <Settings2 />
                        管理订阅
                      </Link>
                    </Button>
                  ) : null}
                </>
              ) : (
                <Badge>该数据源暂不支持直接订阅</Badge>
              )}
              {hasSubscription ? (
                <Badge variant="success">
                  {identity.mediaType === "movie"
                    ? "已订阅"
                    : `已订阅 ${status?.subscribedSeasons.length ?? 0} 季`}
                </Badge>
              ) : null}
              {fullyIngested ? (
                <Badge variant="success">已完成入库</Badge>
              ) : null}
            </div>
            {status && !status.isCanonical ? (
              <MediaLinkControls
                identity={identity}
                linkStatus={status.linkStatus}
                canonicalIdentity={status.canonicalIdentity}
                seasonMappings={status.seasonMappings}
                conflicts={status.conflicts}
                onChanged={() => void refreshStatus()}
              />
            ) : null}
          </div>
        </div>
      </section>

      <div className="media-detail-layout">
        <div className="grid gap-4">
          <Card className="p-5">
            <h2 className="m-0 mb-3 text-section font-semibold">简介</h2>
            <p className="media-detail-overview">
              {detail.overview || "暂无简介。"}
            </p>
            {directors.length > 0 || writers.length > 0 ? (
              <div className="media-credit-summary">
                {directors.length > 0 ? (
                  <div>
                    <span>导演</span>
                    <p>{directors.map((person) => person.name).join("、")}</p>
                  </div>
                ) : null}
                {writers.length > 0 ? (
                  <div>
                    <span>编剧</span>
                    <p>{writers.map((person) => person.name).join("、")}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
          </Card>

          {detail.seasons.length > 0 ? (
            <Card className="p-5">
              <h2 className="m-0 mb-3 text-section font-semibold">季与集</h2>
              <div className="divide-y divide-line">
                {detail.seasons.map((season) => (
                  <div
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                    key={season.seasonNumber}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-body font-medium">
                        {season.title}
                      </div>
                      <div className="mt-0.5 text-meta text-ink-muted">
                        {season.episodeCount > 0
                          ? `${season.episodeCount} 集`
                          : "集数待定"}
                        {season.airDate ? ` · ${season.airDate}` : ""}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {subscribedSeasonSet.has(season.seasonNumber) ? (
                        <Badge variant="success">已订阅</Badge>
                      ) : null}
                      <Badge>第 {season.seasonNumber} 季</Badge>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          {cast.length > 0 ? (
            <Card className="p-5">
              <h2 className="m-0 mb-4 text-section font-semibold">演员阵容</h2>
              <div className="media-cast-grid">
                {cast.map((person) => (
                  <CastMember
                    key={person.id ?? person.name}
                    person={person}
                    metadataSource={identity.metadataSource}
                  />
                ))}
              </div>
            </Card>
          ) : null}
        </div>

        <aside className="grid gap-4">
          <Card className="media-score-card">
            <RatingStars value={detail.voteAverage} />
            <div className="media-score-row">
              <strong>
                {detail.voteAverage > 0
                  ? detail.voteAverage.toFixed(1)
                  : "暂无评分"}
              </strong>
              {detail.voteAverage > 0 ? <span>/ 10</span> : null}
            </div>
            {detail.ratingCount > 0 ? (
              <p className="media-score-count">
                {numberFormat.format(detail.ratingCount)} 人评分
              </p>
            ) : null}
            <dl className="media-fact-list">
              <div>
                <dt>数据源</dt>
                <dd>{providerName}</dd>
              </div>
              <div>
                <dt>
                  {identity.metadataSource === "douban" ? "豆瓣 ID" : "TMDB ID"}
                </dt>
                <dd className="font-mono">{identity.externalId}</dd>
              </div>
              <div>
                <dt>上映日期</dt>
                <dd>{detail.releaseDate || "未定"}</dd>
              </div>
              <div>
                <dt>出品国家</dt>
                <dd>
                  {detail.countries.length > 0
                    ? detail.countries.map(countryLabel).join("、")
                    : "未知"}
                </dd>
              </div>
              {detail.runtime ? (
                <div>
                  <dt>时长</dt>
                  <dd>{detail.runtime} 分钟</dd>
                </div>
              ) : null}
              {detail.numberOfSeasons > 0 ? (
                <div>
                  <dt>季数</dt>
                  <dd>{detail.numberOfSeasons}</dd>
                </div>
              ) : null}
              <div>
                <dt>状态</dt>
                <dd>{mediaStatusLabel(detail.status)}</dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </>
  );
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <div className="mb-4">
      <Button asChild variant="ghost" size="sm">
        <Link to={href}>
          <ArrowLeft />
          {label}
        </Link>
      </Button>
    </div>
  );
}

function CastMember({
  person,
  metadataSource
}: {
  person: NonNullable<NonNullable<MetadataDetail["credits"]>["cast"]>[number];
  metadataSource: string;
}) {
  const avatarUrl = person.avatarPath
    ? imageUrl(metadataSource, person.avatarPath, "small")
    : null;
  return (
    <div className="media-cast-member">
      <div className="media-cast-avatar">
        {avatarUrl ? (
          <img src={avatarUrl} alt="" referrerPolicy="no-referrer" />
        ) : (
          <UserRound size={24} />
        )}
      </div>
      <div className="media-cast-name">{person.name}</div>
      {person.role ? <div className="media-cast-role">{person.role}</div> : null}
    </div>
  );
}

function RatingStars({ value }: { value: number }) {
  const score = Math.max(0, Math.min(10, value)) / 2;
  const rounded = Math.round(score * 2) / 2;
  const full = Math.floor(rounded);
  const half = rounded - full >= 0.5;
  return (
    <div
      className="media-rating-stars"
      aria-label={value > 0 ? `${value.toFixed(1)} 分（10 分制）` : "暂无评分"}
    >
      {Array.from({ length: 5 }, (_, index) => {
        if (index < full) {
          return (
            <Star key={index} size={18} fill="currentColor" aria-hidden="true" />
          );
        }
        if (index === full && half) {
          return <StarHalf key={index} size={18} aria-hidden="true" />;
        }
        return (
          <Star key={index} size={18} fill="none" aria-hidden="true" />
        );
      })}
    </div>
  );
}

function countryLabel(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function mediaStatusLabel(value: string) {
  if (!value) return "未知";
  const labels: Record<string, string> = {
    Released: "已上映",
    "Returning Series": "连载中",
    Ended: "已完结",
    Canceled: "已取消",
    Cancelled: "已取消",
    "In Production": "制作中",
    Planned: "计划中",
    Rumored: "传闻中",
    PostProduction: "后期制作"
  };
  return labels[value] ?? value;
}
