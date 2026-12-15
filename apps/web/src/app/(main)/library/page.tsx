import Link from "next/link";
import { LibraryBig, Search } from "lucide-react";
import { getCatalogEntries } from "@/lib/catalog.server";
import { metadataImageUrlForSource } from "@/lib/metadata.server";
import { getSettings } from "@/lib/settings.server";
import {
  firstSearchValue,
  libraryDetailHref,
  parseMediaIdentitySearch
} from "@/lib/media-routes";
import { EmptyState } from "@/components/empty-state";
import { LibraryEntries } from "@/components/library-entries";
import { LibraryDetail } from "./library-detail";

export const metadata = { title: "媒体库" };

export default async function LibraryPage({
  searchParams
}: {
  searchParams: Promise<{
    q?: string | string[];
    media_source?: string | string[];
    media_type?: string | string[];
    media_id?: string | string[];
  }>;
}) {
  const search = await searchParams;
  const parsed = parseMediaIdentitySearch(search);
  if (parsed.status === "valid") {
    return <LibraryDetail identity={parsed.identity} />;
  }
  if (parsed.status === "invalid") {
    return (
      <EmptyState
        icon={<LibraryBig size={25} />}
        title="页面不存在"
        description="页面地址无效。"
        action={
          <Link href="/library" className="button-secondary">
            返回媒体库
          </Link>
        }
      />
    );
  }
  const query = (firstSearchValue(search.q) ?? "").trim();
  const [entries, settings] = await Promise.all([
    getCatalogEntries({ q: query }),
    getSettings()
  ]);
  return (
    <>
      <form action="/library" className="toolbar">
        <div className="search-bar">
          <Search size={17} className="tertiary" />
          <input
            name="q"
            defaultValue={query}
            placeholder="按片名快速过滤"
            aria-label="过滤媒体库"
          />
          <button className="button-secondary" type="submit">
            过滤
          </button>
        </div>
        {query ? (
          <Link href="/library" className="button-ghost">
            清除过滤
          </Link>
        ) : null}
      </form>
      {entries.length === 0 ? (
        <EmptyState
          icon={<LibraryBig size={25} />}
          title={query ? "没有匹配的作品" : "媒体库还是空的"}
          description={
            query
              ? "换一个片名再试。"
              : "创建订阅并完成一次巡检后，已入库作品会出现在这里。"
          }
          action={
            <Link href="/discover" className="button">
              去推荐
            </Link>
          }
        />
      ) : (
        <LibraryEntries
          entries={entries.map((entry) => {
            const totalAired = entry.seasons.reduce(
              (sum, season) =>
                sum + season.airedEpisodes - season.ignoredAiredEpisodes,
              0
            );
            const coveredAired = entry.seasons.reduce(
              (sum, season) => sum + season.coveredAiredEpisodes,
              0
            );
            return {
              key: `${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`,
              href: libraryDetailHref({
                metadataSource: entry.metadataSource,
                mediaType: entry.mediaType,
                externalId: entry.externalId
              }),
              title: entry.title,
              year: entry.year,
              label: entry.directoryName,
              posterUrl: metadataImageUrlForSource(
                settings,
                entry.metadataSource,
                entry.posterPath,
                "small"
              ),
              mediaType: entry.mediaType,
              metadataSource: entry.metadataSource,
              externalId: entry.externalId,
              subscriptionActive: entry.subscriptionStatus === "active",
              progress:
                entry.mediaType === "tv"
                  ? { covered: coveredAired, aired: totalAired }
                  : undefined
            };
          })}
        />
      )}
    </>
  );
}
