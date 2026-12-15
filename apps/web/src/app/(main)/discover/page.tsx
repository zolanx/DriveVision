import Image from "next/image";
import Link from "next/link";
import { Compass, Play, Sparkles } from "lucide-react";
import {
  AppError,
  mediaTypeLabel,
  metadataProviderRegistry,
  type MetadataDiscoverGroup
} from "@drivevision/core";
import { errorDetails } from "@/lib/logger.server";
import { getSettings, type AppSettings } from "@/lib/settings.server";
import {
  createMetadataRuntime,
  isMetadataProviderNotConfigured,
  metadataImageUrl,
  type MetadataRuntime
} from "@/lib/metadata.server";
import { mediaDetailHref } from "@/lib/media-routes";
import { PosterRow } from "@/components/poster-row";
import { EmptyState } from "@/components/empty-state";

export const metadata = { title: "推荐" };

interface DiscoverSection {
  key: string;
  title: string;
  items: MetadataDiscoverGroup["items"];
  runtime: MetadataRuntime;
}

interface DiscoverFailure {
  name: string;
  message: string;
}

interface DiscoverResult {
  sections: DiscoverSection[];
  failures: DiscoverFailure[];
}

export default async function DiscoverPage() {
  let result: DiscoverResult;
  try {
    const settings = await getSettings();
    result = await loadDiscoverSections(settings);
  } catch (error) {
    console.error("Discover page failed to load metadata", errorDetails(error));
    result = {
      sections: [],
      failures: [{ name: "元数据源", message: failureMessage(error) }]
    };
  }

  if (result.sections.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Compass size={25} />}
          title="影视资料暂时不可用"
          description={describeFailures(result.failures)}
          action={
            <Link href="/discover" className="button-secondary">
              重新加载
            </Link>
          }
        />
      </>
    );
  }

  const heroSection = result.sections[0]!;
  const hero =
    heroSection.items.find((item) => item.backdropPath) ??
    heroSection.items[0];
  const heroBackdropUrl = hero
    ? metadataImageUrl(heroSection.runtime, hero.backdropPath, "original")
    : null;

  return (
    <>
      {result.failures.length > 0 ? (
        <p className="toolbar-note">
          {result.failures
            .map((failure) => `${failure.name}：${failure.message}`)
            .join("，")}
          已显示其他数据源推荐。
        </p>
      ) : null}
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
      {result.sections.map((section) => {
        const items = section.items.map((item) => ({
          id: `${item.source}:${item.externalId}`,
          mediaType: item.mediaType,
          title: item.title,
          year: item.year,
          posterUrl: metadataImageUrl(
            section.runtime,
            item.posterPath,
            "small"
          ),
          label: mediaTypeLabel(item.mediaType, item.genreIds)
        }));
        return (
          <PosterRow
            key={section.key}
            title={section.title}
            unoptimized
            items={items}
          />
        );
      })}
    </>
  );
}

async function loadDiscoverSections(
  settings: AppSettings
): Promise<DiscoverResult> {
  const failures: DiscoverFailure[] = [];
  const sources = [
    settings.defaultMetadataSource,
    ...settings.metadataProviderIds.filter(
      (source) => source !== settings.defaultMetadataSource
    )
  ];

  for (const source of sources) {
    const providerName =
      metadataProviderRegistry.get(source)?.manifest.name ?? source;

    let runtime: MetadataRuntime;
    try {
      runtime = createMetadataRuntime(settings, source);
    } catch (error) {
      if (isMetadataProviderNotConfigured(error)) {
        continue;
      }
      failures.push({
        name: providerName,
        message: failureMessage(error)
      });
      console.error(
        `Discover provider ${source} failed to initialize`,
        errorDetails(error)
      );
      continue;
    }
    if (!runtime.client.discoverAll) {
      continue;
    }

    try {
      const groups = await runtime.client.discoverAll();
      const sections = groups
        .filter((group) => group.items.length > 0)
        .map((group) => ({
          key: `${runtime.source}:${group.key}`,
          title: group.title,
          items: group.items,
          runtime
        }));
      if (sections.length > 0) {
        return { sections, failures };
      }
      failures.push({
        name: runtime.manifest.name,
        message: "没有返回推荐内容。"
      });
    } catch (error) {
      if (isMetadataProviderNotConfigured(error)) {
        continue;
      }
      const message = failureMessage(error);
      failures.push({ name: runtime.manifest.name, message });
      console.error(
        `Discover provider ${source} failed`,
        errorDetails(error)
      );
    }
  }

  return { sections: [], failures };
}

function describeFailures(failures: DiscoverFailure[]): string {
  if (failures.length === 0) {
    return "当前没有可用的元数据源，请检查插件配置后重新加载。";
  }
  return `${failures
    .map((failure) => `${failure.name}：${failure.message}`)
    .join("；")} 请检查容器网络与插件配置后重新加载。`;
}

function failureMessage(error: unknown): string {
  return error instanceof AppError
    ? error.message
    : error instanceof Error && error.message
      ? error.message
      : "请求失败。";
}

function mediaHref(item: MetadataDiscoverGroup["items"][number]): string {
  return mediaDetailHref(
    {
      metadataSource: item.source,
      mediaType: item.mediaType,
      externalId: item.externalId
    },
    { from: "discover" }
  );
}
