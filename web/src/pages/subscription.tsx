import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import {
  episodes as fetchEpisodes,
  getSettings,
  getOfflineActive,
  imageUrl,
  listCloudAccounts,
  mediaStatus,
  metadataDetail,
  subscriptionOptions,
  type EpisodeState,
  type MediaStatus,
  type MetadataDetail,
  type SubscriptionOptions
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { EpisodeGrid, EpisodeLegend } from "@/components/episode-grid";
import {
  SubscribePanel,
  type SubscribeAccountOption
} from "@/components/subscribe-panel";
import { SubscriptionActions } from "@/components/subscription-actions";
import { mapCanonicalEpisodesForSource } from "@/lib/media-status";
import {
  libraryDetailHref,
  mediaDetailHref,
  mediaTypeLabel,
  parseMediaIdentity,
  type MediaIdentity
} from "@/lib/media-routes";

export default function SubscriptionPage() {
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
    <SubscriptionDetailView
      key={`${parsed.identity.metadataSource}-${parsed.identity.mediaType}-${parsed.identity.externalId}`}
      identity={parsed.identity}
      from={params.get("from") ?? ""}
      month={params.get("month") ?? ""}
    />
  );
}

function SubscriptionDetailView({
  identity,
  from,
  month
}: {
  identity: MediaIdentity;
  from: string;
  month: string;
}) {
  const [detail, setDetail] = useState<MetadataDetail | null>(null);
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [options, setOptions] = useState<SubscriptionOptions | null>(null);
  const [seasonsWarning, setSeasonsWarning] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<SubscribeAccountOption[]>([]);
  const [episodeStates, setEpisodeStates] = useState<EpisodeState[]>([]);
  const [offlineActive, setOfflineActive] = useState(0);
  const [canSubscribe, setCanSubscribe] = useState(
    identity.mediaType === "movie"
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const backLink = resolveBackLink(identity, from, month);

  async function load(showLoading: boolean) {
    if (showLoading) setLoading(true);
    setError("");
    try {
      const [detailValue, statusValue, accountValues, settings] =
        await Promise.all([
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
          listCloudAccounts(),
          getSettings()
        ]);
      const provider = settings.metadataProviders.find(
        (item) => item.id === identity.metadataSource
      );
      const subscriptionSupported =
        identity.mediaType === "movie" ||
        Boolean(provider?.capabilities?.season);

      setDetail(detailValue);
      setStatus(statusValue);
      setCanSubscribe(subscriptionSupported);
      setAccounts(
        accountValues
          .filter((account) => account.effectiveStatus === "connected")
          .map((account) => ({
            id: account.id,
            cloudClientId: account.cloudClientId,
            displayName: account.displayName,
            clientName: account.cloudClientName || account.cloudClientId,
            clientMark:
              account.cloudClientMark ||
              account.cloudClientId.slice(0, 2).toUpperCase(),
            free:
              account.quotaTotal !== null && account.quotaUsed !== null
                ? Math.max(0, account.quotaTotal - account.quotaUsed)
                : null
          }))
      );

      let optionsValue: SubscriptionOptions | null = null;
      let optionsError: string | null = null;
      if (subscriptionSupported && identity.mediaType === "tv") {
        try {
          optionsValue = await subscriptionOptions(
            identity.metadataSource,
            identity.mediaType,
            identity.externalId
          );
        } catch (caught) {
          optionsError =
            caught instanceof Error
              ? caught.message
              : "季信息暂时无法解析，请稍后重试。";
        }
      }
      setOptions(optionsValue);
      setSeasonsWarning(optionsValue?.warning ?? optionsError);

      if (identity.mediaType === "tv") {
        try {
          setEpisodeStates(
            await loadEpisodeStates(identity, statusValue)
          );
        } catch {
          setEpisodeStates([]);
        }
      } else {
        setEpisodeStates([]);
      }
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

  const allSubscriptions = useMemo(() => {
    const statusBySeason = new Map<number, "active" | "completed">();
    for (const row of status?.subscriptions ?? []) {
      const sourceSeasons =
        row.sourceSeasonNumbers.length > 0
          ? row.sourceSeasonNumbers
          : [row.seasonNumber];
      for (const seasonNumber of sourceSeasons) {
        const existing = statusBySeason.get(seasonNumber);
        if (!existing || (existing === "completed" && row.status === "active")) {
          statusBySeason.set(seasonNumber, row.status);
        }
      }
    }
    return [...statusBySeason.entries()]
      .map(([seasonNumber, subscriptionStatus]) => ({
        seasonNumber,
        status: subscriptionStatus
      }))
      .sort((left, right) => left.seasonNumber - right.seasonNumber);
  }, [status]);

  const currentSubscription =
    status?.subscriptions.find((row) => row.status === "active") ??
    status?.subscriptions[0] ??
    null;
  useEffect(() => {
    if (!currentSubscription) {
      setOfflineActive(0);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      getOfflineActive(currentSubscription.id)
        .then((result) => {
          if (!cancelled) setOfflineActive(result.count);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentSubscription?.id]);
  const currentTarget = currentSubscription?.targetCloudAccountId ?? null;
  const hasActiveSubscriptions =
    status?.subscriptions.some((row) => row.status === "active") ?? false;
  const hasIgnoredSubscriptions =
    status?.subscriptions.some(
      (row) => row.status === "completed" && row.completionMode === "manual"
    ) ?? false;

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
  const genreLabel =
    detail.genres
      .map((genre) => genre.name)
      .filter(Boolean)
      .join("、") || "未分类";
  const panelSeasons = (options?.seasons ?? []).map((season) => ({
    seasonNumber: season.seasonNumber,
    episodeCount: season.episodeCount,
    airDate: season.airDate
  }));
  const settingsPanel = canSubscribe ? (
    <SubscribePanel
      metadataSource={identity.metadataSource}
      externalId={identity.externalId}
      mediaType={identity.mediaType}
      seasons={panelSeasons}
      seasonsWarning={seasonsWarning}
      accounts={accounts}
      activeSeasons={allSubscriptions}
      currentTarget={currentTarget}
      onChanged={() => void load(false)}
    />
  ) : (
    <div className="grid gap-1.5">
      <h2 className="m-0 text-section font-semibold">暂不支持直接订阅</h2>
      <p className="m-0 text-body text-ink-muted">
        该元数据源不提供订阅季解析，请更换数据源后重试。
      </p>
    </div>
  );

  return (
    <>
      <ErrorBox message={error} />
      <BackLink href={backLink.href} label={backLink.label} />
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
                {detail.title.slice(0, 1)}
              </div>
            )}
          </div>
          <div className="detail-copy">
            <div className="text-meta font-medium text-accent">
              {genreLabel}
            </div>
            <h1>{detail.title}</h1>
            <div className="detail-meta">
              <span>{detail.year ?? "未知年份"}</span>
              <span>{mediaTypeLabel(detail.mediaType, detail.genreIds)}</span>
            </div>
            <p>{detail.overview || "暂无简介。"}</p>
            {allSubscriptions.length > 0 ? (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {allSubscriptions.map((row) => (
                  <Badge
                    key={row.seasonNumber}
                    variant={row.status === "active" ? "success" : "default"}
                  >
                    {identity.mediaType === "movie"
                      ? "电影"
                      : `第 ${row.seasonNumber} 季`}{" "}
                    · {row.status === "active" ? "订阅中" : "已完成"}
                  </Badge>
                ))}
              </div>
            ) : null}
            {offlineActive > 0 ? (
              <div className="mb-3">
                <Badge variant="info">下载中 {offlineActive}</Badge>
              </div>
            ) : null}
            <SubscriptionActions
              metadataSource={identity.metadataSource}
              externalId={identity.externalId}
              mediaType={identity.mediaType}
              title={detail.title}
              hasSubscriptions={allSubscriptions.length > 0}
              hasActive={hasActiveSubscriptions}
              hasIgnored={hasIgnoredSubscriptions}
              seasons={allSubscriptions}
              onChanged={() => void load(false)}
            />
          </div>
        </div>
      </section>

      {identity.mediaType === "tv" ? (
        <div className="two-column">
          <Card className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 text-section font-semibold">订阅详情</h2>
              <EpisodeLegend />
            </div>
            <EpisodeGrid episodes={episodeStates} />
          </Card>
          <aside>
            <Card className="p-5">{settingsPanel}</Card>
          </aside>
        </div>
      ) : (
        <Card className="p-5">{settingsPanel}</Card>
      )}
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

function resolveBackLink(
  identity: MediaIdentity,
  from: string,
  month: string
) {
  switch (from) {
    case "subscriptions":
      return { href: "/subscriptions", label: "返回订阅" };
    case "calendar":
      return {
        href: /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)
          ? `/calendar?month=${month}`
          : "/calendar",
        label: "返回日历"
      };
    case "media":
      return { href: mediaDetailHref(identity), label: "返回作品详情" };
    case "library":
      return { href: libraryDetailHref(identity), label: "返回媒体详情" };
    default:
      return { href: "/search", label: "返回搜索" };
  }
}

async function loadEpisodeStates(
  identity: MediaIdentity,
  status: MediaStatus
) {
  const canonical = status.canonicalIdentity;
  if (
    status.linkStatus === "linked" &&
    canonical &&
    status.openConflictCount === 0
  ) {
    try {
      const canonicalEpisodes = await fetchEpisodes(
        canonical.metadataSource,
        "tv",
        canonical.externalId
      );
      if (status.isCanonical) return canonicalEpisodes;
      if (status.seasonMappings.length > 0) {
        return mapCanonicalEpisodesForSource(
          canonicalEpisodes,
          status.seasonMappings
        );
      }
    } catch {
      // Fall back to the source episode state when the canonical lookup fails.
    }
  }
  return fetchEpisodes(
    identity.metadataSource,
    "tv",
    identity.externalId
  );
}
