import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BookOpen, MoreVertical, RefreshCw, Settings2, Trash2 } from "lucide-react";
import {
  cancelSubscriptions,
  listSubscriptions,
  triggerInspection,
  type CatalogEntry
} from "../api";
import { ErrorBox, Loading, PageHeader, ProgressBar, StatusBadge, imageUrl } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { SubscriptionCancelDialog, type CancelableSeason } from "@/components/subscription-cancel-dialog";
import { useToast } from "@/components/ui/toast";

export default function SubscriptionsPage() {
  const toast = useToast();
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    listSubscriptions()
      .then(setEntries)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const runAction = async (action: () => Promise<unknown>, text: string) => {
    setError("");
    try {
      await action();
      toast.success(text);
      load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "操作失败");
    }
  };

  if (loading) return <Loading />;
  const shows = entries.filter((entry) => entry.mediaType === "tv");
  const movies = entries.filter((entry) => entry.mediaType === "movie");

  return (
    <section>
      <PageHeader
        title="订阅"
        description={`${entries.length} 个作品正在跟踪。`}
        actions={
          <Button asChild variant="primary" size="sm">
            <Link to="/discover">新增订阅</Link>
          </Button>
        }
      />
      <ErrorBox message={error} />
      {entries.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">还没有订阅</h2>
          <p className="m-0 text-[13px] text-ink-muted">从推荐页或搜索页找到作品，选择季并设置目标账号。</p>
          <Button asChild size="sm" className="mt-2">
            <Link to="/discover">去推荐</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-7">
          {shows.length > 0 ? (
            <section>
              <h2 className="mb-3 mt-0 text-[17px] font-semibold">
                电视剧 <span className="ml-1 font-mono text-xs font-normal text-ink-muted">{shows.length}</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {shows.map((entry) => (
                  <SubscriptionCard
                    key={entry.externalId}
                    entry={entry}
                    onCancel={(seasonNumbers) =>
                      runAction(
                        () =>
                          cancelSubscriptions({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType,
                            seasonNumbers
                          }),
                        "订阅已取消"
                      )
                    }
                    onInspect={() =>
                      runAction(
                        () =>
                          triggerInspection({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        `已启动《${entry.title}》巡检`
                      )
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}
          {movies.length > 0 ? (
            <section>
              <h2 className="mb-3 mt-0 text-[17px] font-semibold">
                电影 <span className="ml-1 font-mono text-xs font-normal text-ink-muted">{movies.length}</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {movies.map((entry) => (
                  <SubscriptionCard
                    key={entry.externalId}
                    entry={entry}
                    onInspect={() =>
                      runAction(
                        () =>
                          triggerInspection({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        `已启动《${entry.title}》巡检`
                      )
                    }
                    onCancel={(seasonNumbers) =>
                      runAction(
                        () =>
                          cancelSubscriptions({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType,
                            seasonNumbers
                          }),
                        "订阅已取消"
                      )
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </section>
  );
}

function SubscriptionCard({
  entry,
  onCancel,
  onInspect
}: {
  entry: CatalogEntry;
  onCancel: (seasonNumbers: number[]) => void;
  onInspect: () => void;
}) {
  const total = entry.seasons.reduce((sum, season) => sum + season.totalEpisodes - season.ignoredEpisodes, 0);
  const aired = entry.seasons.reduce((sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes, 0);
  const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
  const percent = aired > 0 ? (covered / aired) * 100 : entry.mediaType === "movie" && entry.inLibrary ? 100 : 0;
  const activeSeasons = entry.seasons.filter((season) => season.subscriptionStatus);
  const cancelableSeasons: CancelableSeason[] = entry.seasons.flatMap((season) =>
    season.subscriptionStatus === "active" || season.subscriptionStatus === "completed"
      ? [{ seasonNumber: season.seasonNumber, status: season.subscriptionStatus }]
      : []
  );
  const href = `/subscription?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`;
  const mediaHref = `/media?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`;
  const poster = imageUrl(entry.metadataSource, entry.posterPath, "w342");
  const [cancelOpen, setCancelOpen] = useState(false);

  return (
    <Card className="group relative flex min-w-0 flex-col gap-3 p-4 transition-colors hover:border-line-strong">
      <Link to={href} className="flex min-w-0 items-start gap-3">
        <div className="h-[76px] w-[52px] shrink-0 overflow-hidden rounded-control bg-surface-raised">
          {poster ? <img src={poster} alt="" className="h-full w-full object-cover" loading="lazy" /> : null}
        </div>
        <div className="min-w-0 flex-1 pr-7">
          <div className="flex items-center gap-2 text-[11px] text-ink-muted">
            <span>{entry.year ?? "未知年份"}</span>
            <StatusBadge status={entry.subscriptionStatus ?? "pending"} />
          </div>
          <h3 className="mb-1 mt-1 line-clamp-2 text-[14px] font-semibold leading-snug">{entry.title}</h3>
          <div className="text-[12px] text-ink-muted">
            {entry.mediaType === "tv" ? `${activeSeasons.length} 季` : "电影"} · {covered}/{aired || total} 集
          </div>
        </div>
      </Link>
      <div className="mt-auto">
        <ProgressBar value={percent} />
        <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span>
            {entry.mediaType === "tv"
              ? `已覆盖 ${covered} / ${aired} 集`
              : entry.inLibrary
                ? "已入库"
                : "等待转存"}
          </span>
          <span className="font-mono tabular-nums">{Math.round(percent)}%</span>
        </div>
      </div>
      <div className="absolute right-2 top-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`${entry.title} 更多操作`}>
              <MoreVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link to={href}>
                <Settings2 />
                订阅设置
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to={mediaHref}>
                <BookOpen />
                媒体详情
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onInspect}>
              <RefreshCw />
              立即巡检
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-danger focus:bg-danger/10 focus:text-danger"
              onSelect={() => setCancelOpen(true)}
            >
              <Trash2 />
              取消订阅
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SubscriptionCancelDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={`取消《${entry.title}》的订阅`}
        mediaType={entry.mediaType}
        seasons={cancelableSeasons}
        onConfirm={(seasonNumbers) => {
          setCancelOpen(false);
          void onCancel(seasonNumbers);
        }}
      />
    </Card>
  );
}
