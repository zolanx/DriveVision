import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import {
  isAppError,
  mediaTypeLabel,
  orderAccountsByDriveOrder,
  parseCustomDirectoryRules,
  resolveCustomDirectory,
  type CanonicalSeasonMapping,
  type MetadataMediaDetail,
  type MediaType,
  type CloudClientId
} from "@drivevision/core";
import { getSettings } from "@/lib/settings.server";
import { query } from "@/lib/db.server";
import { readGlobalDriveOrder } from "@/lib/drive-order.server";
import { getCachedMetadataDetail } from "@/lib/metadata-cache.server";
import { loadCloudClientDefinitions } from "@/lib/cloud-client-registry.server";
import {
  createMetadataRuntime,
  metadataImageUrl,
  resolveMetadataIdentity,
  type MetadataRuntime
} from "@/lib/metadata.server";
import {
  firstSearchValue,
  libraryDetailHref,
  mediaDetailHref,
  parseMediaIdentitySearch,
  type MediaRouteIdentity
} from "@/lib/media-routes";
import {
  getSubscriptionOptions,
  type SubscriptionOptionsResult
} from "@/lib/subscription-options.server";
import {
  getCrossSourceStatus,
  type CrossSourceStatus
} from "@/lib/subscription-status.server";
import {
  getEpisodeStates,
  type EpisodeState
} from "@/lib/catalog.server";
import { EmptyState } from "@/components/empty-state";
import { SubscribePanel } from "@/components/subscribe-panel";
import { SubscriptionActions } from "@/components/subscription-actions";
import { SubscriptionEpisodeDetail } from "@/components/subscription-episode-detail";

export const metadata = { title: "订阅详情" };

