import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { useSearchParams } from "react-router-dom";
import {
  LoaderCircle,
  RotateCcw,
  Search as SearchIcon,
  SlidersHorizontal
} from "lucide-react";
import {
  exploreMetadata,
  exploreOptions,
  exploreSources,
  imageUrl,
  mediaStatusBatch,
  type ExploreFilter,
  type ExploreFilters,
  type ExploreOptions,
  type ExploreSource,
  type MediaStatus,
  type MetadataSummary
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  SearchResultCard,
  statusKey,
  type SearchResultItem
} from "@/components/search-result-card";
import { mediaDetailHref, type MediaIdentity } from "@/lib/media-routes";
import {
  buildExploreParams,
  exploreFiltersKey,
  loadExploreSession,
  normalizeExploreFilters,
  parseExploreFilters,
  sameExploreFilters,
  saveExploreSession
} from "@/lib/explore-session";
import {
  usePageActive,
  usePageScrollRef
} from "@/lib/page-lifecycle";

interface InitialExploreState {
  activeSource: string;
  filtersBySource: Record<string, ExploreFilters>;
}

function readInitialExploreState(params: URLSearchParams): InitialExploreState {
  const session = loadExploreSession();
  const filters = parseExploreFilters(params);
  const urlSource = (params.get("source") ?? "").trim();
  const hasExplicitFilters = Object.keys(filters).length > 0;
  const source =
    urlSource ||
    (!hasExplicitFilters && session.activeSource) ||
    "tmdb";
  const filtersBySource = { ...session.filtersBySource };
  if (hasExplicitFilters) {
    filtersBySource[source] = filters;
  } else if (!filtersBySource[source]) {
    filtersBySource[source] = {};
  }
  return { activeSource: source, filtersBySource };
}

