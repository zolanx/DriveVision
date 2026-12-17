import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  cancelSubscriptions,
  catalogEntry,
  createSubscriptions,
  ignoreRemaining,
  listCloudAccounts,
  metadataDetail,
  metadataSeason,
  restoreIgnored,
  updateSubscriptionTarget,
  type CatalogEntry,
  type CloudAccount,
  type MetadataDetail,
  type MetadataEpisode
} from "../api";
import { ErrorBox, Loading, PageHeader, ProgressBar, StatusBadge, imageUrl } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";

export default function SubscriptionPage() {
  const toast = useToast();
  const [params] = useSearchParams();
  const source = params.get("media_source") ?? "";
  const mediaType = (params.get("media_type") ?? "tv") as "movie" | "tv";
  const externalId = params.get("media_id") ?? "";
  const [detail, setDetail] = useState<MetadataDetail | null>(null);
  const [entry, setEntry] = useState<CatalogEntry | null>(null);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [target, setTarget] = useState<string>("");
  const [episodes, setEpisodes] = useState<Record<number, MetadataEpisode[]>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    if (!source || !externalId) {
      setError("页面地址无效。");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [detailValue, entryValue, accountValue] = await Promise.all([
        metadataDetail(source, mediaType, externalId),
        catalogEntry(source, mediaType, externalId),
        listCloudAccounts()
      ]);
      setDetail(detailValue);
      setEntry(entryValue);
      setAccounts(accountValue.filter((account) => account.status === "connected"));
      const initial: Record<number, boolean> = {};
      for (const season of detailValue.seasons ?? []) {
        const current = entryValue.seasons.find((item) => item.seasonNumber === season.seasonNumber);
        initial[season.seasonNumber] = Boolean(current?.subscriptionStatus);
      }
      setSelected(initial);
      const firstTarget = entryValue.seasons.find((season) => season.targetAccountId)?.targetAccountId;
      setTarget(firstTarget ? String(firstTarget) : "");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, mediaType, externalId]);

  const loadSeason = async (seasonNumber: number) => {
    if (episodes[seasonNumber]) return;
    try {
      const result = await metadataSeason(source, externalId, seasonNumber);
      setEpisodes((current) => ({ ...current, [seasonNumber]: result.episodes ?? [] }));
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "读取季集失败");
    }
  };

  const save = async () => {
    if (!detail) return;
    setSaving(true);
    setError("");
    try {
      if (mediaType === "movie") {
        const active = entry?.subscriptionStatus === "active" || entry?.subscriptionStatus === "completed";
        if (active) {
          await cancelSubscriptions({ metadataSource: source, externalId, mediaType });
          toast.success("已取消订阅");
        } else {
          await createSubscriptions({
            metadataSource: source,
            externalId,
            mediaType,
            seasonNumbers: [0],
            targetCloudAccountId: target ? Number(target) : null
          });
          toast.success("已订阅");
        }
      } else {
        const seasons = Object.entries(selected).map(([seasonNumber, subscribed]) => ({
          seasonNumber: Number(seasonNumber),
          subscribed
        }));
        await createSubscriptions({ metadataSource: source, externalId, mediaType, seasons });
        if (target) {
          await updateSubscriptionTarget({
            metadataSource: source,
            externalId,
            mediaType,
            targetCloudAccountId: Number(target)
          });
        }
        toast.success("订阅状态已更新");
      }
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const quick = async (action: "ignore" | "restore" | "cancel") => {
    setError("");
    try {
      if (action === "ignore") await ignoreRemaining({ metadataSource: source, externalId, mediaType });
      else if (action === "restore") await restoreIgnored({ metadataSource: source, externalId, mediaType });
      else await cancelSubscriptions({ metadataSource: source, externalId, mediaType });
      await load();
      toast.success("操作完成");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "操作失败");
    }
  };

  const progress = useMemo(() => {
    const seasons = entry?.seasons ?? [];
    const aired = seasons.reduce((sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes, 0);
    const covered = seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
    return aired > 0 ? Math.min(100, (covered / aired) * 100) : 0;
  }, [entry]);

  if (loading) return <Loading />;
  if (!detail) return <ErrorBox message={error || "作品不存在。"} />;

  return (
    <section>
      <Link className="mb-2 inline-block text-xs text-ink-muted hover:text-ink" to="/subscriptions">
        ← 返回订阅
      </Link>
      <PageHeader
        title={detail.title}
        description={`${detail.originalTitle}${detail.year ? ` · ${detail.year}` : ""} · ${mediaType === "tv" ? "剧集" : "电影"}`}
        actions={
          <>
            <Button asChild size="sm">
              <Link to={`/media?media_source=${source}&media_type=${mediaType}&media_id=${externalId}`}>
                作品详情
              </Link>
            </Button>
            <Button variant="primary" size="sm" onClick={save} disabled={saving}>
              {saving ? "保存中…" : "保存订阅"}
            </Button>
          </>
        }
      />
      <ErrorBox message={error} />
      <Card className="mb-4 flex flex-col gap-5 p-5 sm:flex-row">
        {detail.posterPath ? (
          <img
            src={imageUrl(source, detail.posterPath, "w342")}
            alt={detail.title}
            className="h-[180px] w-[120px] shrink-0 rounded-panel object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1 space-y-3">
          <p className="m-0 text-[13px] leading-relaxed text-ink-secondary">{detail.overview || "暂无简介。"}</p>
          <dl className="m-0 grid grid-cols-[72px_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-ink-muted">状态</dt>
            <dd className="m-0">{detail.status || "-"}</dd>
            <dt className="text-ink-muted">类型</dt>
            <dd className="m-0">{detail.genres.map((genre) => genre.name).join(" / ") || "-"}</dd>
            <dt className="text-ink-muted">评分</dt>
            <dd className="m-0 font-mono tabular-nums">{detail.voteAverage ? detail.voteAverage.toFixed(1) : "-"}</dd>
            {detail.runtime ? (
              <>
                <dt className="text-ink-muted">时长</dt>
                <dd className="m-0">{detail.runtime} 分钟</dd>
              </>
            ) : null}
          </dl>
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-ink-muted">
              <span>覆盖进度</span>
              <span className="font-mono tabular-nums">{Math.round(progress)}%</span>
            </div>
            <ProgressBar value={progress} />
          </div>
          {entry ? (
            <p className="m-0 text-xs text-ink-muted">
              {entry.inLibrary ? "已入库" : "未入库"} · {entry.accountDistribution.length} 个账号有文件
            </p>
          ) : null}
        </div>
      </Card>
      <Card className="mb-4 p-4">
        <h2 className="mb-3 mt-0 text-[15px] font-semibold">目标账号</h2>
        <Select value={target || "auto"} onValueChange={(value) => setTarget(value === "auto" ? "" : value)}>
          <SelectTrigger className="max-w-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">自动选择</SelectItem>
            {accounts.map((account) => (
              <SelectItem value={String(account.id)} key={account.id}>
                {account.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="mb-0 mt-2 text-xs text-ink-muted">仅对新建订阅生效；修改后会同步到所有季。</p>
      </Card>
      {mediaType === "tv" ? (
        <Card className="p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="m-0 text-[15px] font-semibold">季</h2>
            <Button size="sm" variant="ghost" onClick={() => quick("ignore")}>
              忽略剩余
            </Button>
          </div>
          <div className="space-y-2">
            {(detail.seasons ?? []).map((season) => {
              const current = entry?.seasons.find((item) => item.seasonNumber === season.seasonNumber);
              return (
                <div className="rounded-panel border border-line bg-surface-inset p-3" key={season.seasonNumber}>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-[13px] font-medium">
                      <Checkbox
                        checked={Boolean(selected[season.seasonNumber])}
                        onCheckedChange={(checked) =>
                          setSelected((value) => ({ ...value, [season.seasonNumber]: checked === true }))
                        }
                      />
                      第 {season.seasonNumber} 季
                    </label>
                    <span className="text-xs text-ink-muted">
                      {season.episodeCount} 集
                      {current?.subscriptionStatus ? ` · ${current.subscriptionStatus}` : ""}
                      {current ? ` · 覆盖 ${current.coveredAiredEpisodes}/${current.airedEpisodes}` : ""}
                    </span>
                    <Button variant="link" size="sm" className="ml-auto" onClick={() => loadSeason(season.seasonNumber)}>
                      查看集
                    </Button>
                  </div>
                  {episodes[season.seasonNumber] ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {episodes[season.seasonNumber].map((episode) => (
                        <span
                          key={episode.episodeNumber}
                          className="rounded-[4px] border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-muted"
                        >
                          E{episode.episodeNumber} {episode.title}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => quick("restore")}>
              恢复忽略
            </Button>
            <Button size="sm" variant="danger" onClick={() => quick("cancel")}>
              取消全部
            </Button>
          </div>
        </Card>
      ) : (
        <Card className="p-4">
          <h2 className="mb-2 mt-0 text-[15px] font-semibold">电影订阅</h2>
          <p className="m-0 text-[13px] text-ink-muted">
            当前状态：{entry?.subscriptionStatus ? <StatusBadge status={entry.subscriptionStatus} /> : "未订阅"}
          </p>
          <p className="mb-0 mt-2 text-xs text-ink-muted">保存按钮会创建或取消电影订阅。</p>
        </Card>
      )}
    </section>
  );
}
