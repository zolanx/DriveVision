import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, Settings2, Star, StarHalf, UserRound } from "lucide-react";
import type { MediaType, MetadataCreditPerson } from "@drivevision/core";
import { getSettings } from "@/lib/settings.server";
import { query } from "@/lib/db.server";
import { getCachedMetadataDetail } from "@/lib/metadata-cache.server";
import {
  createMetadataRuntime,
  metadataImageUrl,
  resolveMetadataRequestIdentity,
  type MetadataRuntime
} from "@/lib/metadata.server";
import { EmptyState } from "@/components/empty-state";

export const metadata = { title: "作品详情" };

const regionNames = new Intl.DisplayNames(["zh-CN"], { type: "region" });
const numberFormat = new Intl.NumberFormat("zh-CN");

export default async function MediaDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ mediaType: string; externalId: string }>;
  searchParams: Promise<{ source?: string; from?: string; q?: string }>;
}) {
  const [{ mediaType: rawType, externalId: rawId }, search] = await Promise.all([
    params,
    searchParams
  ]);
  if (rawType !== "movie" && rawType !== "tv") {
    return <EmptyState title="页面不存在" description="页面地址无效。" />;
  }
  const mediaType = rawType as MediaType;
  const externalId = rawId.trim();
  if (!externalId) {
    return <EmptyState title="页面不存在" description="页面地址无效。" />;
  }
  const searchHref = search.q
    ? `/search?q=${encodeURIComponent(search.q)}`
    : "/search";
  const backLink =
    search.from === "discover"
      ? { href: "/discover", label: "返回推荐" }
      : { href: searchHref, label: "返回搜索" };

  try {
    const settings = await getSettings();
    const identity = await resolveMetadataRequestIdentity({
      mediaType,
      metadataSource: search.source,
      externalId
    });
    const runtime = createMetadataRuntime(settings, identity.source);
    const detail = (
      await getCachedMetadataDetail(settings, mediaType, identity.externalId, {
        source: runtime.source
      })
    ).data;
    const subscriptions = await query<{
      season_number: number;
      status: "active" | "completed";
    }>(
      `select season_number, status
       from subscription
       where metadata_source = $1 and external_id = $2 and media_type = $3
         and status in ('active', 'completed')
       order by season_number`,
      [runtime.source, identity.externalId, mediaType]
    );
    const backdropUrl = metadataImageUrl(runtime, detail.backdropPath, "original");
    const posterUrl = metadataImageUrl(runtime, detail.posterPath, "medium");
    const credits = detail.credits;
    const directors = credits?.directors ?? [];
    const writers = credits?.writers ?? [];
    const cast = credits?.cast ?? [];
    const canSubscribe =
      mediaType === "movie" || runtime.manifest.capabilities.season;
    const hasSubscription = subscriptions.rows.length > 0;
    const subscribeHref = subscriptionHref(
      runtime.source,
      mediaType,
      identity.externalId
    );

    return (
      <>
        <div className="row page-back">
          <Link href={backLink.href} className="button-ghost">
            <ArrowLeft size={15} />
            {backLink.label}
          </Link>
        </div>

        <section className="media-detail-hero">
          <div className="media-detail-backdrop">
            {backdropUrl ? (
              <Image
                src={backdropUrl}
                alt=""
                fill
                priority
                sizes="1200px"
                unoptimized
                referrerPolicy="no-referrer"
              />
            ) : null}
          </div>
          <div className="media-detail-inner">
            <div className="media-detail-poster">
              {posterUrl ? (
                <Image
                  src={posterUrl}
                  alt=""
                  fill
                  priority
                  sizes="220px"
                  unoptimized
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
                {runtime.manifest.name} ·{" "}
                {mediaType === "movie" ? "电影" : "电视剧"}
              </div>
              <h1>
                {detail.title}
                {detail.year ? <span>（{detail.year}）</span> : null}
              </h1>
              {detail.originalTitle &&
              detail.originalTitle !== detail.title ? (
                <div className="media-detail-original">
                  {detail.originalTitle}
                </div>
              ) : null}
              <div className="media-detail-facts">
                {detail.runtime ? (
                  <span>{detail.runtime} 分钟</span>
                ) : null}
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
                  <span>{statusLabel(detail.status)}</span>
                ) : null}
              </div>
              <div className="media-detail-actions">
                {canSubscribe ? (
                  <Link href={subscribeHref} className="button">
                    <Settings2 size={15} />
                    {hasSubscription ? "管理订阅" : "订阅"}
                  </Link>
                ) : (
                  <span className="badge badge-muted">
                    该数据源暂不支持直接订阅
                  </span>
                )}
                {subscriptions.rows.length > 0 ? (
                  <span className="badge badge-success">
                    {mediaType === "movie"
                      ? "已订阅"
                      : `已订阅 ${subscriptions.rows.length} 季`}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </section>

        <div className="media-detail-layout">
          <div className="stack">
            <section className="card panel">
              <h2>简介</h2>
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
            </section>

            {detail.seasons.length > 0 ? (
              <section className="card panel">
                <h2>季与集</h2>
                <div className="list">
                  {detail.seasons.map((season) => (
                    <div className="list-row" key={season.seasonNumber}>
                      <div className="list-row-main">
                        <div className="list-row-title">{season.title}</div>
                        <div className="list-row-sub">
                          {season.episodeCount > 0
                            ? `${season.episodeCount} 集`
                            : "集数待定"}
                          {season.airDate ? ` · ${season.airDate}` : ""}
                        </div>
                      </div>
                      <span className="badge badge-muted">
                        第 {season.seasonNumber} 季
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {cast.length > 0 ? (
              <section className="card panel">
                <h2>演员阵容</h2>
                <div className="media-cast-grid">
                  {cast.map((person) => (
                    <CastMember
                      key={person.id ?? person.name}
                      person={person}
                      runtime={runtime}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>

          <aside className="stack">
            <section className="card panel media-score-card">
              <RatingStars value={detail.voteAverage} />
              <div className="media-score-row">
                <strong>
                  {detail.voteAverage > 0
                    ? detail.voteAverage.toFixed(1)
                    : "暂无评分"}
                </strong>
                {detail.voteAverage > 0 ? <span>/ 10</span> : null}
              </div>
              {detail.ratingCount && detail.ratingCount > 0 ? (
                <p className="media-score-count">
                  {numberFormat.format(detail.ratingCount)} 人评分
                </p>
              ) : null}
              <dl className="media-fact-list">
                <div>
                  <dt>数据源</dt>
                  <dd>{runtime.manifest.name}</dd>
                </div>
                <div>
                  <dt>{runtime.source === "douban" ? "豆瓣 ID" : "TMDB ID"}</dt>
                  <dd className="mono">{identity.externalId}</dd>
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
                  <dd>{statusLabel(detail.status)}</dd>
                </div>
              </dl>
            </section>
          </aside>
        </div>
      </>
    );
  } catch {
    return (
      <>
        <Link href={backLink.href} className="button-ghost">
          <ArrowLeft size={15} /> {backLink.label}
        </Link>
        <EmptyState title="无法加载作品" description="请稍后重试。" />
      </>
    );
  }
}

function CastMember({
  person,
  runtime
}: {
  person: MetadataCreditPerson;
  runtime: MetadataRuntime;
}) {
  const avatarUrl = person.avatarPath
    ? metadataImageUrl(runtime, person.avatarPath, "small")
    : null;
  return (
    <div className="media-cast-member">
      <div className="media-cast-avatar">
        {avatarUrl ? (
          <Image
            src={avatarUrl}
            alt=""
            fill
            sizes="72px"
            unoptimized
            referrerPolicy="no-referrer"
          />
        ) : (
          <UserRound size={24} />
        )}
      </div>
      <div className="media-cast-name">{person.name}</div>
      {person.role ? (
        <div className="media-cast-role">{person.role}</div>
      ) : null}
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
            <Star
              key={index}
              size={18}
              fill="currentColor"
              aria-hidden="true"
            />
          );
        }
        if (index === full && half) {
          return <StarHalf key={index} size={18} aria-hidden="true" />;
        }
        return (
          <Star
            key={index}
            size={18}
            fill="none"
            aria-hidden="true"
          />
        );
      })}
    </div>
  );
}

function subscriptionHref(
  source: string,
  mediaType: MediaType,
  externalId: string
): string {
  const params = new URLSearchParams({ source, from: "media" });
  return `/title/${mediaType}/${encodeURIComponent(externalId)}?${params}`;
}

function countryLabel(code: string): string {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function statusLabel(status: string): string {
  if (!status) {
    return "未知";
  }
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
  return labels[status] ?? status;
}