export default function ExplorePage() {
  const [params, setParams] = useSearchParams();
  const initialRef = useRef<InitialExploreState | null>(null);
  if (!initialRef.current) {
    initialRef.current = readInitialExploreState(params);
  }
  const initial = initialRef.current;
  const [activeSource, setActiveSource] = useState(initial.activeSource);
  const [filtersBySource, setFiltersBySource] = useState(
    initial.filtersBySource
  );
  const [visitedSources, setVisitedSources] = useState<string[]>([
    initial.activeSource
  ]);
  const [sources, setSources] = useState<ExploreSource[]>([]);
  const [sourcesError, setSourcesError] = useState("");
  const activeSourceRef = useRef(initial.activeSource);
  const defaultSourceRef = useRef("tmdb");
  const filtersRef = useRef(initial.filtersBySource);
  const optionsRef = useRef<Record<string, ExploreOptions>>({});
  const lastWrittenRef = useRef(params.toString());
  const setParamsRef = useRef(setParams);
  setParamsRef.current = setParams;
  const pageActive = usePageActive();
  const scrollRef = usePageScrollRef();
  const scrollBySource = useRef<Record<string, number>>({});
  const currentSearch = params.toString();

  const commitFilters = useCallback(
    (source: string, next: ExploreFilters, options?: ExploreOptions) => {
      if (options) optionsRef.current[source] = options;
      const nextMap = { ...filtersRef.current, [source]: next };
      filtersRef.current = nextMap;
      setFiltersBySource(nextMap);
      if (source !== activeSourceRef.current) return;
      const nextParams = buildExploreParams(
        source,
        next,
        optionsRef.current[source],
        defaultSourceRef.current
      );
      const nextSearch = nextParams.toString();
      if (nextSearch === lastWrittenRef.current) return;
      lastWrittenRef.current = nextSearch;
      setParamsRef.current(nextParams, { replace: true });
    },
    []
  );

  const handleOptionsLoaded = useCallback(
    (source: string, options: ExploreOptions) => {
      optionsRef.current[source] = options;
    },
    []
  );

  const selectSource = useCallback(
    (source: string) => {
      if (source === activeSourceRef.current) return;
      let nextMap = filtersRef.current;
      if (!Object.prototype.hasOwnProperty.call(nextMap, source)) {
        nextMap = { ...nextMap, [source]: {} };
        filtersRef.current = nextMap;
        setFiltersBySource(nextMap);
      }
      activeSourceRef.current = source;
      setActiveSource(source);
      setVisitedSources((current) =>
        current.includes(source) ? current : [...current, source]
      );
      const nextParams = buildExploreParams(
        source,
        nextMap[source] ?? {},
        optionsRef.current[source],
        defaultSourceRef.current
      );
      const nextSearch = nextParams.toString();
      if (nextSearch === lastWrittenRef.current) return;
      lastWrittenRef.current = nextSearch;
      setParamsRef.current(nextParams, { replace: true });
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    exploreSources()
      .then((result) => {
        if (cancelled) return;
        const available = result.sources ?? [];
        setSources(available);
        setSourcesError("");
        const fallback =
          result.defaultSource ||
          available[0]?.id ||
          "tmdb";
        defaultSourceRef.current = fallback;
        const ids = new Set(available.map((source) => source.id));
        if (!ids.has(activeSourceRef.current)) {
          selectSource(fallback);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setSourcesError(
            caught instanceof Error ? caught.message : "元数据源加载失败"
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectSource]);

  useEffect(() => {
    if (sources.length === 0) return;
    const ids = new Set(sources.map((source) => source.id));
    setVisitedSources((current) => {
      const filtered = current.filter((source) => ids.has(source));
      return filtered.length ? filtered : [activeSourceRef.current];
    });
  }, [sources]);

  useEffect(() => {
    if (currentSearch === lastWrittenRef.current) return;
    lastWrittenRef.current = currentSearch;
    const nextParams = new URLSearchParams(currentSearch);
    const source =
      (nextParams.get("source") ?? "").trim() || defaultSourceRef.current;
    const parsed = parseExploreFilters(nextParams);
    const nextMap = { ...filtersRef.current, [source]: parsed };
    filtersRef.current = nextMap;
    setFiltersBySource(nextMap);
    activeSourceRef.current = source;
    setActiveSource(source);
    setVisitedSources((current) =>
      current.includes(source) ? current : [...current, source]
    );
  }, [currentSearch]);

  useEffect(() => {
    saveExploreSession({
      version: 1,
      activeSource,
      filtersBySource
    });
  }, [activeSource, filtersBySource]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !pageActive) return;
    const handleScroll = () => {
      scrollBySource.current[activeSource] = container.scrollTop;
    };
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [activeSource, pageActive, scrollRef]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || !pageActive) return;
    container.scrollTop = scrollBySource.current[activeSource] ?? 0;
  }, [activeSource, pageActive, scrollRef]);

  const sourceLabel =
    sources.find((source) => source.id === activeSource)?.label ??
    (activeSource === "tmdb" ? "TMDB" : activeSource);

  return (
    <section className="explore-page">
      <ErrorBox message={sourcesError} />
      {sources.length > 0 ? (
        <nav className="explore-source-tabs" aria-label="探索来源">
          {sources.map((source) => {
            const selected = source.id === activeSource;
            return (
              <button
                key={source.id}
                type="button"
                className={`explore-source-tab${selected ? " is-active" : ""}`}
                aria-pressed={selected}
                onClick={() => selectSource(source.id)}
              >
                {source.label}
              </button>
            );
          })}
        </nav>
      ) : null}

      {visitedSources.map((source) => (
        <div
          key={source}
          hidden={source !== activeSource}
          className="explore-source-panel"
          data-source={source}
        >
          <ExploreSourcePanel
            source={source}
            label={source === activeSource ? sourceLabel : source}
            filters={filtersBySource[source] ?? {}}
            onFiltersChange={commitFilters}
            onOptionsLoaded={handleOptionsLoaded}
          />
        </div>
      ))}
    </section>
  );
}

function ExploreSourcePanel({
  source,
  label,
  filters,
  onFiltersChange,
  onOptionsLoaded
}: {
  source: string;
  label: string;
  filters: ExploreFilters;
  onFiltersChange: (
    source: string,
    filters: ExploreFilters,
    options?: ExploreOptions
  ) => void;
  onOptionsLoaded: (source: string, options: ExploreOptions) => void;
}) {
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const optionsRef = useRef<ExploreOptions | null>(null);
  const rawMediaType = (filters.mediaType?.[0] ?? "").trim().toLowerCase();
  const mediaType = rawMediaType === "tv" ? "tv" : "movie";
  const loadedKey = `${source}:${mediaType}`;
  const [options, setOptions] = useState<ExploreOptions | null>(null);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState("");
  const [loadedFor, setLoadedFor] = useState("");
  const [items, setItems] = useState<SearchResultItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [totalResults, setTotalResults] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const requestToken = useRef(0);
  const optionsReady = options !== null && loadedFor === loadedKey;
  const filtersKey = exploreFiltersKey(filters);

  useEffect(() => {
    let cancelled = false;
    setOptions(null);
    optionsRef.current = null;
    setOptionsLoading(true);
    setOptionsError("");
    setLoadedFor("");
    void exploreOptions(source, { mediaType: [mediaType] })
      .then((result) => {
        if (cancelled) return;
        optionsRef.current = result;
        setOptions(result);
        onOptionsLoaded(source, result);
        const normalized = normalizeExploreFilters(result, filtersRef.current);
        if (!sameExploreFilters(normalized, filtersRef.current)) {
          onFiltersChange(source, normalized, result);
        }
        setLoadedFor(`${source}:${mediaType}`);
      })
      .catch((caught) => {
        if (!cancelled) {
          setOptionsError(
            caught instanceof Error ? caught.message : "筛选条件加载失败"
          );
        }
      })
      .finally(() => {
        if (!cancelled) setOptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, mediaType, onFiltersChange, onOptionsLoaded]);

  useEffect(() => {
    const token = ++requestToken.current;
    if (!optionsReady) {
      setItems([]);
      setLoading(true);
      setLoadingMore(false);
      return;
    }
    const currentOptions = optionsRef.current;
    const exploreQuery = buildExploreParams(
      source,
      filters,
      currentOptions ?? undefined,
      "",
      true
    ).toString();
    setLoading(true);
    setLoadingMore(false);
    setError("");
    setItems([]);
    setPage(1);
    setTotalPages(0);
    setTotalResults(0);
    void exploreMetadata(filters, source, 1)
      .then(async (result) => {
        const nextItems = await enrichItems(result.items ?? [], exploreQuery);
        if (token !== requestToken.current) return;
        setItems(nextItems);
        setPage(result.page);
        setTotalPages(result.totalPages);
        setTotalResults(result.totalResults);
      })
      .catch((caught) => {
        if (token !== requestToken.current) return;
        setError(caught instanceof Error ? caught.message : "探索结果加载失败");
      })
      .finally(() => {
        if (token === requestToken.current) setLoading(false);
      });
  }, [source, filtersKey, optionsReady]);

  async function refreshStatuses() {
    if (!items.length) return;
    try {
      const statuses = await mediaStatusBatch(
        items.map((item) => ({
          metadataSource: item.metadataSource,
          mediaType: item.mediaType,
          externalId: item.externalId
        }))
      );
      const statusMap = new Map(
        statuses.map((status) => [statusKey(status.identity), status])
      );
      setItems((current) =>
        current.map((item) => {
          const status = statusMap.get(
            statusKey({
              metadataSource: item.metadataSource,
              mediaType: item.mediaType,
              externalId: item.externalId
            })
          );
          if (!status) return item;
          return {
            ...item,
            subscribed: status.subscribed,
            fullyIngested: status.fullyIngested,
            subscribedSeasons: status.subscribedSeasons
          };
        })
      );
    } catch {
      // Keep the current card states when the status refresh fails.
    }
  }

  async function loadMore() {
    if (!optionsReady || loadingMore || loading || page >= totalPages) return;
    const token = requestToken.current;
    const exploreQuery = buildExploreParams(
      source,
      filters,
      optionsRef.current ?? undefined,
      "",
      true
    ).toString();
    setLoadingMore(true);
    setError("");
    try {
      const result = await exploreMetadata(filters, source, page + 1);
      const nextItems = await enrichItems(result.items ?? [], exploreQuery);
      if (token !== requestToken.current) return;
      setItems((current) => mergeItems(current, nextItems));
      setPage(result.page);
      setTotalPages(result.totalPages);
      setTotalResults(result.totalResults);
    } catch (caught) {
      if (token === requestToken.current) {
        setError(caught instanceof Error ? caught.message : "更多结果加载失败");
      }
    } finally {
      if (token === requestToken.current) setLoadingMore(false);
    }
  }

  return (
    <>
      <ErrorBox message={optionsError} />
      {options ? (
        <ExploreFilterPanel
          options={options}
          filters={filters}
          onChange={(next) => onFiltersChange(source, next, options)}
          onReset={() =>
            onFiltersChange(
              source,
              normalizeExploreFilters(options, options.defaults),
              options
            )
          }
        />
      ) : optionsLoading ? (
        <Loading />
      ) : null}

      {optionsReady ? (
        <>
          <ErrorBox message={error} />
          {loading ? (
            <Loading />
          ) : error && items.length === 0 ? null : items.length === 0 ? (
            <EmptyState
              icon={<SearchIcon size={25} />}
              title="没有符合条件的作品"
              description={`放宽${label}的筛选条件后再试。`}
            />
          ) : (
            <>
              <div className="explore-results-head">
                <div>
                  <h2>探索结果</h2>
                  <span>共 {totalResults.toLocaleString()} 部</span>
                </div>
              </div>
              <div className="search-poster-grid">
                {items.map((item) => (
                  <SearchResultCard
                    key={item.key}
                    item={item}
                    onChanged={() => void refreshStatuses()}
                  />
                ))}
              </div>
              {page < totalPages ? (
                <div className="explore-load-more">
                  <Button
                    type="button"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore ? <LoaderCircle className="animate-spin" /> : null}
                    {loadingMore ? "加载中…" : "加载更多"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </>
  );
}

function ExploreFilterPanel({
  options,
  filters,
  onChange,
  onReset
}: {
  options: ExploreOptions;
  filters: ExploreFilters;
  onChange: (filters: ExploreFilters) => void;
  onReset: () => void;
}) {
  const filtersKey = exploreFiltersKey(filters);
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    numberDrafts(options, filters)
  );

  useEffect(() => {
    setDrafts(numberDrafts(options, filters));
  }, [filtersKey, options]);

  function currentValues(group: ExploreFilter) {
    return filters[group.key] ?? options.defaults[group.key] ?? [];
  }

  function selectOption(group: ExploreFilter, value: string) {
    const current = currentValues(group);
    if (group.type === "multi") {
      const next = current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value];
      onChange({ ...filters, [group.key]: next });
      return;
    }
    if (group.required && current[0] === value) return;
    const next = {
      ...filters,
      [group.key]: current[0] === value ? [] : [value]
    };
    if (group.key === "mediaType") next.genres = [];
    onChange(next);
  }

  function commitNumber(group: ExploreFilter, raw: string) {
    const normalized = normalizeExploreFilters(options, {
      ...filters,
      [group.key]: [raw]
    });
    const nextValue = normalized[group.key] ?? [];
    setDrafts((current) => ({
      ...current,
      [group.key]: nextValue[0] ?? ""
    }));
    onChange({ ...filters, [group.key]: nextValue });
  }

  return (
    <section className="explore-filters" aria-label="探索筛选">
      <div className="explore-filters-head">
        <div>
          <SlidersHorizontal size={15} aria-hidden="true" />
          <h2>筛选条件</h2>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          <RotateCcw />
          重置
        </Button>
      </div>
      {options.filters.map((group) => {
        const current = currentValues(group);
        if (group.type === "range") {
          const min = group.min ?? 0;
          const max = group.max ?? 10;
          const step = group.step ?? 0.5;
          const draft = Number(drafts[group.key] ?? current[0] ?? min);
          const value = Number.isFinite(draft) ? draft : min;
          return (
            <FilterRow key={group.key} label={group.label}>
              <div className="explore-rating-controls">
                <button
                  type="button"
                  className={`explore-rating-all${Number(current[0]) <= min ? " is-active" : ""}`}
                  onClick={() => {
                    setDrafts((existing) => ({
                      ...existing,
                      [group.key]: String(min)
                    }));
                    onChange({ ...filters, [group.key]: [String(min)] });
                  }}
                >
                  ★ 全部
                </button>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={value}
                  aria-label={group.label}
                  onChange={(event) =>
                    setDrafts((existing) => ({
                      ...existing,
                      [group.key]: event.target.value
                    }))
                  }
                  onPointerUp={(event) =>
                    commitNumber(group, event.currentTarget.value)
                  }
                  onKeyUp={(event) =>
                    commitNumber(group, event.currentTarget.value)
                  }
                  onBlur={(event) =>
                    commitNumber(group, event.currentTarget.value)
                  }
                />
                <span className="explore-rating-value">
                  {value > min ? `≥ ${value}` : "不限"}
                </span>
              </div>
            </FilterRow>
          );
        }
        if (group.type === "number") {
          const fallback = options.defaults[group.key]?.[0] ?? String(group.min ?? "");
          return (
            <FilterRow key={group.key} label={group.label}>
              <div className="explore-rating-controls">
                <label className="explore-votes">
                  {group.prefix ?? "≥"}
                  <input
                    type="number"
                    min={group.min}
                    max={group.max}
                    step={group.step ?? 1}
                    inputMode="numeric"
                    value={drafts[group.key] ?? current[0] ?? fallback}
                    aria-label={group.label}
                    onChange={(event) =>
                      setDrafts((existing) => ({
                        ...existing,
                        [group.key]: event.target.value
                      }))
                    }
                    onBlur={(event) =>
                      commitNumber(group, event.currentTarget.value)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                  />
                </label>
              </div>
            </FilterRow>
          );
        }
        return (
          <FilterRow key={group.key} label={group.label}>
            {group.allLabel ? (
              <FilterChip
                active={current.length === 0}
                onClick={() => onChange({ ...filters, [group.key]: [] })}
              >
                {group.allLabel}
              </FilterChip>
            ) : null}
            {(group.options ?? []).map((option) => (
              <FilterChip
                key={option.value}
                active={current.includes(option.value)}
                onClick={() => selectOption(group, option.value)}
              >
                {option.label}
              </FilterChip>
            ))}
          </FilterRow>
        );
      })}
    </section>
  );
}

function numberDrafts(options: ExploreOptions, filters: ExploreFilters) {
  const drafts: Record<string, string> = {};
  for (const group of options.filters) {
    if (group.type !== "range" && group.type !== "number") continue;
    drafts[group.key] =
      filters[group.key]?.[0] ??
      options.defaults[group.key]?.[0] ??
      String(group.min ?? "");
  }
  return drafts;
}

function FilterRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="explore-filter-row">
      <span className="explore-filter-label">{label}</span>
      <div className="explore-chip-list">{children}</div>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`explore-chip${active ? " is-active" : ""}`}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

async function enrichItems(
  items: MetadataSummary[],
  exploreQuery: string
): Promise<SearchResultItem[]> {
  let statusMap = new Map<string, MediaStatus>();
  if (items.length > 0) {
    try {
      const statuses = await mediaStatusBatch(
        items.map((item) => ({
          metadataSource: item.source,
          mediaType: item.mediaType,
          externalId: item.externalId
        }))
      );
      statusMap = new Map(
        statuses.map((status) => [statusKey(status.identity), status])
      );
    } catch {
      statusMap = new Map();
    }
  }
  return items.map((item): SearchResultItem => {
    const identity: MediaIdentity = {
      metadataSource: item.source,
      mediaType: item.mediaType,
      externalId: item.externalId
    };
    const status = statusMap.get(statusKey(identity));
    let href = mediaDetailHref(identity, { from: "explore" });
    if (exploreQuery) href += `&explore=${encodeURIComponent(exploreQuery)}`;
    return {
      key: `${item.source}-${item.mediaType}-${item.externalId}`,
      identity,
      href,
      title: item.title,
      year: item.year,
      mediaType: item.mediaType,
      posterUrl: imageUrl(item.source, item.posterPath, "small"),
      rating: item.voteAverage > 0 ? item.voteAverage.toFixed(1) : null,
      metadataSource: item.source,
      externalId: item.externalId,
      subscribed: status?.subscribed ?? false,
      fullyIngested: status?.fullyIngested ?? false,
      subscribedSeasons: status?.subscribedSeasons ?? [],
      canSubscribe: true
    };
  });
}

function mergeItems(current: SearchResultItem[], incoming: SearchResultItem[]) {
  const items = new Map(current.map((item) => [item.key, item]));
  for (const item of incoming) items.set(item.key, item);
  return [...items.values()];
}
