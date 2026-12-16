import type { MediaType } from "./types";

export interface MediaSearchQueryInput {
  title: string;
  originalTitle?: string | null;
  mediaType: MediaType;
  seasonNumber: number;
  numberOfSeasons: number;
  year?: number | null;
  missingEpisodes?: number[];
}

const SEASON_QUERY_PATTERN =
  /第\s*(?:\d{1,2}|[一二三四五六七八九十]{1,2})\s*季|\bseason\s*\d{1,2}\b/gi;
const MAX_EPISODE_SPECIFIC_QUERIES = 3;

export function stripSeasonQualifier(query: string): string {
  return query
    .replace(/第\s*[0-9一二三四五六七八九十百]+\s*季/gi, " ")
    .replace(/\bseason\s*\d+\b/gi, " ")
    .replace(/\bS\d{1,2}\b/gi, " ")
    .replace(/全\s*\d*\s*季/gi, " ")
    .replace(/[（(]\s*(?:已完结|全集|全季)\s*[）)]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function mediaTypeLabel(mediaType: MediaType, genreIds: number[]): string {
  if (mediaType === "movie") {
    return "电影";
  }
  return genreIds.includes(16) ? "动漫" : "电视剧";
}

export function buildMediaSearchQueries(input: MediaSearchQueryInput): string[] {
  const title = input.title.trim();
  if (!title) {
    return [];
  }

  const queries = [title];
  const episodeQueries: string[] = [];
  let seasonQuery: string | null = null;
  if (input.mediaType === "tv") {
    const multiSeason =
      input.seasonNumber > 1 || input.numberOfSeasons > 1;
    const missingEpisodes = [
      ...new Set(
        (input.missingEpisodes ?? []).filter(
          (episode) => Number.isInteger(episode) && episode > 0
        )
      )
    ];
    if (
      missingEpisodes.length > 0 &&
      missingEpisodes.length <= MAX_EPISODE_SPECIFIC_QUERIES
    ) {
      const seasonPrefix =
        multiSeason && input.seasonNumber > 0
          ? `第${input.seasonNumber}季 `
          : "";
      for (const episodeNumber of missingEpisodes) {
        episodeQueries.push(
          `${title} ${seasonPrefix}第${episodeNumber}集`.replace(/\s+/g, " ").trim()
        );
      }
    }
    if (multiSeason && input.seasonNumber > 0) {
      seasonQuery = `${title} 第${input.seasonNumber}季`;
    }
  }
  queries.push(...episodeQueries);
  if (seasonQuery) {
    queries.push(seasonQuery);
  }

  const originalTitle = input.originalTitle?.trim();
  if (originalTitle) {
    queries.push(originalTitle);
  }

  if (input.mediaType === "movie" && input.year) {
    queries.push(`${title} ${input.year}`);
  }

  const seen = new Set<string>();
  return queries.filter((query) => {
    const key = query.trim().toLowerCase();
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function searchQuerySeasonWarning(input: {
  query: string;
  mediaType: MediaType;
  numberOfSeasons: number;
}): string | null {
  if (input.mediaType !== "tv") {
    return null;
  }

  const seasonMentions = [...input.query.matchAll(SEASON_QUERY_PATTERN)];
  if (input.numberOfSeasons <= 1 && seasonMentions.length > 0) {
    return "该剧只有一季，请直接使用裸剧名搜索，不要加季号。";
  }
  if (seasonMentions.length > 1) {
    return "不要同时拼接多个季号；裸剧名通常能一次召回所有季。";
  }
  return null;
}
