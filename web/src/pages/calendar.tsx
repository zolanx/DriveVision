import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { getCalendar } from "../api";
import { ErrorBox, Loading } from "../ui";

export default function CalendarPage() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = (value: string) => {
    setLoading(true);
    getCalendar(value)
      .then((result) => setItems(result.items ?? []))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load(month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, Array<Record<string, unknown>>>();
    for (const item of items) {
      const date = String(item.airDate ?? "未知");
      map.set(date, [...(map.get(date) ?? []), item]);
    }
    return Array.from(map.entries());
  }, [items]);

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>更新日历</h1>
          <p className="muted">按播出日期查看订阅剧集。</p>
        </div>
        <div className="actions">
          <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
          <button className="primary" onClick={() => load(month)}>
            查看
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : groups.length === 0 ? (
        <div className="card empty">
          <h2>这个月没有更新</h2>
          <p className="muted">订阅剧集的播出日期会显示在这里。</p>
        </div>
      ) : (
        <div className="calendar">
          {groups.map(([date, rows]) => (
            <div className="calendar-day card" key={date}>
              <h2>{date}</h2>
              <div className="simple-list">
                {rows.map((row, index) => (
                  <Link
                    className="simple-row"
                    key={index}
                    to={`/subscription?media_source=${encodeURIComponent(String(row.metadataSource ?? ""))}&media_type=tv&media_id=${encodeURIComponent(String(row.externalId ?? ""))}`}
                  >
                    <span>
                      <strong>{String(row.title ?? "")}</strong>
                      <span className="muted">
                        第 {String(row.seasonNumber ?? "")} 季 第 {String(row.episodeNumber ?? "")} 集
                      </span>
                    </span>
                    <span className="muted">{String(row.episodeTitle ?? "")}</span>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
