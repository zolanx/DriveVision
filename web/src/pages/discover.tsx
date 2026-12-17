import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight, Play, RefreshCw, Sparkles } from "lucide-react";
import { createSubscriptions, discover, type DiscoverGroup, type MetadataSummary } from "../api";
import { ErrorBox, Loading, MediaCard, PageHeader, SuccessBox, imageUrl } from "../ui";
import { Button } from "@/components/ui/button";

export default function DiscoverPage() {
  const [groups, setGroups] = useState<DiscoverGroup[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = () => {
    setLoading(true);
    setError("");
    discover("tmdb")
      .then((result) => setGroups(result.groups ?? []))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const hero = groups[0]?.items.find((item) => item.backdropPath) ?? groups[0]?.items[0];

  const subscribeMovie = async (item: MetadataSummary) => {
    setBusy(`${item.source}-${item.externalId}`);
    setError("");
    setMessage("");
    try {
      await createSubscriptions({
        metadataSource: item.source,
        externalId: item.externalId,
        mediaType: "movie",
        seasonNumbers: [0]
      });
      setMessage(`已订阅《${item.title}》`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "订阅失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <section>
      <PageHeader
        title="推荐"
        description="来自 TMDB 的热门电影与剧集。"
        actions={
          <>
            <Button asChild variant="default" size="sm">
              <Link to="/search">搜索</Link>
            </Button>
            <Button variant="default" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={loading ? "spinner" : ""} />
              刷新
            </Button>
          </>
        }
      />
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      {loading ? (
        <Loading />
      ) : groups.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">暂无推荐</h2>
          <p className="m-0 text-[13px] text-ink-muted">请先在设置中配置 TMDB API Key，或直接使用搜索。</p>
          <Button asChild variant="primary" size="sm" className="mt-2">
            <Link to="/settings">去设置</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-7">
          {hero ? (
            <section className="hero">
              <div className="hero-image">
                {hero.backdropPath ? (
                  <img
                    src={imageUrl(hero.source, hero.backdropPath, "original")}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                ) : null}
              </div>
              <div className="hero-content">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide">
                  <Sparkles className="size-3" aria-hidden="true" />
                  本周焦点
                </span>
                <h1>{hero.title}</h1>
                <p>{hero.overview || "暂无简介。"}</p>
                <div className="hero-actions">
                  <Button asChild variant="primary" size="sm">
                    <Link to={`/search?q=${encodeURIComponent(hero.title)}`}>
                      <Play className="size-3.5" fill="currentColor" />
                      查找并订阅
                    </Link>
                  </Button>
                  <Button asChild size="sm" className="border-white/30 bg-white/10 text-white hover:bg-white/20">
                    <Link to={heroHref(hero)}>查看详情</Link>
                  </Button>
                </div>
              </div>
            </section>
          ) : null}
          {groups.map((group) => (
            <PosterRow key={group.key} group={group} busy={busy} onSubscribe={subscribeMovie} />
          ))}
        </div>
      )}
    </section>
  );
}

function heroHref(item: MetadataSummary) {
  const query = new URLSearchParams({
    media_source: item.source,
    media_type: item.mediaType,
    media_id: item.externalId
  });
  return `${item.mediaType === "tv" ? "/subscription" : "/media"}?${query.toString()}`;
}

function PosterRow({
  group,
  busy,
  onSubscribe
}: {
  group: DiscoverGroup;
  busy: string;
  onSubscribe: (item: MetadataSummary) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const syncScrollState = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setCanScrollLeft(track.scrollLeft > 8);
    setCanScrollRight(track.scrollLeft + track.clientWidth < track.scrollWidth - 8);
  }, []);

  useEffect(() => {
    syncScrollState();
    const track = trackRef.current;
    if (!track) return;
    track.addEventListener("scroll", syncScrollState, { passive: true });
    window.addEventListener("resize", syncScrollState);
    return () => {
      track.removeEventListener("scroll", syncScrollState);
      window.removeEventListener("resize", syncScrollState);
    };
  }, [syncScrollState, group.items.length]);

  const scrollBy = (direction: -1 | 1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({
      left: direction * Math.max(240, track.clientWidth * 0.8),
      behavior: "smooth"
    });
  };

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="m-0 text-[17px] font-semibold">{group.title}</h2>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${group.title} 向左滚动`}
            disabled={!canScrollLeft}
            onClick={() => scrollBy(-1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${group.title} 向右滚动`}
            disabled={!canScrollRight}
            onClick={() => scrollBy(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <div className="poster-strip" ref={trackRef}>
        {group.items.slice(0, 24).map((item) => (
          <MediaCard
            key={`${item.source}-${item.mediaType}-${item.externalId}`}
            item={item}
            href={
              item.mediaType === "tv"
                ? `/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`
                : `/media?media_source=${item.source}&media_type=${item.mediaType}&media_id=${item.externalId}`
            }
            action={
              item.mediaType === "tv" ? (
                <Button asChild size="sm" className="w-full">
                  <Link to={`/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`}>
                    选季
                  </Link>
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="w-full"
                  onClick={() => onSubscribe(item)}
                  disabled={busy === `${item.source}-${item.externalId}`}
                >
                  {busy === `${item.source}-${item.externalId}` ? "订阅中…" : "订阅"}
                </Button>
              )
            }
          />
        ))}
      </div>
    </section>
  );
}
