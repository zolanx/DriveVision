import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { LoaderCircle, RotateCcw, Search as SearchIcon, SlidersHorizontal } from "lucide-react";
import {
  exploreMetadata,
  exploreOptions,
  imageUrl,
  mediaStatusBatch,
  type ExploreFilters,
  type ExploreOptions,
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

const DEFAULT_FILTERS: ExploreFilters = {
  mediaType: "movie",
  sort: "popularity.desc",
  genres: [],
  language: "",
  minRating: 0,
  minVotes: 10
};

const SORT_VALUES = new Set([
  "popularity.desc",
  "popularity.asc",
  "releaseDate.desc",
  "releaseDate.asc",
  "rating.desc",
  "rating.asc"
]);

export default function ExplorePage() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  const filtersKey = filtersToKey(filters);
  const currentQuery = params.toString();
  const [options, setOptions] = useState<ExploreOptions | null>(null);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState("");
  const [items, setItems] = useState<SearchResultItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [totalResults, setTotalResults] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [ratingDraft, setRatingDraft] = useState(filters.minRating);
  const [votesDraft, setVotesDraft] = useState(String(filters.minVotes));
  const requestToken = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setOptions(null);
    setOptionsLoading(true);
    setOptionsError("");
    void exploreOptions("tmdb", filters.mediaType)
      .then((result) => {
        if (!cancelled) setOptions(result);
      })
      .catch((caught) => {
        if (!cancelled) {
          setOptionsError(caught instanceof Error ? caught.message : "筛选条件加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) setOptionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filters.mediaType]);

  useEffect(() => {
    const token = ++requestToken.current;
    setLoading(true);
    setLoadingMore(false);
    setError("");
    setItems([]);
    setPage(1);
    setTotalPages(0);
    setTotalResults(0);
    void exploreMetadata(filters, "tmdb", 1)
      .then(async (result) => {
        const nextItems = await enrichItems(result.items ?? [], currentQuery);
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
  }, [filtersKey]);

  useEffect(() => {
    setRatingDraft(filters.minRating);
    setVotesDraft(String(filters.minVotes));
  }, [filters.minRating, filters.minVotes]);

  function updateFilters(patch: Partial<ExploreFilters>) {
    const next = { ...filters, ...patch };
    if (patch.mediaType && patch.mediaType !== filters.mediaType) {
      next.genres = [];
    }
    setParams(writeFilters(next));
  }

  function toggleGenre(id: number) {
    const genres = filters.genres.includes(id)
      ? filters.genres.filter((genre) => genre !== id)
      : [...filters.genres, id].sort((left, right) => left - right);
    updateFilters({ genres });
  }

  function commitRating() {
    const value = Math.min(10, Math.max(0, ratingDraft));
    if (value !== filters.minRating) updateFilters({ minRating: value });
  }

  function commitVotes() {
    const parsed = Number(votesDraft);
    const value = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
    if (value !== filters.minVotes) updateFilters({ minVotes: value });
  }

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
    if (loadingMore || loading || page >= totalPages) return;
    const token = requestToken.current;
    setLoadingMore(true);
    setError("");
    try {
      const result = await exploreMetadata(filters, "tmdb", page + 1);
      const nextItems = await enrichItems(result.items ?? [], currentQuery);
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
    <section className="explore-page">
      <header className="explore-header">
        <div>
          <h1>探索</h1>
          <p>按类型、热度、评分、风格和语言查找 TMDB 作品。</p>
        </div>
      </header>

      <ErrorBox message={optionsError === error ? "" : optionsError} />
      {options ? (
        <ExploreFilterPanel
          options={options}
          filters={filters}
          ratingDraft={ratingDraft}
          votesDraft={votesDraft}
          onMediaTypeChange={(mediaType) => updateFilters({ mediaType })}
          onSortChange={(sort) => updateFilters({ sort })}
          onGenreToggle={toggleGenre}
          onLanguageChange={(language) => updateFilters({ language })}
          onRatingDraftChange={setRatingDraft}
          onRatingCommit={commitRating}
          onRatingAll={() => updateFilters({ minRating: 0 })}
          onVotesDraftChange={setVotesDraft}
          onVotesCommit={commitVotes}
          onReset={() => setParams(new URLSearchParams())}
        />
      ) : optionsLoading && !loading ? (
        <Loading />
      ) : null}

      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : error && items.length === 0 ? null : items.length === 0 ? (
        <EmptyState
          icon={<SearchIcon size={25} />}
          title="没有符合条件的作品"
          description="放宽评分、语言或风格条件后再试。"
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
    </section>
  );
}

function ExploreFilterPanel({
  options,
  filters,
  ratingDraft,
  votesDraft,
  onMediaTypeChange,
  onSortChange,
  onGenreToggle,
  onLanguageChange,
  onRatingDraftChange,
  onRatingCommit,
  onRatingAll,
  onVotesDraftChange,
  onVotesCommit,
  onReset
}: {
  options: ExploreOptions;
  filters: ExploreFilters;
  ratingDraft: number;
  votesDraft: string;
  onMediaTypeChange: (value: "movie" | "tv") => void;
  onSortChange: (value: string) => void;
  onGenreToggle: (id: number) => void;
  onLanguageChange: (value: string) => void;
  onRatingDraftChange: (value: number) => void;
  onRatingCommit: () => void;
  onRatingAll: () => void;
  onVotesDraftChange: (value: string) => void;
  onVotesCommit: () => void;
  onReset: () => void;
}) {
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
      <FilterRow label="类型">
        {options.mediaTypes.map((option) => (
          <FilterChip
            key={option.value}
            active={filters.mediaType === option.value}
            onClick={() => onMediaTypeChange(option.value as "movie" | "tv")}
          >
            {option.label}
          </FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="排序">
        {options.sorts.map((option) => (
          <FilterChip
            key={option.value}
            active={filters.sort === option.value}
            onClick={() => onSortChange(option.value)}
          >
            {option.label}
          </FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="风格">
        {options.genres.map((genre) => (
          <FilterChip
            key={genre.id}
            active={filters.genres.includes(genre.id)}
            onClick={() => onGenreToggle(genre.id)}
          >
            {genre.name}
          </FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="语言">
        <FilterChip active={!filters.language} onClick={() => onLanguageChange("")}>
          全部
        </FilterChip>
        {options.languages.map((option) => (
          <FilterChip
            key={option.value}
            active={filters.language === option.value}
            onClick={() => onLanguageChange(option.value)}
          >
            {option.label}
          </FilterChip>
        ))}
      </FilterRow>
      <FilterRow label="评分">
        <div className="explore-rating-controls">
          <button
            type="button"
            className={`explore-rating-all${filters.minRating === 0 ? " is-active" : ""}`}
            onClick={onRatingAll}
          >
            ★ 全部
          </button>
          <input
            type="range"
            min={0}
            max={10}
            step={0.5}
            value={ratingDraft}
            aria-label="最低评分"
            onChange={(event) => onRatingDraftChange(Number(event.target.value))}
            onPointerUp={onRatingCommit}
            onKeyUp={onRatingCommit}
            onBlur={onRatingCommit}
          />
          <span className="explore-rating-value">
            {ratingDraft > 0 ? `≥ ${ratingDraft.toFixed(1)}` : "不限"}
          </span>
          <label className="explore-votes">
            人数 ≥
            <input
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={votesDraft}
              aria-label="最低评价人数"
              onChange={(event) => onVotesDraftChange(event.target.value)}
              onBlur={onVotesCommit}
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
    </section>
  );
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

function readFilters(params: URLSearchParams): ExploreFilters {
  const mediaType = params.get("mediaType") === "tv" ? "tv" : "movie";
  const rawSort = params.get("sort") ?? "";
  const sort = SORT_VALUES.has(rawSort) ? rawSort : DEFAULT_FILTERS.sort;
  const genres = [
    ...new Set(
      (params.get("genres") ?? "")
        .split(",")
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isInteger(value) && value > 0)
    )
  ]
    .sort((left, right) => left - right)
    .slice(0, 20);
  const rawLanguage = (params.get("language") ?? "").trim().toLowerCase();
  const language = /^[a-z]{2}$/.test(rawLanguage) ? rawLanguage : "";
  const rawRating = Number(params.get("minRating"));
  const minRating =
    Number.isFinite(rawRating) && rawRating >= 0 && rawRating <= 10
      ? rawRating
      : DEFAULT_FILTERS.minRating;
  const rawVotes = params.get("minVotes");
  const parsedVotes = rawVotes === null ? DEFAULT_FILTERS.minVotes : Number(rawVotes);
  const minVotes =
    Number.isFinite(parsedVotes) && parsedVotes >= 0
      ? Math.floor(parsedVotes)
      : DEFAULT_FILTERS.minVotes;
  return { mediaType, sort, genres, language, minRating, minVotes };
}

function writeFilters(filters: ExploreFilters) {
  const params = new URLSearchParams();
  if (filters.mediaType !== DEFAULT_FILTERS.mediaType) {
    params.set("mediaType", filters.mediaType);
  }
  if (filters.sort !== DEFAULT_FILTERS.sort) params.set("sort", filters.sort);
  if (filters.genres.length) params.set("genres", filters.genres.join(","));
  if (filters.language) params.set("language", filters.language);
  if (filters.minRating > 0) params.set("minRating", String(filters.minRating));
  if (filters.minVotes !== DEFAULT_FILTERS.minVotes) {
    params.set("minVotes", String(filters.minVotes));
  }
  return params;
}

function filtersToKey(filters: ExploreFilters) {
  return [
    filters.mediaType,
    filters.sort,
    filters.genres.join(","),
    filters.language,
    filters.minRating,
    filters.minVotes
  ].join("|");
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
