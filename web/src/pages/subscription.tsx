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
import { ErrorBox, Loading, StatusBadge, imageUrl } from "../ui";

export default function SubscriptionPage() {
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
  const [message, setMessage] = useState("");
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
      setError(caught instanceof Error ? caught.message : "读取季集失败");
    }
  };

  const save = async () => {
    if (!detail) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      if (mediaType === "movie") {
        const active = entry?.subscriptionStatus === "active" || entry?.subscriptionStatus === "completed";
        if (active) {
          await cancelSubscriptions({ metadataSource: source, externalId, mediaType });
          setMessage("已取消订阅");
        } else {
          await createSubscriptions({
            metadataSource: source,
            externalId,
            mediaType,
            seasonNumbers: [0],
            targetCloudAccountId: target ? Number(target) : null
          });
          setMessage("已订阅");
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
        setMessage("订阅状态已更新");
      }
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const quick = async (action: "ignore" | "restore" | "cancel") => {
    setError("");
    try {
      if (action === "ignore") {
        await ignoreRemaining({ metadataSource: source, externalId, mediaType });
      } else if (action === "restore") {
        await restoreIgnored({ metadataSource: source, externalId, mediaType });
      } else {
        await cancelSubscriptions({ metadataSource: source, externalId, mediaType });
      }
      await load();
      setMessage("操作完成");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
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
      <header className="page-header">
        <div>
          <Link className="muted" to="/subscriptions">
            ← 返回订阅
          </Link>
          <h1>{detail.title}</h1>
          <p className="muted">
            {detail.originalTitle}
            {detail.year ? ` · ${detail.year}` : ""} · {mediaType === "tv" ? "剧集" : "电影"}
          </p>
        </div>
        <div className="actions">
          <Link
            className="button"
            to={`/media?media_source=${source}&media_type=${mediaType}&media_id=${externalId}`}
          >
            作品详情
          </Link>
          <button className="primary" onClick={save} disabled={saving}>
            {saving ? "保存中…" : "保存订阅"}
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      <div className="detail-hero card">
        {detail.posterPath ? <img src={imageUrl(source, detail.posterPath, "w342")} alt={detail.title} /> : null}
        <div className="detail-body">
          <p>{detail.overview || "暂无简介。"}</p>
          <dl className="kv">
            <dt>状态</dt>
            <dd>{detail.status || "-"}</dd>
            <dt>类型</dt>
            <dd>{detail.genres.map((genre) => genre.name).join(" / ") || "-"}</dd>
            <dt>评分</dt>
            <dd>{detail.voteAverage ? detail.voteAverage.toFixed(1) : "-"}</dd>
            {detail.runtime ? (
              <>
                <dt>时长</dt>
                <dd>{detail.runtime} 分钟</dd>
              </>
            ) : null}
          </dl>
          <div className="progress-row">
            <span>覆盖进度 {Math.round(progress)}%</span>
          </div>
          {entry ? (
            <p className="muted">
              {entry.inLibrary ? "已入库" : "未入库"} · {entry.accountDistribution.length} 个账号有文件
            </p>
          ) : null}
        </div>
      </div>
      <div className="card">
        <h2>目标账号</h2>
        <select value={target} onChange={(event) => setTarget(event.target.value)}>
          <option value="">自动选择</option>
          {accounts.map((account) => (
            <option value={account.id} key={account.id}>
              {account.displayName}
            </option>
          ))}
        </select>
        <p className="muted">仅对新建订阅生效；修改后会同步到所有季。</p>
      </div>
      {mediaType === "tv" ? (
        <div className="card">
          <div className="section-head">
            <h2>季</h2>
            <button onClick={() => quick("ignore")}>忽略剩余</button>
          </div>
          <div className="season-list">
            {(detail.seasons ?? []).map((season) => {
              const current = entry?.seasons.find((item) => item.seasonNumber === season.seasonNumber);
              return (
                <div className="season-row" key={season.seasonNumber}>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={Boolean(selected[season.seasonNumber])}
                      onChange={(event) =>
                        setSelected((value) => ({ ...value, [season.seasonNumber]: event.target.checked }))
                      }
                    />
                    第 {season.seasonNumber} 季
                  </label>
                  <span className="muted">
                    {season.episodeCount} 集
                    {current?.subscriptionStatus ? ` · ${current.subscriptionStatus}` : ""}
                    {current ? ` · 覆盖 ${current.coveredAiredEpisodes}/${current.airedEpisodes}` : ""}
                  </span>
                  <button className="link-button" onClick={() => loadSeason(season.seasonNumber)}>
                    查看集
                  </button>
                  {episodes[season.seasonNumber] ? (
                    <div className="episode-list">
                      {episodes[season.seasonNumber].map((episode) => (
                        <span key={episode.episodeNumber} className="episode-chip">
                          E{episode.episodeNumber} {episode.title}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="actions">
            <button onClick={() => quick("restore")}>恢复忽略</button>
            <button className="danger" onClick={() => quick("cancel")}>
              取消全部
            </button>
          </div>
        </div>
      ) : (
        <div className="card">
          <h2>电影订阅</h2>
          <p className="muted">
            当前状态：{entry?.subscriptionStatus ? <StatusBadge status={entry.subscriptionStatus} /> : "未订阅"}
          </p>
          <p className="muted">保存按钮会创建或取消电影订阅。</p>
        </div>
      )}
    </section>
  );
}
