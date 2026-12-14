import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import {
  mediaTypeLabel,
  orderAccountsByDriveOrder,
  parseCustomDirectoryRules,
  resolveCustomDirectory,
  type MetadataMediaDetail,
  type MediaType,
  type CloudClientId
} from "@drivevision/core";
import { getSettings } from "@/lib/settings.server";
import { query } from "@/lib/db.server";
import { normalizeStoredDriveOrder, readGlobalDriveOrder } from "@/lib/drive-order.server";
import { getCachedMetadataDetail } from "@/lib/metadata-cache.server";
import { loadCloudClientDefinitions } from "@/lib/cloud-client-registry.server";
import {
  createMetadataRuntime,
  metadataImageUrl,
  resolveMetadataRequestIdentity,
  type MetadataRuntime
} from "@/lib/metadata.server";
import { EmptyState } from "@/components/empty-state";
import { SubscribePanel } from "@/components/subscribe-panel";

export const metadata = { title: "订阅设置" };

export default async function TitlePage({
  params,
  searchParams
}: {
  params: Promise<{ mediaType: string; externalId: string }>;
  searchParams: Promise<{ source?: string; from?: string; month?: string }>;
}) {
  const [
    { mediaType: rawType, externalId: rawId },
    { source: rawSource, from: rawFrom, month: rawMonth }
  ] = await Promise.all([params, searchParams]);
  if (rawType !== "movie" && rawType !== "tv") {
    return <EmptyState title="页面不存在" description="页面地址无效。" />;
  }
  const mediaType = rawType as MediaType;
  const externalId = rawId.trim();
  if (!externalId) {
    return <EmptyState title="页面不存在" description="页面地址无效。" />;
  }
  const source = rawSource?.trim();
  const backLink = resolveBackLink({
    mediaType,
    externalId,
    source,
    from: rawFrom,
    month: rawMonth
  });

  try {
    const settings = await getSettings();
    const identity = await resolveMetadataRequestIdentity({
      mediaType,
      metadataSource: rawSource,
      externalId
    });
    const runtime = createMetadataRuntime(settings, identity.source);
    const canSubscribe =
      mediaType === "movie" || runtime.manifest.capabilities.season;
    const cloudClients = await loadCloudClientDefinitions();
    const cloudClientsById = new Map(
      cloudClients.map((client) => [client.id, client])
    );
    const [detail, accountsResult, subscriptionsResult] = await Promise.all([
      loadTitleDetail(runtime, settings, mediaType, identity.externalId),
      query<{
        id: number;
        cloudClientId: CloudClientId;
        display_name: string;
        quota_total: number | null;
        quota_used: number | null;
      }>(
        `select ca.id, ca.cloud_client_id as "cloudClientId",
                ca.display_name, ca.quota_total, ca.quota_used
         from cloud_account ca
         join plugin_installation pi on pi.plugin_id = ca.cloud_client_id
         where ca.status = 'connected' and pi.enabled = true
         order by ca.created_at, ca.id`
      ),
      query<SubscriptionRow>(
        `select season_number, status, target_cloud_account_id, drive_order
         from subscription
         where metadata_source = $1 and external_id = $2 and media_type = $3
           and status in ('active', 'completed')
         order by season_number`,
        [runtime.source, identity.externalId, mediaType]
      )
    ]);
    const backdropUrl = metadataImageUrl(runtime, detail.backdropPath, "original");
    const posterUrl = metadataImageUrl(runtime, detail.posterPath, "medium");

    const activeSeasons = subscriptionsResult.rows.filter((row) => row.status === "active");
    const currentTarget = activeSeasons[0]?.target_cloud_account_id ?? null;
    const accountItems = accountsResult.rows.map((account) => ({
      id: account.id,
      cloudClientId: account.cloudClientId,
      displayName: account.display_name
    }));
    const globalDriveOrder = await readGlobalDriveOrder(accountItems);
    const accountRowsById = new Map(
      accountsResult.rows.map((account) => [account.id, account])
    );
    const orderedAccounts = orderAccountsByDriveOrder(
      accountItems,
      globalDriveOrder
    ).map((account) => {
      const source = accountRowsById.get(account.id);
      return {
        id: account.id,
        cloudClientId: account.cloudClientId,
        displayName: account.displayName,
        clientName:
          cloudClientsById.get(account.cloudClientId)?.name ??
          account.cloudClientId,
        clientMark:
          cloudClientsById.get(account.cloudClientId)?.mark ??
          account.cloudClientId.slice(0, 2).toUpperCase(),
        clientAccent:
          cloudClientsById.get(account.cloudClientId)?.accent ?? "#64748b",
        free:
          source &&
          source.quota_total !== null &&
          source.quota_used !== null
            ? Math.max(0, source.quota_total - source.quota_used)
            : null
      };
    });
    const currentDriveOrder = activeSeasons[0]
      ? activeSeasons[0].drive_order === null
        ? null
        : normalizeStoredDriveOrder(activeSeasons[0].drive_order, accountItems)
      : null;
    let targetDirectory = "未匹配目录";
    try {
      targetDirectory = `/${resolveCustomDirectory(
        parseCustomDirectoryRules(settings.customDirectoryRules),
        {
          mediaType: detail.mediaType,
          genreIds: detail.genreIds,
          originalLanguage: detail.originalLanguage,
          countries: detail.countries,
          releaseYear: detail.year,
          restricted: detail.restricted
        }
      ).path}`;
    } catch {
      targetDirectory = "未匹配目录";
    }

    return (
      <>
        <div className="row page-back">
          <Link href={backLink.href} className="button-ghost">
            <ArrowLeft size={15} />
            {backLink.label}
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
                <div className="poster-placeholder">{detail.title.slice(0, 1)}</div>
              )}
            </div>
            <div className="detail-copy">
              <div className="meta-label">订阅设置</div>
              <h1>{detail.title}</h1>
              <div className="detail-meta">
                <span>{detail.year ?? "未知年份"}</span>
                <span>{mediaTypeLabel(mediaType, detail.genreIds)}</span>
                <span>目标目录 {targetDirectory}</span>
                {detail.status ? <span>{detail.status}</span> : null}
              </div>
              <p>{detail.overview || "暂无简介。"}</p>
              {subscriptionsResult.rows.length > 0 ? (
                <div className="row wrap">
                  {subscriptionsResult.rows.map((row) => (
                    <span
                      key={row.season_number}
                      className={`badge ${row.status === "active" ? "badge-success" : "badge-muted"}`}
                    >
                      {mediaType === "movie" ? "电影" : `第 ${row.season_number} 季`} ·{" "}
                      {row.status === "active"
                        ? "订阅中"
                        : "已完成"}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </section>

        <div className="two-column">
          <div className="card panel">
            <h2>季与集</h2>
            {mediaType === "movie" ? (
              <p className="muted">
                电影预计上映日期：{detail.releaseDate || "未定"}。订阅后将在上映时自动参与巡检。
              </p>
            ) : detail.seasons.length > 0 ? (
              <div className="list">
                {detail.seasons.map((season) => (
                  <div className="list-row" key={season.seasonNumber}>
                    <div className="list-row-main">
                      <div className="list-row-title">{season.title}</div>
                      <div className="list-row-sub">
                        {season.episodeCount} 集 · {season.airDate || "待定"}
                      </div>
                    </div>
                    <span className="badge badge-muted">第 {season.seasonNumber} 季</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">暂无季信息。</p>
            )}
          </div>
          <aside className="card panel">
            {canSubscribe ? (
              <SubscribePanel
                metadataSource={runtime.source}
                externalId={identity.externalId}
                mediaType={mediaType}
                seasons={detail.seasons.map((season) => ({
                  seasonNumber: season.seasonNumber,
                  episodeCount: season.episodeCount,
                  airDate: season.airDate
                }))}
                accounts={orderedAccounts}
                activeSeasons={activeSeasons.map((season) => ({
                  seasonNumber: season.season_number,
                  status: season.status
                }))}
                currentTarget={currentTarget}
                globalDriveOrder={globalDriveOrder}
                currentDriveOrder={currentDriveOrder}
              />
            ) : (
              <>
                <div className="meta-label">订阅设置</div>
                <h2>暂不支持直接订阅</h2>
                <p className="muted">
                  该元数据源只提供剧集级信息，没有分集数据。请使用 TMDB
                  搜索订阅，或安装豆瓣想看插件自动转换后订阅。
                </p>
              </>
            )}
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

interface SubscriptionRow {
  season_number: number;
  status: "active" | "completed";
  target_cloud_account_id: number | null;
  drive_order: unknown;
}

type TitleDetail = Pick<
  MetadataMediaDetail,
  | "mediaType"
  | "title"
  | "year"
  | "overview"
  | "posterPath"
  | "backdropPath"
  | "genreIds"
  | "status"
  | "releaseDate"
  | "seasons"
  | "originalLanguage"
  | "countries"
  | "restricted"
>;

async function loadTitleDetail(
  runtime: MetadataRuntime,
  settings: Awaited<ReturnType<typeof getSettings>>,
  mediaType: MediaType,
  externalId: string
): Promise<TitleDetail> {
  return (
    await getCachedMetadataDetail(settings, mediaType, externalId, {
      source: runtime.source
    })
  ).data;
}

function withSource(path: string, source: string | undefined): string {
  return source
    ? `${path}?${new URLSearchParams({ source })}`
    : path;
}

function resolveBackLink(input: {
  mediaType: MediaType;
  externalId: string;
  source: string | undefined;
  from: string | undefined;
  month: string | undefined;
}): { href: string; label: string } {
  switch (input.from) {
    case "subscriptions":
      return { href: "/subscriptions", label: "返回订阅" };
    case "calendar":
      return {
        href:
          input.month && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(input.month)
            ? `/calendar?month=${input.month}`
            : "/calendar",
        label: "返回日历"
      };
    case "media":
      return {
        href: withSource(
          `/media/${input.mediaType}/${encodeURIComponent(input.externalId)}`,
          input.source
        ),
        label: "返回作品详情"
      };
    case "library":
      return {
        href: withSource(
          `/library/${input.mediaType}/${encodeURIComponent(input.externalId)}`,
          input.source
        ),
        label: "返回媒体详情"
      };
    default:
      return { href: "/search", label: "返回搜索" };
  }
}
