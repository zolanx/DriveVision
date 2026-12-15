import Link from "next/link";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film
} from "lucide-react";
import {
  getSubscriptionCalendarMonth,
  type CalendarEvent
} from "@/lib/calendar.server";
import { subscriptionDetailHref } from "@/lib/media-routes";
import { EmptyState } from "@/components/empty-state";

export const metadata = { title: "日历" };

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

export default async function CalendarPage({
  searchParams
}: {
  searchParams: Promise<{ month?: string | string[] }>;
}) {
  const params = await searchParams;
  const monthKey = resolveMonthKey(params.month);
  const month = monthInfo(monthKey);
  const calendarHref = monthHref(monthKey);
  let data = {
    activeSubscriptionCount: 0,
    events: [] as CalendarEvent[]
  };
  let loadError = "";

  try {
    data = await getSubscriptionCalendarMonth(month.start, month.nextStart);
  } catch {
    loadError = "订阅日历暂时无法加载，请确认数据库迁移已执行。";
  }

  const eventsByDate = groupEventsByDate(data.events);
  const tvEpisodeCount = data.events.filter(
    (event) => event.mediaType === "tv"
  ).length;
  const movieCount = data.events.filter(
    (event) => event.mediaType === "movie"
  ).length;
  const today = shanghaiDateKey(new Date());

  return (
    <div className="calendar-page">
      <header className="calendar-toolbar">
        <div className="calendar-toolbar-copy">
          <h1 className="calendar-month-title">
            <CalendarDays size={20} aria-hidden="true" />
            {month.label}
          </h1>
          <p>按活跃订阅的电视剧播出日期和电影上映日期排列。</p>
        </div>
        <nav className="calendar-nav" aria-label="切换日历月份">
          <Link
            href={monthHref(shiftMonth(monthKey, -1))}
            className="button-secondary"
            aria-label={`查看 ${monthInfo(shiftMonth(monthKey, -1)).label}`}
          >
            <ChevronLeft size={15} />
            上月
          </Link>
          <Link href="/calendar" className="button-ghost">
            回到本月
          </Link>
          <Link
            href={monthHref(shiftMonth(monthKey, 1))}
            className="button-secondary"
            aria-label={`查看 ${monthInfo(shiftMonth(monthKey, 1)).label}`}
          >
            下月
            <ChevronRight size={15} />
          </Link>
        </nav>
      </header>

      {loadError ? (
        <div className="error-box page-alert calendar-error">
          <span>{loadError}</span>
          <Link href={calendarHref} className="button-secondary">
            重新加载
          </Link>
        </div>
      ) : null}

      {!loadError && data.activeSubscriptionCount === 0 ? (
        <EmptyState
          icon={<CalendarDays size={25} />}
          title="还没有活跃订阅"
          description="订阅电视剧或电影后，播出与上映安排会按日期出现在这里。"
          action={
            <Link href="/discover" className="button">
              去推荐
            </Link>
          }
        />
      ) : null}

      {!loadError && data.activeSubscriptionCount > 0 ? (
        <>
          <div className="calendar-summary" aria-label="本月安排统计">
            <span>
              <Clapperboard size={14} aria-hidden="true" />
              本月播出 <strong>{tvEpisodeCount}</strong> 集
            </span>
            <span>
              <Film size={14} aria-hidden="true" />
              本月上映 <strong>{movieCount}</strong> 部
            </span>
          </div>

          <div className="calendar-scroll">
            <table
              className="calendar-table"
              aria-label={`${month.label}订阅日历`}
            >
              <thead>
                <tr>
                  {WEEKDAYS.map((weekday) => (
                    <th key={weekday} scope="col">
                      {weekday}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {buildWeeks(monthKey).map((week, weekIndex) => (
                  <tr key={week[0] ?? `week-${weekIndex}`}>
                    {week.map((date, dayIndex) =>
                      date ? (
                        <td
                          className={`calendar-day${
                            date === today ? " is-today" : ""
                          }`}
                          key={date}
                        >
                          <div className="calendar-day-top">
                            <time
                              className="calendar-day-number"
                              dateTime={date}
                            >
                              {Number(date.slice(-2))}
                            </time>
                            <span className="calendar-day-count">
                              {eventsByDate.get(date)?.length
                                ? `${eventsByDate.get(date)!.length} 项`
                                : ""}
                            </span>
                          </div>
                          {(eventsByDate.get(date) ?? []).map((event) => (
                            <CalendarEventLink
                              event={event}
                              key={eventKey(event)}
                            />
                          ))}
                        </td>
                      ) : (
                        <td
                          className="calendar-day is-outside"
                          key={`empty-${weekIndex}-${dayIndex}`}
                          aria-hidden="true"
                        />
                      )
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.events.length === 0 ? (
            <div className="calendar-empty-note">
              <CalendarDays size={16} aria-hidden="true" />
              本月没有已订阅内容的播出或上映安排，可切换月份查看。
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function CalendarEventLink({ event }: { event: CalendarEvent }) {
  const label =
    event.mediaType === "tv"
      ? `S${event.seasonNumber ?? 0}E${event.episodeNumber ?? 0}`
      : "电影";
  const detail =
    event.mediaType === "tv"
      ? event.episodeTitle || "新一集"
      : event.year
        ? `${event.year} 年上映`
        : "上映";

  return (
    <Link
      href={titleHref(event)}
      className={`calendar-event is-${event.mediaType}`}
      title={`${event.title} · ${label}${event.episodeTitle ? ` · ${event.episodeTitle}` : ""}`}
    >
      <span className="calendar-event-kind">{label}</span>
      <span className="calendar-event-body">
        <span className="calendar-event-title">{event.title}</span>
        <span className="calendar-event-sub">{detail}</span>
      </span>
    </Link>
  );
}

function titleHref(event: CalendarEvent): string {
  return subscriptionDetailHref(
    {
      metadataSource: event.metadataSource,
      mediaType: event.mediaType,
      externalId: event.externalId
    },
    {
      from: "calendar",
      month: event.date.slice(0, 7)
    }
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

function groupEventsByDate(
  events: CalendarEvent[]
): Map<string, CalendarEvent[]> {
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
  const cells: Array<string | null> = Array.from(
    { length: leading },
    () => null
  );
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

function resolveMonthKey(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value)
    ? value
    : shanghaiDateKey(new Date()).slice(0, 7);
}

function monthInfo(monthKey: string): {
  label: string;
  start: string;
  nextStart: string;
} {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  const next = shiftMonth(monthKey, 1);
  return {
    label: `${year} 年 ${month} 月`,
    start: `${monthKey}-01`,
    nextStart: `${next}-01`
  };
}

function shiftMonth(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  const index = year * 12 + month - 1 + offset;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
}

function monthHref(monthKey: string): string {
  return `/calendar?month=${monthKey}`;
}

function shanghaiDateKey(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
