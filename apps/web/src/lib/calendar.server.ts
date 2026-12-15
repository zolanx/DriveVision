import "server-only";
import type { MediaType } from "@drivevision/core";
import { query, queryOne } from "./db.server";

export interface CalendarEvent {
  date: string;
  mediaType: MediaType;
  metadataSource: string;
  externalId: string;
  title: string;
  year: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string | null;
}

interface CalendarEventRow {
  air_date: string;
  metadata_source: string;
  external_id: string;
  title: string;
  year: number | null;
  season_number: number | null;
  episode_number: number | null;
  episode_title: string | null;
}

export interface SubscriptionCalendarMonth {
  activeSubscriptionCount: number;
  events: CalendarEvent[];
}

export async function getSubscriptionCalendarMonth(
  monthStart: string,
  nextMonthStart: string
): Promise<SubscriptionCalendarMonth> {
  const [tvEpisodes, movies, activeSubscriptions] = await Promise.all([
    query<CalendarEventRow>(
      `select e.air_date::text as air_date,
              e.metadata_source, e.external_id, e.season_number,
              e.episode_number, e.title as episode_title,
              s.title, s.year
       from episode e
       join subscription s
         on s.metadata_source = e.metadata_source
        and s.external_id = e.external_id
        and s.media_type = 'tv'
        and s.season_number = e.season_number
        and s.status = 'active'
        and s.metadata_source = 'tmdb'
       where e.air_date >= $1::date
         and e.air_date < $2::date
       order by e.air_date, s.title, e.season_number, e.episode_number`,
      [monthStart, nextMonthStart]
    ),
    query<CalendarEventRow>(
      `with movie_dates as (
         select s.metadata_source, s.external_id, s.title, s.year,
                coalesce(
                  mi.release_date,
                  case
                    when coalesce(cache_row.payload->>'releaseDate', '')
                      ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                    then (cache_row.payload->>'releaseDate')::date
                    else null
                  end
                ) as release_date
         from subscription s
         left join media_item mi
           on mi.metadata_source = s.metadata_source
          and mi.media_type = 'movie'
          and mi.external_id = s.external_id
         left join lateral (
           select payload
           from metadata_cache c
           where c.metadata_source = s.metadata_source
             and c.media_type = 'movie'
             and c.external_id = s.external_id
             and c.season_number is null
           order by c.fetched_at desc
           limit 1
         ) cache_row on true
         where s.media_type = 'movie'
           and s.status = 'active'
           and s.metadata_source = 'tmdb'
       )
       select release_date::text as air_date,
              metadata_source, external_id,
              null::integer as season_number,
              null::integer as episode_number,
              null::text as episode_title,
              title, year
       from movie_dates
       where release_date >= $1::date
         and release_date < $2::date
       order by release_date, title`,
      [monthStart, nextMonthStart]
    ),
    queryOne<{ count: number }>(
      `select count(*)::int as count
       from subscription
       where status = 'active' and metadata_source = 'tmdb'`
    )
  ]);

  return {
    activeSubscriptionCount: activeSubscriptions?.count ?? 0,
    events: [...tvEpisodes.rows, ...movies.rows]
      .map((row) => ({
        date: row.air_date,
        mediaType:
          row.season_number === null ? ("movie" as const) : ("tv" as const),
        metadataSource: row.metadata_source,
        externalId: row.external_id,
        title: row.title,
        year: row.year,
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
        episodeTitle: row.episode_title
      }))
      .sort(compareCalendarEvents)
  };
}

function compareCalendarEvents(left: CalendarEvent, right: CalendarEvent): number {
  return (
    left.date.localeCompare(right.date) ||
    left.title.localeCompare(right.title, "zh-CN") ||
    (left.seasonNumber ?? 0) - (right.seasonNumber ?? 0) ||
    (left.episodeNumber ?? 0) - (right.episodeNumber ?? 0)
  );
}
