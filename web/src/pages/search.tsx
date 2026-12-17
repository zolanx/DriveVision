import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  createSubscriptions,
  getSettings,
  searchMetadata,
  type MetadataSummary
} from "../api";
import { ErrorBox, Loading, MediaCard } from "../ui";

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [source, setSource] = useState(params.get("source") ?? "tmdb");
  const [items, setItems] = useState<MetadataSummary[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [searchSources, setSearchSources] = useState<string[]>(["tmdb", "douban"]);

  useEffect(() => {
    getSettings()
      .then((settings) => setSearchSources(settings.searchMetadataSources ?? ["tmdb", "douban"]))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const initial = params.get("q");
    if (initial) {
      run(initial, params.get("source") ?? "tmdb");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (value: string, sourceValue = source) => {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const result = await searchMetadata(value, sourceValue);
      setItems(result.items ?? []);
      setParams({ q: value, source: sourceValue });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "搜索失败");
    } finally {
      setLoading(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    void run(query.trim());
  };

  const subscribeMovie = async (item: MetadataSummary) => {
    setBusy(item.externalId);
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
      <header className="page-header">
        <div>
          <h1>搜索</h1>
          <p className="muted">在 TMDB 和豆瓣中查找作品。</p>
        </div>
      </header>
      <form className="toolbar card" onSubmit={submit}>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="输入片名" />
        <select value={source} onChange={(event) => setSource(event.target.value)}>
          {searchSources.map((value) => (
            <option value={value} key={value}>
              {value === "tmdb" ? "TMDB" : value === "douban" ? "豆瓣" : value}
            </option>
          ))}
        </select>
        <button className="primary" type="submit" disabled={loading}>
          {loading ? "搜索中…" : "搜索"}
        </button>
      </form>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="card empty">
          <h2>没有结果</h2>
          <p className="muted">换一个关键词或元数据源。</p>
        </div>
      ) : (
        <div className="media-grid">
          {items.map((item) => (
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
                  <Link
                    className="button"
                    to={`/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`}
                  >
                    选季订阅
                  </Link>
                ) : (
                  <button onClick={() => subscribeMovie(item)} disabled={busy === item.externalId}>
                    {busy === item.externalId ? "订阅中…" : "订阅"}
                  </button>
                )
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
