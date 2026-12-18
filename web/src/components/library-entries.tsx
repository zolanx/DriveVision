import { Link } from "react-router-dom";
import { PosterCard } from "@/components/poster-card";
import { LibraryCardMenu } from "@/components/library-card-menu";
import {
  LibraryViewToggle,
  useLibraryView
} from "@/components/library-view";
import type { MediaType } from "@/lib/media-routes";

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
  progress?: { covered: number; total: number };
}

export function LibraryEntries({
  entries,
  onDeleted
}: {
  entries: LibraryEntryItem[];
  onDeleted?: () => void;
}) {
  const [view, setView] = useLibraryView();

  return (
    <>
      <div className="mb-3 flex justify-end">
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
              progress={entry.progress}
              menu={
                <LibraryCardMenu
                  metadataSource={entry.metadataSource}
                  externalId={entry.externalId}
                  mediaType={entry.mediaType}
                  title={entry.title}
                  hasActiveSubscription={entry.subscriptionActive}
                  onDeleted={onDeleted}
                />
              }
            />
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-panel border border-line bg-surface">
          <div className="library-table-row is-header">
            <span>作品</span>
            <span>目录</span>
            <span>年份</span>
            <span>入库进度</span>
            <span>操作</span>
          </div>
          {entries.map((entry) => (
            <div className="library-table-row library-row" key={entry.key}>
              <div className="library-cell">
                <Link to={entry.href} className="library-title text-body font-medium">
                  {entry.title}
                </Link>
                <div className="mt-0.5 text-meta text-ink-muted">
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
                    <span className="font-mono">
                      {entry.progress.covered}/{entry.progress.total}
                    </span>
                    <div className="mini-progress">
                      <span
                        style={{
                          width: `${
                            entry.progress.total > 0
                              ? Math.min(
                                  100,
                                  (entry.progress.covered / entry.progress.total) * 100
                                )
                              : 0
                          }%`
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <span className="text-ink-muted">—</span>
                )}
              </div>
              <div className="library-actions">
                <LibraryCardMenu
                  metadataSource={entry.metadataSource}
                  externalId={entry.externalId}
                  mediaType={entry.mediaType}
                  title={entry.title}
                  hasActiveSubscription={entry.subscriptionActive}
                  onDeleted={onDeleted}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
