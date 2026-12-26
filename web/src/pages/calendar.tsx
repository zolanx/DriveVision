import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film
} from "lucide-react";
import { getCalendar, type CalendarEvent, type CalendarView } from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { subscriptionDetailHref } from "@/lib/media-routes";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const MONTH_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export default function CalendarPage() {
  const [params] = useSearchParams();
  const rawMonth = params.get("month")?.trim() ?? "";
  const monthParam = MONTH_PATTERN.test(rawMonth) ? rawMonth : "";
  const [view, setView] = useState<CalendarView | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    getCalendar(monthParam || undefined)
      .then((result) => {
        if (!cancelled) setView(result);
      })
      .catch((caught) => {
        if (cancelled) return;
        setView(null);
        setError(caught instanceof Error ? caught.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [monthParam, reloadToken]);

  if (loading && !view) {
    return <Loading />;
  }
  if (!view) {
    return (
      <section>
        <ErrorBox message={error || "订阅日历暂时无法加载。"} />
        <Button size="sm" onClick={() => setReloadToken((value) => value + 1)}>
          重新加载
        </Button>
      </section>
    );
  }

  const monthKey = view.month;
  const previousMonth = shiftMonth(monthKey, -1);
  const nextMonth = shiftMonth(monthKey, 1);
  const eventsByDate = groupEventsByDate(view.events);
  const tvEpisodeCount = view.events.filter((event) => event.mediaType === "tv").length;
  const movieCount = view.events.filter((event) => event.mediaType === "movie").length;
  const weeks = buildWeeks(monthKey);

  return (
    <section>
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="m-0 flex items-center gap-2 text-lg font-semibold">
            <CalendarDays className="size-5 text-accent" aria-hidden="true" />
            {monthLabel(monthKey)}
          </h1>
          <p className="mb-0 mt-1 text-xs text-ink-muted">
            按活跃订阅的电视剧播出日期和电影上映日期排列。
          </p>
        </div>
        <nav className="flex items-center gap-1.5" aria-label="切换日历月份">
          <Button asChild variant="default" size="sm">
            <Link
              to={`/calendar?month=${previousMonth}`}
              aria-label={`查看 ${monthLabel(previousMonth)}`}
            >
              <ChevronLeft aria-hidden="true" />
              上月
            </Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to="/calendar">回到本月</Link>
          </Button>
          <Button asChild variant="default" size="sm">
            <Link
              to={`/calendar?month=${nextMonth}`}
              aria-label={`查看 ${monthLabel(nextMonth)}`}
            >
              下月
              <ChevronRight aria-hidden="true" />
            </Link>
          </Button>
        </nav>
      </header>

      {error ? (
        <div className="mb-4">
          <ErrorBox message={error} />
          <Button size="sm" onClick={() => setReloadToken((value) => value + 1)}>
            重新加载
          </Button>
        </div>
      ) : null}

      {view.activeSubscriptionCount === 0 ? (
        <EmptyState
          icon={<CalendarDays className="size-5" />}
          title="还没有活跃订阅"
          description="订阅电视剧或电影后，播出与上映安排会按日期出现在这里。"
          action={
            <Button asChild variant="primary" size="sm">
              <Link to="/discover">去推荐</Link>
            </Button>
          }
        />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="本月安排统计">
            <span className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs text-ink-secondary">
              <Clapperboard className="size-3.5" aria-hidden="true" />
              本月播出 <strong className="text-ink">{tvEpisodeCount}</strong> 集
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs text-ink-secondary">
              <Film className="size-3.5" aria-hidden="true" />
              本月上映 <strong className="text-ink">{movieCount}</strong> 部
            </span>
          </div>

          <div className="overflow-x-auto rounded-panel border border-line bg-surface">
            <table
              className="w-full min-w-[760px] table-fixed border-collapse"
              aria-label={`${monthLabel(monthKey)}订阅日历`}
            >
              <thead>
                <tr>
                  {WEEKDAYS.map((weekday) => (
                    <th
                      key={weekday}
                      scope="col"
                      className="border-b border-line px-2 py-2 text-left text-[11px] font-medium text-ink-muted"
                    >
                      {weekday}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeks.map((week, weekIndex) => (
                  <tr key={week[0] ?? `week-${weekIndex}`}>
                    {week.map((date, dayIndex) =>
                      date ? (
                        <td
                          key={date}
                          className={`h-[112px] align-top border-b border-r border-line p-1.5 ${
                            date === view.today ? "bg-accent-soft/40" : ""
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between">
                            <time
                              dateTime={date}
                              className={`inline-grid size-6 place-items-center rounded-full text-xs tabular-nums ${
                                date === view.today
                                  ? "bg-accent font-semibold text-white"
                                  : "text-ink-secondary"
                              }`}
                            >
                              {Number(date.slice(-2))}
                            </time>
                            {eventsByDate.get(date)?.length ? (
                              <span className="text-[11px] text-ink-muted">
                                {eventsByDate.get(date)!.length} 项
                              </span>
                            ) : null}
                          </div>
                          <div className="grid gap-1">
                            {(eventsByDate.get(date) ?? []).map((event) => (
                              <CalendarEventLink
                                key={eventKey(event)}
                                event={event}
                                month={monthKey}
                              />
                            ))}
                          </div>
                        </td>
                      ) : (
                        <td
                          key={`empty-${weekIndex}-${dayIndex}`}
                          aria-hidden="true"
                          className="h-[112px] border-b border-r border-line bg-surface-inset/50"
                        />
                      )
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.events.length === 0 ? (
            <div className="mt-3 flex items-center gap-2 text-xs text-ink-muted">
              <CalendarDays className="size-4" aria-hidden="true" />
              本月没有已订阅内容的播出或上映安排，可切换月份查看。
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function CalendarEventLink({ event, month }: { event: CalendarEvent; month: string }) {
  const isTv = event.mediaType === "tv";
  const label = isTv
    ? `S${event.seasonNumber ?? 0}E${event.episodeNumber ?? 0}`
    : "电影";
  const detail = isTv
    ? event.episodeTitle || "新一集"
    : event.year
      ? `${event.year} 年上映`
      : "上映";
  const href = subscriptionDetailHref(
    {
      metadataSource: event.metadataSource,
      mediaType: event.mediaType,
      externalId: event.externalId
    },
    { from: "calendar", month }
  );
  return (
    <Link
      to={href}
      title={`${event.title} · ${label}${event.episodeTitle ? ` · ${event.episodeTitle}` : ""}`}
      className={`block rounded-control border px-1.5 py-1 transition-colors hover:border-accent ${
        isTv
          ? "border-info-line bg-info-soft/60"
          : "border-accent-line bg-accent-soft/60"
      }`}
    >
      <span className="block truncate text-[10px] font-medium text-ink-muted">
        {label}
      </span>
      <span className="block truncate text-[12px] font-medium text-ink">
        {event.title}
      </span>
      <span className="block truncate text-[11px] text-ink-muted">{detail}</span>
    </Link>
  );
}

function eventKey(event: CalendarEvent): string {
  return [
    event.metadataSource,
    event.mediaType,
    event.externalId,
    event.seasonNumber ?? 0,
    event.episodeNumber ?? 0
  ].join(":");
}

function groupEventsByDate(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const grouped = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const current = grouped.get(event.date) ?? [];
    current.push(event);
    grouped.set(event.date, current);
  }
  return grouped;
}

function buildWeeks(monthKey: string): Array<Array<string | null>> {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const leading = (firstWeekday + 6) % 7;
  const cells: Array<string | null> = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= dayCount; day += 1) {
    cells.push(`${monthKey}-${String(day).padStart(2, "0")}`);
  }
  while (cells.length % 7 !== 0) {
    cells.push(null);
  }
  const weeks: Array<Array<string | null>> = [];
  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }
  return weeks;
}

function shiftMonth(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  const index = year * 12 + (month - 1) + offset;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
}

function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  return `${year} 年 ${month} 月`;
}
