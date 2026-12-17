import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams, type SetURLSearchParams } from "react-router-dom";
import { catalog, type CatalogEntry } from "../api";
import { ErrorBox, Loading, Progress, imageUrl } from "../ui";
import MediaPage from "./media";

export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const source = params.get("media_source");
  const mediaType = params.get("media_type");
  const externalId = params.get("media_id");
  if (source && mediaType && externalId) {
    return <MediaPage />;
  }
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
      <header className="page-header">
        <div>
          <h1>媒体库</h1>
          <p className="muted">已订阅和已入库的作品。</p>
        </div>
        <Link className="button primary" to="/discover">
          发现作品
        </Link>
      </header>
      <form className="toolbar card" onSubmit={submit}>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="按片名过滤"
        />
        <button type="submit">过滤</button>
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setParams({});
              load("");
            }}
          >
            清除
          </button>
        ) : null}
      </form>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : entries.length === 0 ? (
        <div className="card empty">
          <h2>媒体库还是空的</h2>
          <p className="muted">创建订阅并完成一次巡检后，入库作品会出现在这里。</p>
          <Link className="button primary" to="/discover">
            去推荐
          </Link>
        </div>
      ) : (
        <div className="library-grid">
          {entries.map((entry) => {
            const aired = entry.seasons.reduce(
              (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
              0
            );
            const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
            const percent = aired > 0 ? (covered / aired) * 100 : entry.inLibrary ? 100 : 0;
            return (
              <Link
                className="library-card card"
                key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`}
                to={`/library?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`}
              >
                <div className="poster">
                  {entry.posterPath ? (
                    <img src={imageUrl(entry.metadataSource, entry.posterPath, "w342")} alt={entry.title} loading="lazy" />
                  ) : (
                    <span>{entry.title.slice(0, 1)}</span>
                  )}
                </div>
                <div className="library-card-body">
                  <strong>{entry.title}</strong>
                  <span className="muted">
                    {entry.mediaType === "tv" ? "剧集" : "电影"}
                    {entry.year ? ` · ${entry.year}` : ""}
                  </span>
                  <span className="muted">{entry.directoryName}</span>
                  <Progress value={percent} />
                  <span className="muted">
                    {entry.inLibrary ? "已入库" : "未入库"}
                    {entry.mediaType === "tv" && aired > 0 ? ` · ${covered}/${aired} 集` : ""}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
