import { Search } from "lucide-react";
import {
  AppError,
  metadataProviderRegistry,
  stripSeasonQualifier,
  type MetadataMediaSummary
} from "@drivevision/core";
import { getSettings } from "@/lib/settings.server";
import {
  createMetadataRuntime,
  isMetadataProviderNotConfigured,
  metadataImageUrl,
  resolveSearchMetadataSources,
  type MetadataRuntime
} from "@/lib/metadata.server";
import { mediaDetailHref } from "@/lib/media-routes";
import {
  getCrossSourceStatusMap,
  subscriptionStatusKey
} from "@/lib/subscription-status.server";
import { EmptyState } from "@/components/empty-state";
import {
  SearchResults,
  type SearchSourceTab
} from "@/components/search-results";
import { SearchStart } from "@/components/search-start";

export const metadata = { title: "搜索" };

export default async function SearchPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q = "" } = await searchParams;
  const query = q.trim();
  let results: MetadataMediaSummary[] = [];
  let sourceGroups: SearchSourceTab[] = [];
  let searchError = "";
  let searchNotice = "";

  if (query) {
    try {
      const settings = await getSettings();
      const sources = resolveSearchMetadataSources(settings);
      const unavailable: string[] = [];
      const runtimes: MetadataRuntime[] = [];
      for (const source of sources) {
        try {
          const runtime = createMetadataRuntime(settings, source);
          if (!runtime.client.search) {
            unavailable.push(`${runtime.manifest.name}（不支持搜索）`);
            continue;
          }
          runtimes.push(runtime);
        } catch {
          const name = metadataProviderRegistry.get(source)?.manifest.name ?? source;
          unavailable.push(name);
        }
      }
      if (runtimes.length === 0) {
        throw new AppError(
          "PROVIDER_NOT_SUPPORTED",
          `选中的搜索数据源均不可用：${unavailable.join("、")}。`
        );
      }
      const searchOutcomes = await Promise.allSettled(
        runtimes.map((runtime) => runtime.client.search!(query))
      );
      const collected: MetadataMediaSummary[] = [];
      const groups: Array<{
        source: string;
        label: string;
        runtime: MetadataRuntime;
        items: MetadataMediaSummary[];
      }> = [];
      searchOutcomes.forEach((outcome, index) => {
        const runtime = runtimes[index]!;
        if (outcome.status === "rejected") {
          if (isMetadataProviderNotConfigured(outcome.reason)) {
            return;
          }
          unavailable.push(runtime.manifest.name);
          return;
        }
        const seen = new Set<string>();
        const items: MetadataMediaSummary[] = [];
        for (const item of outcome.value) {
          const key = `${item.source}-${item.mediaType}-${item.externalId}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          items.push(item);
        }
        groups.push({
          source: runtime.source,
          label: runtime.manifest.name,
          runtime,
          items
        });
        collected.push(...items);
      });
      results = collected;
      const statusMap = await getCrossSourceStatusMap(
        settings,
        collected.map((item) => ({
          metadataSource: item.source,
          mediaType: item.mediaType,
          externalId: item.externalId,
          title: item.title,
          originalTitle: item.originalTitle,
          year: item.year
        })),
        { lookup: true }
      );
      sourceGroups = groups.map((group) => ({
        source: group.source,
        label: group.label,
        items: group.items.map((item) => {
          const status = statusMap.get(
              subscriptionStatusKey({
                metadataSource: item.source,
                mediaType: item.mediaType,
                externalId: item.externalId
              })
            );
          const subscribedSeasons = status?.subscribedSeasons ?? [];
          return {
            key: `${item.source}-${item.mediaType}-${item.externalId}`,
            href: mediaDetailHref(
              {
                metadataSource: item.source,
                mediaType: item.mediaType,
                externalId: item.externalId
              },
              { from: "search", q: query || null }
            ),
            title: item.title,
            year: item.year,
            mediaType: item.mediaType,
            posterUrl: metadataImageUrl(
              group.runtime,
              item.posterPath,
              "small"
            ),
            rating:
              item.voteAverage > 0
                ? item.voteAverage.toFixed(1)
                : null,
            metadataSource: item.source,
            externalId: item.externalId,
            subscribed: status?.subscribed ?? false,
            fullyIngested: status?.fullyIngested ?? false,
            subscribedSeasons,
            canSubscribe:
              item.mediaType === "movie" ||
              Boolean(group.runtime.client.resolveCanonical) ||
              Boolean(group.runtime.client.resolveSubscription) ||
              group.runtime.manifest.capabilities.season
          };
        })
      }));
      if (unavailable.length > 0) {
        searchNotice = `以下搜索数据源暂不可用：${[
          ...new Set(unavailable)
        ].join("、")}。`;
      }
      if (
        results.length === 0 &&
        searchOutcomes.every((outcome) => outcome.status === "rejected")
      ) {
        throw new AppError(
          "SEARCH_UPSTREAM_ERROR",
          "所选搜索数据源均请求失败，请检查配置后重试。"
        );
      }
    } catch (error) {
      searchNotice = "";
      searchError =
        error instanceof AppError
          ? error.message
          : "搜索服务暂时不可用，请稍后重试。";
    }
  }

  return (
    <>
      {query && stripSeasonQualifier(query) !== query ? (
        <p className="toolbar-note">
          已按「{stripSeasonQualifier(query)}」搜索
        </p>
      ) : null}
      {searchNotice ? <p className="toolbar-note">{searchNotice}</p> : null}
      {searchError ? <div className="error-box page-alert">{searchError}</div> : null}
      {!query ? (
        <SearchStart />
      ) : results.length === 0 && !searchError ? (
        <EmptyState
          icon={<Search size={25} />}
          title="没有匹配作品"
          description="换一个片名，或尝试原始语言片名。"
        />
      ) : searchError ? null : (
        <SearchResults key={query} groups={sourceGroups} />
      )}
    </>
  );
}
