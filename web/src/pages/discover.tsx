import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  createSubscriptions,
  discover,
  type DiscoverGroup,
  type MetadataSummary
} from "../api";
import { ErrorBox, Loading, MediaCard } from "../ui";

export default function DiscoverPage() {
  const [groups, setGroups] = useState<DiscoverGroup[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = () => {
    setLoading(true);
    setError("");
    discover("tmdb")
      .then((result) => setGroups(result.groups ?? []))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const subscribeMovie = async (item: MetadataSummary) => {
    setBusy(`${item.source}-${item.externalId}`);
    setError("");
    setMessage("");
    try {
      await createSubscriptions({
        metadataSource: item.source,
        externalId: item.externalId,
        mediaType: "movie",
        seasonNumbers: [0]
      });
      setMessage(`已订阅《${item.title}》`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "订阅失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>推荐</h1>
          <p className="muted">来自 TMDB 的热门电影与剧集。</p>
        </div>
        <div className="actions">
          <Link className="button" to="/search">
            搜索
          </Link>
          <button onClick={load} disabled={loading}>
            刷新
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : groups.length === 0 ? (
        <div className="card empty">
          <h2>暂无推荐</h2>
          <p className="muted">请先在设置中配置 TMDB API Key，或直接使用搜索。</p>
          <Link className="button primary" to="/settings">
            去设置
          </Link>
        </div>
      ) : (
        groups.map((group) => (
          <section className="card" key={group.key}>
            <h2>{group.title}</h2>
            <div className="media-grid">
              {group.items.slice(0, 24).map((item) => (
                <MediaCard
                  key={`${item.source}-${item.mediaType}-${item.externalId}`}
                  item={item}
                  href={
                    item.mediaType === "tv"
                      ? `/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`
                      : `/media?media_source=${item.source}&media_type=${item.mediaType}&media_id=${item.externalId}`
                  }
                  action={
                    item.mediaType === "tv" ? (
                      <Link
                        className="button"
                        to={`/subscription?media_source=${item.source}&media_type=tv&media_id=${item.externalId}`}
                      >
                        选季
                      </Link>
                    ) : (
                      <button
                        onClick={() => subscribeMovie(item)}
                        disabled={busy === `${item.source}-${item.externalId}`}
                      >
                        {busy === `${item.source}-${item.externalId}` ? "订阅中…" : "订阅"}
                      </button>
                    )
                  }
                />
              ))}
            </div>
          </section>
        ))
      )}
    </section>
  );
}
