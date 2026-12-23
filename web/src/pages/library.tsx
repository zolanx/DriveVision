import { FormEvent, useEffect, useState } from "react";
import {
  Link,
  useSearchParams,
  type SetURLSearchParams
} from "react-router-dom";
import { FolderInput, LibraryBig, Search } from "lucide-react";
import { catalog, imageUrl, type CatalogEntry } from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LibraryImportDialog } from "@/components/library-import-dialog";
import { LibraryEntries } from "@/components/library-entries";
import {
  libraryDetailHref,
  parseMediaIdentity
} from "@/lib/media-routes";
import { summarizeLibraryProgress } from "@/lib/media-status";
import { LibraryDetail } from "./library-detail";

export default function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const parsed = parseMediaIdentity(params);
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
          <Button asChild>
            <Link to="/library">返回媒体库</Link>
          </Button>
        }
      />
    );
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
  const urlQuery = params.get("q") ?? "";
  const [query, setQuery] = useState(urlQuery);
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [importOpen, setImportOpen] = useState(false);

  async function load(value: string) {
    setLoading(true);
    setError("");
    try {
      setEntries(await catalog(value));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setQuery(urlQuery);
    void load(urlQuery);
  }, [urlQuery]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const nextQuery = query.trim();
    setParams(nextQuery ? { q: nextQuery } : {});
    if (nextQuery === urlQuery) {
      void load(nextQuery);
    }
  }

  function clear() {
    setQuery("");
    setParams({});
    if (!urlQuery) {
      void load("");
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={submit}
        >
          <div className="flex h-9 min-w-[220px] max-w-[440px] flex-1 items-center gap-2 rounded-control border border-line bg-surface-inset px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
            <Search className="size-4 shrink-0 text-ink-muted" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="按片名快速过滤"
              aria-label="过滤媒体库"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted/70"
            />
            <Button type="submit" size="sm" className="h-7 px-2.5">
              过滤
            </Button>
          </div>
          {query ? (
            <Button type="button" variant="ghost" size="sm" onClick={clear}>
              清除过滤
            </Button>
          ) : null}
        </form>
        <Button type="button" variant="primary" onClick={() => setImportOpen(true)}>
          <FolderInput className="size-4" />
          从现有文件导入
        </Button>
      </div>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<LibraryBig size={25} />}
          title={urlQuery ? "没有匹配的作品" : "媒体库还是空的"}
          description={
            urlQuery
              ? "换一个片名再试。"
              : "创建订阅并完成一次巡检后，已入库作品会出现在这里。"
          }
          action={
            <Button asChild variant="primary">
              <Link to="/discover">去推荐</Link>
            </Button>
          }
        />
      ) : (
        <LibraryEntries
          entries={entries.map((entry) => {
            const identity = {
              metadataSource: entry.metadataSource,
              mediaType: entry.mediaType,
              externalId: entry.externalId
            };
            return {
              key: `${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`,
              href: libraryDetailHref(identity),
              title: entry.title,
              year: entry.year,
              label: entry.directoryName || entry.directoryPath,
              posterUrl: imageUrl(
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
                  ? summarizeLibraryProgress(entry.seasons)
                  : undefined
            };
          })}
          onDeleted={() => void load(urlQuery)}
        />
      )}
      <LibraryImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </>
  );
}
