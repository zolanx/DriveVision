import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search as SearchIcon } from "lucide-react";
import { createSubscriptions, getSettings, searchMetadata, type MetadataSummary } from "../api";
import { ErrorBox, Loading, MediaCard, PageHeader, SuccessBox } from "../ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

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
    if (initial) void run(initial, params.get("source") ?? "tmdb");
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
    setError("");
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
      <PageHeader title="搜索" description="在 TMDB 和豆瓣中查找作品。" />
      <form className="mb-5 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface p-3" onSubmit={submit}>
        <div className="relative min-w-[220px] flex-1">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input
            className="pl-9"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入片名"
            aria-label="搜索关键词"
          />
        </div>
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger className="w-[116px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {searchSources.map((value) => (
              <SelectItem value={value} key={value}>
                {value === "tmdb" ? "TMDB" : value === "douban" ? "豆瓣" : value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="primary" type="submit" disabled={loading}>
          {loading ? "搜索中…" : "搜索"}
        </Button>
      </form>
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="flex min-h-40 flex-col items-start justify-center gap-1 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">没有结果</h2>
          <p className="m-0 text-[13px] text-ink-muted">换一个关键词或元数据源。</p>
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
                  <Button asChild size="sm" className="w-full">
                    <Link to={`/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`}>
                      选季订阅
                    </Link>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="w-full"
                    onClick={() => subscribeMovie(item)}
                    disabled={busy === item.externalId}
                  >
                    {busy === item.externalId ? "订阅中…" : "订阅"}
                  </Button>
                )
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
