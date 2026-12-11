"use client";

import Link from "next/link";
import type { MediaType } from "@drivevision/core";
import { PosterCard } from "@/components/poster-card";
import { LibraryCardMenu } from "@/components/library-card-menu";
import {
  LibraryViewToggle,
  useLibraryView
} from "@/components/library-view";

export interface LibraryEntryItem {
  key: string;
  href: string;
  title: string;
  year: number | null;
  label: string;
  posterUrl: string | null;
  mediaType: MediaType;
  metadataSource: string;
  externalId: string;
  subscriptionActive: boolean;
  progress?: { covered: number; aired: number };
}

export function LibraryEntries({ entries }: { entries: LibraryEntryItem[] }) {
  const [view, setView] = useLibraryView();

  return (
    <>
      <div className="toolbar toolbar-end">
        <LibraryViewToggle value={view} onChange={setView} />
      </div>
      {view === "grid" ? (
        <div className="content-grid">
          {entries.map((entry) => (
            <PosterCard
              key={entry.key}
              href={entry.href}
              title={entry.title}
              year={entry.year}
              label={entry.label}
              posterUrl={entry.posterUrl}
              unoptimized
              progress={entry.progress}
              menu={
                <LibraryCardMenu
                  metadataSource={entry.metadataSource}
                  externalId={entry.externalId}
                  mediaType={entry.mediaType}
                  title={entry.title}
                  hasActiveSubscription={entry.subscriptionActive}
                />
              }
            />
          ))}
        </div>
      ) : (
        <div className="table-like table-scroll library-table">
          <div className="table-row header">
            <span>作品</span>
            <span>目录</span>
            <span>年份</span>
            <span>入库进度</span>
            <span>操作</span>
          </div>
          {entries.map((entry) => (
            <div className="table-row library-row" key={entry.key}>
              <div className="library-cell">
                <Link href={entry.href} className="list-row-title library-title">
                  {entry.title}
                </Link>
                <div className="list-row-sub">
                  {entry.mediaType === "movie" ? "电影" : "电视剧"}
                </div>
              </div>
              <div className="library-directory" title={entry.label}>
                {entry.label}
              </div>
              <div className="library-year">{entry.year ?? "未知年份"}</div>
              <div className="library-progress">
                {entry.progress ? (
                  <>
                    <span className="mono">
                      {entry.progress.covered}/{entry.progress.aired}
                    </span>
                    <div className="mini-progress">
                      <span
                        style={{
                          width: `${
                            entry.progress.aired > 0
                              ? Math.min(
                                  100,
                                  (entry.progress.covered / entry.progress.aired) * 100
                                )
                              : 0
                          }%`
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <span className="tertiary">—</span>
                )}
              </div>
              <div className="library-actions">
                <LibraryCardMenu
                  metadataSource={entry.metadataSource}
                  externalId={entry.externalId}
                  mediaType={entry.mediaType}
                  title={entry.title}
                  hasActiveSubscription={entry.subscriptionActive}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
