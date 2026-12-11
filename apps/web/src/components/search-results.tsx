"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import type { MediaType } from "@drivevision/core";

export interface SearchResultItem {
  key: string;
  href: string;
  title: string;
  year: number | null;
  mediaType: MediaType;
  posterUrl: string | null;
  rating: string | null;
}

export interface SearchSourceTab {
  source: string;
  label: string;
  items: SearchResultItem[];
}

export function SearchResults({ groups }: { groups: SearchSourceTab[] }) {
  const initialSource =
    groups.find((group) => group.items.length > 0)?.source ??
    groups[0]?.source ??
    "";
  const [activeSource, setActiveSource] = useState(initialSource);
  const activeGroup =
    groups.find((group) => group.source === activeSource) ?? groups[0];

  if (!activeGroup) {
    return null;
  }

  const activeIndex = groups.indexOf(activeGroup);

  return (
    <section className="search-results">
      <div className="search-tabs" role="tablist" aria-label="搜索数据源">
        {groups.map((group, index) => {
          const active = group.source === activeGroup.source;
          return (
            <button
              key={group.source}
              id={`search-tab-${index}`}
              className={`search-tab${active ? " active" : ""}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="search-results-panel"
              onClick={() => setActiveSource(group.source)}
            >
              <span>{group.label}</span>
              <span className="search-tab-count">{group.items.length}</span>
            </button>
          );
        })}
      </div>
      <div
        className="search-results-panel"
        id="search-results-panel"
        role="tabpanel"
        aria-labelledby={`search-tab-${activeIndex}`}
      >
        {activeGroup.items.length > 0 ? (
          <div className="search-poster-grid">
            {activeGroup.items.map((item) => (
              <SearchResultCard key={item.key} item={item} />
            ))}
          </div>
        ) : (
          <p className="search-source-empty">该数据源没有匹配作品。</p>
        )}
      </div>
    </section>
  );
}

function SearchResultCard({ item }: { item: SearchResultItem }) {
  return (
    <article className="search-poster-card">
      <Link href={item.href}>
        <div className="search-poster-frame">
          {item.posterUrl ? (
            <Image
              src={item.posterUrl}
              alt=""
              fill
              sizes="(max-width: 700px) 45vw, 180px"
              unoptimized
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{item.title.slice(0, 1)}</div>
          )}
          <span className="search-poster-type">
            {item.mediaType === "movie" ? "电影" : "电视剧"}
          </span>
          {item.rating ? (
            <span
              className="search-poster-rating"
              title={`${item.rating} / 10`}
            >
              {item.rating}
            </span>
          ) : null}
        </div>
        <h2 className="search-poster-title">{item.title}</h2>
        <div className="search-poster-meta">{item.year ?? "年份未知"}</div>
      </Link>
    </article>
  );
}
