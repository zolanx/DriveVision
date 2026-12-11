import Link from "next/link";
import { LibraryBig, Search } from "lucide-react";
import { getCatalogEntries } from "@/lib/catalog.server";
import { metadataImageUrlForSource } from "@/lib/metadata.server";
import { getSettings } from "@/lib/settings.server";
import { EmptyState } from "@/components/empty-state";
import { LibraryEntries } from "@/components/library-entries";

export const metadata = { title: "媒体库" };

export default async function LibraryPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q = "" } = await searchParams;
  const query = q.trim();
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
              href: `/library/${entry.mediaType}/${encodeURIComponent(
                entry.externalId
              )}?source=${encodeURIComponent(entry.metadataSource)}`,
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
