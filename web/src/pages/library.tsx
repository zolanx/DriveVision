import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams, type SetURLSearchParams } from "react-router-dom";
import { Search } from "lucide-react";
import { catalog, type CatalogEntry } from "../api";
import { ErrorBox, Loading, PageHeader, ProgressBar, StatusBadge, imageUrl } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import MediaPage from "./media";

export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const source = params.get("media_source");
  const mediaType = params.get("media_type");
  const externalId = params.get("media_id");
  if (source && mediaType && externalId) return <MediaPage />;
  return <LibraryList params={params} setParams={setParams} />;
}

function LibraryList({
  params,
  setParams
}: {
  params: URLSearchParams;
  setParams: SetURLSearchParams;
}) {
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = (value: string) => {
    setLoading(true);
    setError("");
    catalog(value)
      .then(setEntries)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(params.get("q") ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setParams(query ? { q: query } : {});
    load(query);
  };

  return (
    <section>
      <PageHeader
        title="媒体库"
        description="已订阅和已入库的作品。"
        actions={
          <Button asChild variant="primary" size="sm">
            <Link to="/discover">发现作品</Link>
          </Button>
        }
      />
      <form className="mb-4 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface p-3" onSubmit={submit}>
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input
            className="pl-9"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="按片名过滤"
            aria-label="按片名过滤"
          />
        </div>
        <Button type="submit" size="sm">过滤</Button>
        {query ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setParams({});
              load("");
            }}
          >
            清除
          </Button>
        ) : null}
      </form>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : entries.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">媒体库还是空的</h2>
          <p className="m-0 text-[13px] text-ink-muted">创建订阅并完成一次巡检后，入库作品会出现在这里。</p>
          <Button asChild variant="primary" size="sm" className="mt-2">
            <Link to="/discover">去推荐</Link>
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {entries.map((entry) => {
            const aired = entry.seasons.reduce(
              (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
              0
            );
            const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
            const percent = aired > 0 ? (covered / aired) * 100 : entry.inLibrary ? 100 : 0;
            const poster = imageUrl(entry.metadataSource, entry.posterPath, "w342");
            return (
              <Card key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`} className="overflow-hidden">
                <Link
                  to={`/library?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`}
                  className="block"
                >
                  <div className="relative aspect-[16/10] overflow-hidden bg-surface-raised">
                    {poster ? <img src={poster} alt="" className="h-full w-full object-cover" loading="lazy" /> : null}
                    <span className="absolute left-2 top-2 rounded-[4px] bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                      {entry.mediaType === "tv" ? "剧集" : "电影"}
                    </span>
                  </div>
                  <div className="space-y-1.5 p-3">
                    <strong className="line-clamp-2 block text-[13px] font-semibold leading-snug">{entry.title}</strong>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                      <span>{entry.year ?? "未知年份"}</span>
                      <StatusBadge status={entry.inLibrary ? "completed" : entry.subscriptionStatus ?? "pending"} />
                    </div>
                    <ProgressBar value={percent} className="h-1" />
                    <div className="text-[11px] text-ink-muted">
                      {entry.inLibrary ? "已入库" : "未入库"}
                      {entry.mediaType === "tv" && aired > 0 ? ` · ${covered}/${aired} 集` : ""}
                    </div>
                  </div>
                </Link>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
