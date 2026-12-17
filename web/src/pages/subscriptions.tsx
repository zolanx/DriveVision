import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  cancelSubscriptions,
  ignoreRemaining,
  listSubscriptions,
  restoreIgnored,
  type CatalogEntry
} from "../api";
import { ErrorBox, Loading, Progress } from "../ui";

export default function SubscriptionsPage() {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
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
    setMessage("");
    try {
      await action();
      setMessage(text);
      load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
    }
  };

  if (loading) return <Loading />;
  const shows = entries.filter((entry) => entry.mediaType === "tv");
  const movies = entries.filter((entry) => entry.mediaType === "movie");

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>订阅</h1>
          <p className="muted">{entries.length} 个作品正在跟踪。</p>
        </div>
        <Link className="button primary" to="/discover">
          新增订阅
        </Link>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {entries.length === 0 ? (
        <div className="card empty">
          <h2>还没有订阅</h2>
          <p className="muted">从推荐页或搜索页找到作品，选择季并设置目标账号。</p>
          <Link className="button" to="/discover">
            去推荐
          </Link>
        </div>
      ) : (
        <>
          {shows.length > 0 ? (
            <section>
              <h2 className="section-title">电视剧 <span className="section-count">{shows.length}</span></h2>
              <div className="card-grid">
                {shows.map((entry) => (
                  <SubscriptionCard
                    key={entry.externalId}
                    entry={entry}
                    onCancel={() =>
                      runAction(
                        () =>
                          cancelSubscriptions({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        "订阅已取消"
                      )
                    }
                    onIgnore={() =>
                      runAction(
                        () =>
                          ignoreRemaining({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        "已忽略剩余集数"
                      )
                    }
                    onRestore={() =>
                      runAction(
                        () =>
                          restoreIgnored({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        "已恢复忽略"
                      )
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}
          {movies.length > 0 ? (
            <section>
              <h2 className="section-title">电影 <span className="section-count">{movies.length}</span></h2>
              <div className="card-grid">
                {movies.map((entry) => (
                  <SubscriptionCard
                    key={entry.externalId}
                    entry={entry}
                    onCancel={() =>
                      runAction(
                        () =>
                          cancelSubscriptions({
                            metadataSource: entry.metadataSource,
                            externalId: entry.externalId,
                            mediaType: entry.mediaType
                          }),
                        "订阅已取消"
                      )
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}
    </section>
  );
}

function SubscriptionCard({
  entry,
  onCancel,
  onIgnore,
  onRestore
}: {
  entry: CatalogEntry;
  onCancel: () => void;
  onIgnore?: () => void;
  onRestore?: () => void;
}) {
  const total = entry.seasons.reduce(
    (sum, season) => sum + season.totalEpisodes - season.ignoredEpisodes,
    0
  );
  const aired = entry.seasons.reduce(
    (sum, season) => sum + season.airedEpisodes - season.ignoredAiredEpisodes,
    0
  );
  const covered = entry.seasons.reduce((sum, season) => sum + season.coveredAiredEpisodes, 0);
  const percent = aired > 0 ? (covered / aired) * 100 : entry.mediaType === "movie" && entry.inLibrary ? 100 : 0;
  const activeSeasons = entry.seasons.filter((season) => season.subscriptionStatus);
  const href = `/subscription?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`;
  return (
    <article className="card subscription-card">
      <div className="section-head">
        <div>
          <h2>{entry.title}</h2>
          <p className="muted">
            {entry.year ?? "未知年份"} · {entry.mediaType === "tv" ? `${activeSeasons.length} 季` : "电影"}
          </p>
        </div>
        <span className={`badge ${entry.subscriptionStatus === "active" ? "ok" : ""}`}>
          {entry.subscriptionStatus === "active" ? "生效中" : entry.subscriptionStatus === "completed" ? "已完成" : "已忽略"}
        </span>
      </div>
      <Progress value={percent} />
      <p className="muted">
        {entry.mediaType === "tv"
          ? `已覆盖 ${covered} / ${aired} 集${total ? ` · 共 ${total} 集` : ""}`
          : entry.inLibrary
            ? "已入库"
            : "等待转存"}
      </p>
      {entry.accountDistribution.length > 0 ? (
        <p className="muted">
          账号分布：{entry.accountDistribution.map((item) => `${item.accountName} ${item.episodes} 集`).join(" · ")}
        </p>
      ) : null}
      <div className="actions">
        <Link className="button" to={href}>
          详情
        </Link>
        {onIgnore && activeSeasons.length > 0 ? <button onClick={onIgnore}>忽略剩余</button> : null}
        {onRestore ? <button onClick={onRestore}>恢复忽略</button> : null}
        <button className="danger" onClick={onCancel}>
          取消订阅
        </button>
      </div>
    </article>
  );
}
