import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search as SearchIcon } from "lucide-react";
import {
  getSettings,
  imageUrl,
  mediaStatusBatch,
  searchMetadata,
  type MediaStatus,
  type MetadataSummary
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { EmptyState } from "@/components/ui/empty-state";
import { SubscriptionHeart } from "@/components/subscription-heart";
import {
  mediaDetailHref,
  mediaTypeLabel,
  stripSeasonQualifier,
  type MediaIdentity,
  type MediaType
} from "@/lib/media-routes";

interface SearchResultItem {
  key: string;
  identity: MediaIdentity;
  href: string;
  title: string;
  year: number | null;
  mediaType: MediaType;
  posterUrl: string | null;
  rating: string | null;
  metadataSource: string;
  externalId: string;
  subscribed: boolean;
  fullyIngested: boolean;
  subscribedSeasons: number[];
  canSubscribe: boolean;
}

interface SearchSourceTab {
  source: string;
  label: string;
  items: SearchResultItem[];
}

export default function SearchPage() {
  const [params] = useSearchParams();
  const query = (params.get("q") ?? "").trim();
  const [groups, setGroups] = useState<SearchSourceTab[]>([]);
  const [activeSource, setActiveSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const strippedQuery = stripSeasonQualifier(query);

  useEffect(() => {
    let cancelled = false;
    setActiveSource("");
    setGroups([]);
    setError("");
    setNotice("");

    if (!query) {
      setLoading(false);
      return;
    }

    setLoading(true);
    void (async () => {
      try {
        const settings = await getSettings();
        if (cancelled) return;
        const providers = new Map(
          (settings.metadataProviders ?? []).map((provider) => [provider.id, provider])
        );
        const sources = settings.searchMetadataSources?.length
          ? settings.searchMetadataSources
          : [settings.defaultMetadataSource || "tmdb"];
        const outcomes = await Promise.allSettled(
          sources.map((source) => searchMetadata(query, source))
        );
        if (cancelled) return;

        const unavailable: string[] = [];
        const collected: MetadataSummary[] = [];
        const sourceGroups: Array<{
          source: string;
          label: string;
          items: MetadataSummary[];
        }> = [];

        outcomes.forEach((outcome, index) => {
          const source = sources[index] ?? "";
          const label = providers.get(source)?.name ?? source;
          if (outcome.status === "rejected") {
            unavailable.push(label);
            return;
          }
          const seen = new Set<string>();
          const items: MetadataSummary[] = [];
          for (const item of outcome.value.items ?? []) {
            const key = `${item.source}-${item.mediaType}-${item.externalId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push(item);
            collected.push(item);
          }
          sourceGroups.push({ source, label, items });
        });

        if (sourceGroups.length === 0) {
          setError("所选搜索数据源均请求失败，请检查配置后重试。");
          setGroups([]);
          return;
        }

        let statusMap = new Map<string, MediaStatus>();
        if (collected.length > 0) {
          try {
            const statuses = await mediaStatusBatch(
              collected.map((item) => ({
                metadataSource: item.source,
                mediaType: item.mediaType,
                externalId: item.externalId
              }))
            );
            statusMap = new Map(
              statuses.map((status) => [statusKey(status.identity), status])
            );
          } catch {
            statusMap = new Map();
          }
        }
        if (cancelled) return;

        const nextGroups = sourceGroups.map((group) => ({
          source: group.source,
          label: group.label,
          items: group.items.map((item): SearchResultItem => {
            const identity: MediaIdentity = {
              metadataSource: item.source,
              mediaType: item.mediaType,
              externalId: item.externalId
            };
            const status = statusMap.get(statusKey(identity));
            const canSubscribe =
              item.mediaType === "movie" ||
              Boolean(providers.get(item.source)?.capabilities?.season);
            return {
              key: `${item.source}-${item.mediaType}-${item.externalId}`,
              identity,
              href: mediaDetailHref(identity, { from: "search", q: query }),
              title: item.title,
              year: item.year,
              mediaType: item.mediaType,
              posterUrl: imageUrl(item.source, item.posterPath, "small"),
              rating:
                item.voteAverage > 0 ? item.voteAverage.toFixed(1) : null,
              metadataSource: item.source,
              externalId: item.externalId,
              subscribed: status?.subscribed ?? false,
              fullyIngested: status?.fullyIngested ?? false,
              subscribedSeasons: status?.subscribedSeasons ?? [],
              canSubscribe
            };
          })
        }));

        setGroups(nextGroups);
        setActiveSource(
          nextGroups.find((group) => group.items.length > 0)?.source ??
            nextGroups[0]?.source ??
            ""
        );
        if (unavailable.length > 0) {
          setNotice(
            `以下搜索数据源暂不可用：${[...new Set(unavailable)].join("、")}。`
          );
        }
      } catch (caught) {
        if (!cancelled) {
          setError(
            caught instanceof Error ? caught.message : "搜索服务暂时不可用，请稍后重试。"
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [query]);

  const totalItems = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0),
    [groups]
  );
  const activeGroup =
    groups.find((group) => group.source === activeSource) ??
    groups.find((group) => group.items.length > 0) ??
    groups[0];

  async function refreshStatuses() {
    const items = groups.flatMap((group) => group.items);
    if (items.length === 0) return;
    try {
      const statuses = await mediaStatusBatch(
        items.map((item) => ({
          metadataSource: item.metadataSource,
          mediaType: item.mediaType,
          externalId: item.externalId
        }))
      );
      const statusMap = new Map(
        statuses.map((status) => [statusKey(status.identity), status])
      );
      setGroups((current) =>
        current.map((group) => ({
          ...group,
          items: group.items.map((item) => {
            const status = statusMap.get(
              statusKey({
                metadataSource: item.metadataSource,
                mediaType: item.mediaType,
                externalId: item.externalId
              })
            );
            if (!status) return item;
            return {
              ...item,
              subscribed: status.subscribed,
              fullyIngested: status.fullyIngested,
              subscribedSeasons: status.subscribedSeasons
            };
          })
        }))
      );
    } catch {
      // Keep the current card states when the status refresh fails.
    }
  }

  if (!query) {
    return <SearchStart />;
  }

  return (
    <>
      {query && strippedQuery !== query ? (
        <p className="m-0 mb-3 text-meta text-ink-muted">
          已按「{strippedQuery}」搜索
        </p>
      ) : null}
      {notice ? <p className="m-0 mb-3 text-meta text-ink-muted">{notice}</p> : null}
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : error ? null : totalItems === 0 ? (
        <EmptyState
          icon={<SearchIcon size={25} />}
          title="没有匹配作品"
          description="换一个片名，或尝试原始语言片名。"
        />
      ) : activeGroup ? (
        <section className="grid gap-4">
          <div className="search-tabs" role="tablist" aria-label="搜索数据源">
            {groups.map((group, index) => {
              const active = group.source === activeGroup.source;
              return (
                <button
                  key={group.source}
                  id={`search-tab-${index}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="search-results-panel"
                  className={`search-tab${active ? " is-active" : ""}`}
                  onClick={() => setActiveSource(group.source)}
                >
                  <span>{group.label}</span>
                  <span className="search-tab-count">{group.items.length}</span>
                </button>
              );
            })}
          </div>
          <div
            id="search-results-panel"
            role="tabpanel"
            aria-labelledby={`search-tab-${groups.indexOf(activeGroup)}`}
          >
            {activeGroup.items.length > 0 ? (
              <div className="search-poster-grid">
                {activeGroup.items.map((item) => (
                  <SearchResultCard
                    key={item.key}
                    item={item}
                    onChanged={() => void refreshStatuses()}
                  />
                ))}
              </div>
            ) : (
              <p className="m-0 text-body text-ink-muted">该数据源没有匹配作品。</p>
            )}
          </div>
        </section>
      ) : null}
    </>
  );
}

function SearchResultCard({
  item,
  onChanged
}: {
  item: SearchResultItem;
  onChanged: () => void;
}) {
  const seasonLabel = item.subscribedSeasons
    .map((season) => `S${season}`)
    .join(" · ");
  return (
    <article className="search-poster-card">
      <div className="search-poster-frame">
        <Link
          to={item.href}
          className="search-poster-cover-link"
          aria-label={`查看《${item.title}》详情`}
        >
          {item.posterUrl ? (
            <img
              src={item.posterUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{item.title.slice(0, 1)}</div>
          )}
        </Link>
        <span className="search-poster-type">
          {mediaTypeLabel(item.mediaType)}
        </span>
        {item.rating ? (
          <span className="search-poster-rating" title={`${item.rating} / 10`}>
            {item.rating}
          </span>
        ) : null}
        {item.mediaType === "tv" &&
        item.subscribed &&
        !item.fullyIngested &&
        seasonLabel ? (
          <span className="search-poster-seasons" title={seasonLabel}>
            {seasonLabel}
          </span>
        ) : null}
        {item.canSubscribe ? (
          <SubscriptionHeart
            metadataSource={item.metadataSource}
            externalId={item.externalId}
            mediaType={item.mediaType}
            title={item.title}
            subscribed={item.subscribed}
            fullyIngested={item.fullyIngested}
            overlay
            className="search-poster-heart"
            onChanged={onChanged}
          />
        ) : null}
      </div>
      <Link to={item.href} className="search-poster-caption">
        <h2 className="search-poster-title">{item.title}</h2>
        <div className="search-poster-meta">{item.year ?? "年份未知"}</div>
      </Link>
    </article>
  );
}

function SearchStart() {
  return (
    <section className="search-start" aria-label="开始搜索">
      <div className="search-start-orb" aria-hidden="true">
        <span className="search-start-icon">
          <SearchIcon size={30} strokeWidth={1.7} />
        </span>
      </div>
      <p>请使用顶部搜索框搜索。</p>
    </section>
  );
}

function statusKey(identity: {
  metadataSource: string;
  mediaType: string;
  externalId: string;
}) {
  return `${identity.metadataSource}\u0000${identity.mediaType}\u0000${identity.externalId}`;
}
