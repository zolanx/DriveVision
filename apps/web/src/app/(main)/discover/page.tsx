import Image from "next/image";
import Link from "next/link";
import { Compass, Play, Sparkles } from "lucide-react";
import {
  AppError,
  mediaTypeLabel,
  type MetadataDiscoverGroup
} from "@drivevision/core";
import { errorDetails } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import {
  createMetadataRuntime,
  metadataImageUrl,
  type MetadataRuntime
} from "@/lib/metadata.server";
import { PosterRow } from "@/components/poster-row";
import { EmptyState } from "@/components/empty-state";

export const metadata = { title: "推荐" };

export default async function DiscoverPage() {
  let groups: MetadataDiscoverGroup[];
  let runtime: MetadataRuntime;
  try {
    const settings = await getSettings();
    runtime = createMetadataRuntime(settings);
    if (!runtime.client.discoverAll) {
      throw new AppError(
        "PROVIDER_NOT_SUPPORTED",
        `${runtime.manifest.name}暂不支持推荐页。`
      );
    }
    groups = await runtime.client.discoverAll();
  } catch (error) {
    console.error("Discover page failed to load metadata", errorDetails(error));
    return (
      <>
        <EmptyState
          icon={<Compass size={25} />}
          title="影视资料暂时不可用"
          description="请稍后重新加载。"
          action={
            <Link href="/discover" className="button-secondary">
              重新加载
            </Link>
          }
        />
      </>
    );
  }

  const hero = groups[0]?.items.find((item) => item.backdropPath) ?? groups[0]?.items[0];
  const heroBackdropUrl = hero
    ? metadataImageUrl(runtime, hero.backdropPath, "original")
    : null;

  return (
    <>
      {hero ? (
        <section className="hero">
          <div className="hero-image">
            {heroBackdropUrl ? (
              <Image
                src={heroBackdropUrl}
                alt=""
                fill
                priority
                sizes="1200px"
                unoptimized
                referrerPolicy="no-referrer"
              />
            ) : null}
          </div>
          <div className="hero-content">
            <span className="feature-label">
              <Sparkles size={12} aria-hidden="true" />
              本周焦点
            </span>
            <h1>{hero.title}</h1>
            <p>{hero.overview || "暂无简介。"}</p>
            <div className="hero-actions">
              <Link href={`/search?q=${encodeURIComponent(hero.title)}`} className="button">
                <Play size={15} fill="currentColor" />
                查找并订阅
              </Link>
              <Link
                href={mediaHref(hero)}
                className="button-secondary"
              >
                查看详情
              </Link>
            </div>
          </div>
        </section>
      ) : null}
      {groups.map((group) => {
        const items = group.items.map((item) => ({
          id: `${item.source}:${item.externalId}`,
          mediaType: item.mediaType,
          title: item.title,
          year: item.year,
          posterUrl: metadataImageUrl(runtime, item.posterPath, "small"),
          label: mediaTypeLabel(item.mediaType, item.genreIds)
        }));
        return (
          <PosterRow
            key={group.key}
            title={group.title}
            unoptimized
            items={items}
          />
        );
      })}
    </>
  );
}

function mediaHref(item: MetadataDiscoverGroup["items"][number]): string {
  const query = new URLSearchParams({
    source: item.source,
    from: "discover"
  });
  return `/media/${item.mediaType}/${encodeURIComponent(item.externalId)}?${query}`;
}
