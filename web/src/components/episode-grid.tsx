import type { EpisodeState, SubscriptionSeason } from "@/api";
import { cn } from "@/lib/utils";

export const EPISODE_STATE_LABELS: Record<EpisodeState["state"], string> = {
  covered: "已入库",
  missing: "已播未入库",
  unaired: "未播出",
  ignored: "已忽略",
  ahead: "超前入库"
};

export function EpisodeLegend({ includeIgnored = true }: { includeIgnored?: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-2 text-meta text-ink-muted">
      <LegendItem label="已入库" className="bg-success" />
      <LegendItem label="已播未入库" className="bg-danger" />
      <LegendItem label="未播出" className="bg-ink-muted" />
      {includeIgnored ? (
        <LegendItem label="已忽略" className="border border-ink-muted bg-transparent" />
      ) : null}
      <LegendItem label="超前入库" className="bg-warning" />
    </div>
  );
}

function LegendItem({ label, className }: { label: string; className: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={cn("size-1.5 rounded-full", className)} aria-hidden="true" />
      {label}
    </span>
  );
}

export function EpisodeGrid({
  episodes,
  includeIgnored = true,
  seasonSummaries = [],
  emptyText = "暂无剧集数据，首次巡检时会自动获取剧集信息。"
}: {
  episodes: EpisodeState[];
  includeIgnored?: boolean;
  seasonSummaries?: SubscriptionSeason[];
  emptyText?: string;
}) {
  const visible = includeIgnored
    ? episodes
    : episodes.filter((episode) => episode.state !== "ignored");
  const seasons = [...new Set(visible.map((episode) => episode.seasonNumber))].sort(
    (left, right) => left - right
  );

  if (seasons.length === 0) {
    return <p className="m-0 text-body text-ink-muted">{emptyText}</p>;
  }

  return (
    <div>
      {seasons.map((seasonNumber, index) => {
        const seasonEpisodes = visible
          .filter((episode) => episode.seasonNumber === seasonNumber)
          .sort((left, right) => left.episodeNumber - right.episodeNumber);
        const summary = seasonSummaries.find(
          (season) => season.seasonNumber === seasonNumber
        );
        const covered = seasonEpisodes.filter(
          (episode) => episode.state === "covered" || episode.state === "ahead"
        ).length;
        const ignored = seasonEpisodes.filter(
          (episode) => episode.state === "ignored"
        ).length;
        const summaryText = summary
          ? `${summary.coveredAiredEpisodes}/${Math.max(0, summary.airedEpisodes - summary.ignoredAiredEpisodes)} 已入库 · ${Math.max(0, summary.totalEpisodes - summary.ignoredEpisodes)} 集`
          : `${covered}/${seasonEpisodes.length} 已入库${ignored > 0 ? ` · ${ignored} 集已忽略` : ""}`;

        return (
          <div
            key={seasonNumber}
            className={cn(index > 0 && "mt-4")}
          >
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h3 className="m-0 text-[15px] font-medium">第 {seasonNumber} 季</h3>
              <span className="font-mono text-meta tabular-nums text-ink-muted">
                {summaryText}
              </span>
            </div>
            <div className="episode-grid">
              {seasonEpisodes.map((episode) => {
                const status = EPISODE_STATE_LABELS[episode.state] ?? episode.state;
                return (
                  <div
                    key={`${episode.seasonNumber}-${episode.episodeNumber}`}
                    className={cn(
                      "grid h-[30px] place-items-center rounded-chip border font-mono text-meta tabular-nums",
                      episode.state === "covered" &&
                        "border-success-line bg-success-soft text-success",
                      episode.state === "missing" &&
                        "border-danger-line bg-danger-soft text-danger",
                      episode.state === "ahead" &&
                        "border-warning-line bg-warning-soft text-warning",
                      episode.state === "ignored" &&
                        "border-dashed border-line-strong bg-transparent text-ink-muted line-through",
                      episode.state === "unaired" &&
                        "border-line bg-surface-hover text-ink-muted"
                    )}
                    title={`${episode.title} · ${status}${
                      episode.accountName ? ` · ${episode.accountName}` : ""
                    }`}
                  >
                    {episode.episodeNumber}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
