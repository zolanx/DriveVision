import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { getCalendar } from "../api";
import { ErrorBox, Loading, PageHeader } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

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
      <PageHeader
        title="更新日历"
        description="按播出日期查看订阅剧集。"
        actions={
          <>
            <Input
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              className="w-[150px]"
              aria-label="选择月份"
            />
            <Button variant="primary" size="sm" onClick={() => load(month)}>
              查看
            </Button>
          </>
        }
      />
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : groups.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <CalendarDays className="size-5 text-ink-muted" />
          <h2 className="m-0 text-base font-semibold">这个月没有更新</h2>
          <p className="m-0 text-[13px] text-ink-muted">订阅剧集的播出日期会显示在这里。</p>
        </div>
      ) : (
        <div className="calendar-grid">
          {groups.map(([date, rows]) => (
            <Card key={date} className="p-3">
              <h2 className="mb-2 mt-0 font-mono text-[13px] font-semibold tabular-nums">{date}</h2>
              <div className="divide-y divide-line">
                {rows.map((row, index) => (
                  <Link
                    className="block py-2 first:pt-0 last:pb-0 hover:text-accent"
                    key={index}
                    to={`/subscription?media_source=${encodeURIComponent(String(row.metadataSource ?? ""))}&media_type=tv&media_id=${encodeURIComponent(String(row.externalId ?? ""))}`}
                  >
                    <strong className="block text-[13px] font-medium">{String(row.title ?? "")}</strong>
                    <span className="mt-0.5 block text-[11px] text-ink-muted">
                      第 {String(row.seasonNumber ?? "")} 季 第 {String(row.episodeNumber ?? "")} 集
                      {row.episodeTitle ? ` · ${String(row.episodeTitle)}` : ""}
                    </span>
                  </Link>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
