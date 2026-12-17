import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  getDashboard,
  getHealth,
  unreadCount,
  type CatalogEntry,
  type Health
} from "../api";
import { ErrorBox, Loading, StatusBadge } from "../ui";

export default function DashboardPage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof getDashboard>> | null>(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([getHealth(), getDashboard(), unreadCount()])
      .then(([healthValue, dashboardValue, unreadValue]) => {
        setHealth(healthValue);
        setSummary(dashboardValue);
        setUnread(unreadValue.count);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Loading />;

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>概览</h1>
          <p className="muted">盘影 1.0 · 单二进制 Go 服务</p>
        </div>
        <div className="actions">
          <Link className="button" to="/inspections">
            立即巡检
          </Link>
          <Link className="button primary" to="/discover">
            发现作品
          </Link>
        </div>
      </header>
      <ErrorBox message={error} />
      <div className="grid grid-4">
        <Stat label="订阅" value={summary?.subscriptions ?? 0} hint="活跃与已完成" to="/subscriptions" />
        <Stat label="媒体库" value={summary?.mediaItems ?? 0} hint="已入库作品" to="/library" />
        <Stat label="网盘账号" value={summary?.cloudAccounts ?? 0} hint="已连接" to="/accounts" />
        <Stat label="未读通知" value={unread} hint="点击查看" to="/notifications" />
      </div>
      <div className="card">
        <div className="section-head">
          <h2>最近更新</h2>
          <Link to="/library" className="muted">
            查看全部
          </Link>
        </div>
        {summary?.recent?.length ? (
          <div className="simple-list">
            {summary.recent.map((entry) => (
              <RecentRow key={`${entry.metadataSource}-${entry.mediaType}-${entry.externalId}`} entry={entry} />
            ))}
          </div>
        ) : (
          <p className="muted">还没有订阅。先从推荐或搜索开始。</p>
        )}
      </div>
      <div className="grid grid-2">
        <div className="card">
          <h2>服务状态</h2>
          <dl className="kv">
            <dt>版本</dt>
            <dd>{health?.version}</dd>
            <dt>数据库</dt>
            <dd>{health?.dialect}</dd>
            <dt>健康检查</dt>
            <dd>{health?.ok ? <StatusBadge status="succeeded" /> : <StatusBadge status="failed" />}</dd>
          </dl>
        </div>
        <div className="card">
          <h2>快捷入口</h2>
          <div className="actions">
            <Link className="button" to="/search">
              搜索
            </Link>
            <Link className="button" to="/calendar">
              更新日历
            </Link>
            <Link className="button" to="/media-organize">
              媒体整理
            </Link>
            <Link className="button" to="/logs">
              日志
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value, hint, to }: { label: string; value: number; hint: string; to: string }) {
  return (
    <Link to={to} className="card stat stat-link">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
      <span className="muted">{hint}</span>
    </Link>
  );
}

function RecentRow({ entry }: { entry: CatalogEntry }) {
  return (
    <Link
      className="simple-row"
      to={`/library?media_source=${encodeURIComponent(entry.metadataSource)}&media_type=${entry.mediaType}&media_id=${encodeURIComponent(entry.externalId)}`}
    >
      <span>
        <strong>{entry.title}</strong>
        <span className="muted">
          {entry.mediaType === "tv" ? "剧集" : "电影"}
          {entry.year ? ` · ${entry.year}` : ""}
        </span>
      </span>
      <span className="muted">{entry.inLibrary ? "已入库" : "未入库"}</span>
    </Link>
  );
}