export default async function SubscriptionPage({
  searchParams
}: {
  searchParams: Promise<{
    media_source?: string | string[];
    media_type?: string | string[];
    media_id?: string | string[];
    from?: string | string[];
    month?: string | string[];
  }>;
}) {
  const search = await searchParams;
  const parsed = parseMediaIdentitySearch(search);
  if (parsed.status !== "valid") {
    return <EmptyState title="页面不存在" description="页面地址无效。" />;
  }
  const routeIdentity = parsed.identity;
  const mediaType = routeIdentity.mediaType as MediaType;
  const externalId = routeIdentity.externalId;
  const rawFrom = firstSearchValue(search.from);
  const rawMonth = firstSearchValue(search.month);
  const backLink = resolveBackLink({
    identity: routeIdentity,
    from: rawFrom,
    month: rawMonth
  });

  try {
    const settings = await getSettings();
    const identity = resolveMetadataIdentity(settings, {
      mediaType,
      metadataSource: routeIdentity.metadataSource,
      externalId
    });
    const runtime = createMetadataRuntime(settings, identity.source);
    const canSubscribe =
      mediaType === "movie" ||
      runtime.manifest.capabilities.season;
    const cloudClients = await loadCloudClientDefinitions();
    const cloudClientsById = new Map(
      cloudClients.map((client) => [client.id, client])
    );
    const [
      detail,
      accountsResult,
      crossSourceStatus,
      subscriptionOptionsOutcome
    ] = await Promise.all([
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
      getCrossSourceStatus(
        settings,
        {
          metadataSource: identity.source,
          externalId: identity.externalId,
          mediaType
        },
        { lookup: true }
      ),
      loadSubscriptionOptionsOutcome(
        settings,
        {
          source: identity.source,
          externalId: identity.externalId,
          mediaType
        },
        canSubscribe && mediaType === "tv"
      )
    ]);
    const backdropUrl = metadataImageUrl(runtime, detail.backdropPath, "original");
    const posterUrl = metadataImageUrl(runtime, detail.posterPath, "medium");

    const subscriptionStatusBySeason = new Map<
      number,
      "active" | "completed"
    >();
    for (const row of crossSourceStatus.subscriptions) {
      const sourceSeasons =
        row.sourceSeasonNumbers.length > 0
          ? row.sourceSeasonNumbers
          : [row.seasonNumber];
      for (const seasonNumber of sourceSeasons) {
        const existing = subscriptionStatusBySeason.get(seasonNumber);
        if (!existing || (existing === "completed" && row.status === "active")) {
          subscriptionStatusBySeason.set(seasonNumber, row.status);
        }
      }
    }
    const allSubscriptions = [...subscriptionStatusBySeason.entries()]
      .map(([seasonNumber, status]) => ({
        season_number: seasonNumber,
        status
      }))
      .sort((left, right) => left.season_number - right.season_number);
    const subscriptionOptions = subscriptionOptionsOutcome.options;
    const seasonsWarning =
      subscriptionOptions?.warning ?? subscriptionOptionsOutcome.error;
    const panelSeasons = subscriptionOptions?.seasons ?? [];
    const currentSubscription =
      crossSourceStatus.subscriptions.find(
        (row) => row.status === "active"
      ) ??
      crossSourceStatus.subscriptions[0] ??
      null;
    const currentTarget =
      currentSubscription?.targetCloudAccountId ?? null;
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
    const episodeStates =
      mediaType === "tv"
        ? await loadSubscriptionEpisodeStates(
            identity.source,
            identity.externalId,
            crossSourceStatus
          )
        : [];
    const hasActiveSubscriptions = crossSourceStatus.subscriptions.some(
      (row) => row.status === "active"
    );
    const hasIgnoredSubscriptions = crossSourceStatus.subscriptions.some(
      (row) => row.status === "completed" && row.completionMode === "manual"
    );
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
    const subscriptionSettings = canSubscribe ? (
      <SubscribePanel
        metadataSource={runtime.source}
        externalId={identity.externalId}
        mediaType={mediaType}
        seasons={panelSeasons.map((season) => ({
          seasonNumber: season.seasonNumber,
          episodeCount: season.episodeCount,
          airDate: season.airDate
        }))}
        seasonsWarning={seasonsWarning}
        accounts={orderedAccounts}
        activeSeasons={allSubscriptions.map((season) => ({
          seasonNumber: season.season_number,
          status: season.status
        }))}
        currentTarget={currentTarget}
      />
    ) : (
      <>
        <div className="meta-label">订阅设置</div>
        <h2>暂不支持直接订阅</h2>
        <p className="muted">
          该元数据源不提供订阅季解析，请更换数据源后重试。
        </p>
      </>
    );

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
              {allSubscriptions.length > 0 ? (
                <div className="row wrap">
                  {allSubscriptions.map((row) => (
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
              <SubscriptionActions
                metadataSource={identity.source}
                externalId={identity.externalId}
                mediaType={mediaType}
                title={detail.title}
                hasSubscriptions={allSubscriptions.length > 0}
                hasActive={hasActiveSubscriptions}
                hasIgnored={hasIgnoredSubscriptions}
              />
            </div>
          </div>
        </section>

        {mediaType === "tv" ? (
          <div className="two-column">
            <SubscriptionEpisodeDetail episodes={episodeStates} />
            <aside className="card panel">{subscriptionSettings}</aside>
          </div>
        ) : (
          <section className="card panel">{subscriptionSettings}</section>
        )}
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

async function loadSubscriptionOptionsOutcome(
  settings: Awaited<ReturnType<typeof getSettings>>,
  identity: {
    source: string;
    externalId: string;
    mediaType: MediaType;
  },
  enabled: boolean
): Promise<{
  options: SubscriptionOptionsResult | null;
  error: string | null;
}> {
  if (!enabled) {
    return { options: null, error: null };
  }
  try {
    return {
      options: await getSubscriptionOptions(settings, identity),
      error: null
    };
  } catch (error) {
    return {
      options: null,
      error: isAppError(error)
        ? error.message
        : "季信息暂时无法解析，请稍后重试。"
    };
  }
}

function resolveBackLink(input: {
  identity: MediaRouteIdentity;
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
        href: mediaDetailHref(input.identity),
        label: "返回作品详情"
      };
    case "library":
      return {
        href: libraryDetailHref(input.identity),
        label: "返回媒体详情"
      };
    default:
      return { href: "/search", label: "返回搜索" };
  }
}

async function loadSubscriptionEpisodeStates(
  source: string,
  externalId: string,
  status: CrossSourceStatus
): Promise<EpisodeState[]> {
  const canonical = status.canonicalIdentity;
  if (
    status.linkStatus === "linked" &&
    canonical &&
    status.openConflictCount === 0
  ) {
    const canonicalEpisodes = await getEpisodeStates({
      metadataSource: canonical.metadataSource,
      externalId: canonical.externalId,
      mediaType: "tv"
    });
    if (status.isCanonical) {
      return canonicalEpisodes;
    }
    if (status.seasonMappings.length > 0) {
      return mapCanonicalEpisodesForSource(
        canonicalEpisodes,
        status.seasonMappings
      );
    }
  }
  return getEpisodeStates({
    metadataSource: source,
    externalId,
    mediaType: "tv"
  });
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
