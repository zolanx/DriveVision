import { z } from "zod";
import { isValidCronExpression } from "./cron";
import type { MetadataMediaSummary, MetadataSeason } from "./metadata";
import { stripSeasonQualifier } from "./search-query";
import type { MediaType } from "./types";

export const DOUBAN_WISH_PLUGIN_ID = "douban-wish";
export const DEFAULT_DOUBAN_WISH_CRON = "*/30 * * * *";
export const DEFAULT_DOUBAN_WISH_DAYS = 7;

export const doubanWishConfigSchema = z.object({
  scheduleEnabled: z.boolean().default(true),
  cron: z
    .string()
    .trim()
    .min(1, "请填写执行周期。")
    .max(100)
    .refine(isValidCronExpression, "执行周期必须是有效的 5 位 cron 表达式。"),
  days: z
    .number()
    .int("同步天数必须是整数。")
    .min(1, "同步天数至少为 1。")
    .max(365, "同步天数不能超过 365。"),
  users: z
    .array(z.string().trim().min(1).max(200))
    .max(50, "用户列表最多 50 个。")
    .refine(
      (values) => values.every((value) => extractDoubanUserId(value) !== null),
      "用户列表包含无效的豆瓣 ID 或主页链接。"
    ),
  notify: z.boolean().default(false)
});

export type DoubanWishConfig = z.infer<typeof doubanWishConfigSchema>;

export const DEFAULT_DOUBAN_WISH_CONFIG: DoubanWishConfig = {
  scheduleEnabled: true,
  cron: DEFAULT_DOUBAN_WISH_CRON,
  days: DEFAULT_DOUBAN_WISH_DAYS,
  users: [],
  notify: false
};

export interface DoubanInterestItem {
  userId: string;
  userName: string | null;
  rawTitle: string;
  title: string;
  kind: "wish" | "other";
  doubanId: string | null;
  link: string | null;
  pubDate: Date | null;
}

export interface DoubanSubjectIdentity {
  title: string;
  originalTitle: string | null;
  year: number | null;
  mediaType: MediaType;
  seasonNumber: number | null;
}

export function normalizeDoubanUsers(
  input: string | readonly string[]
): string[] {
  const values = Array.isArray(input)
    ? input
    : String(input).split(/[\r\n,，;；]+/);
  const users: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = extractDoubanUserId(String(raw).trim());
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    users.push(value);
  }
  return users;
}

export function extractDoubanUserId(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const urlMatch = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?douban\.com\/people\/([^/?#\s]+)/i
  );
  const candidate = urlMatch?.[1]?.trim() || trimmed;
  return /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) ? candidate : null;
}

export function extractDoubanSubjectId(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.hostname !== "movie.douban.com") {
      return null;
    }
    const match = url.pathname.match(/^\/subject\/(\d+)(?:\/|$)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export function parseDoubanInterestsRss(
  xml: string,
  userId: string
): DoubanInterestItem[] {
  const items: DoubanInterestItem[] = [];
  const itemPattern = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  for (const match of xml.matchAll(itemPattern)) {
    const body = match[1] ?? "";
    const rawTitle = decodeXml(extractTag(body, "title")).trim();
    if (!rawTitle) {
      continue;
    }
    const link = decodeXml(extractTag(body, "link")).trim() || null;
    const pubDateText = decodeXml(extractTag(body, "pubDate")).trim();
    const pubDate = pubDateText ? new Date(pubDateText) : null;
    const kind = rawTitle.startsWith("想看") ? "wish" : "other";
    items.push({
      userId,
      userName: decodeXml(extractTag(body, "dc:creator")).trim() || null,
      rawTitle,
      title: kind === "wish" ? rawTitle.slice(2).trim() : rawTitle,
      kind,
      doubanId: link ? extractDoubanSubjectId(link) : null,
      link,
      pubDate: pubDate && !Number.isNaN(pubDate.getTime()) ? pubDate : null
    });
  }
  return items;
}

export function isWithinSyncDays(
  pubDate: Date | null,
  now: Date,
  days: number
): boolean {
  if (!pubDate) {
    return false;
  }
  const age = now.getTime() - pubDate.getTime();
  return age >= 0 && age <= days * 24 * 60 * 60 * 1_000;
}

export function parseDoubanSeasonNumber(
  ...values: Array<string | null | undefined>
): number | null {
  for (const value of values) {
    if (!value) {
      continue;
    }
    const chinese = value.match(
      /第\s*([0-9]{1,2}|[一二三四五六七八九十百]{1,3})\s*季/
    );
    if (chinese?.[1]) {
      const season = parseSeasonValue(chinese[1]);
      if (season !== null) {
        return season;
      }
    }
    const english = value.match(/\bseason\s*([0-9]{1,2})\b/i);
    if (english?.[1]) {
      const season = Number(english[1]);
      if (season > 0 && season <= 99) {
        return season;
      }
    }
    const short = value.match(/\bS([0-9]{1,2})\b/);
    if (short?.[1]) {
      const season = Number(short[1]);
      if (season > 0 && season <= 99) {
        return season;
      }
    }
  }
  return null;
}

export function pickMetadataCandidate(
  input: DoubanSubjectIdentity,
  candidates: readonly MetadataMediaSummary[]
): MetadataMediaSummary | null {
  const targetNames = compactTitleNames([
    input.title,
    input.originalTitle
  ]);
  if (targetNames.size === 0) {
    return null;
  }

  const scored: Array<{ candidate: MetadataMediaSummary; score: number }> = [];
  for (const candidate of candidates) {
    if (candidate.mediaType !== input.mediaType) {
      continue;
    }
    const candidateNames = compactTitleNames([
      candidate.title,
      candidate.originalTitle
    ]);
    if (!overlaps(targetNames, candidateNames)) {
      continue;
    }
    if (input.year && candidate.year) {
      const yearDelta = Math.abs(input.year - candidate.year);
      const requiresYearMatch =
        input.mediaType === "movie" ||
        input.seasonNumber === null ||
        input.seasonNumber <= 1;
      if (requiresYearMatch && yearDelta > 1) {
        continue;
      }
    }
    const yearScore =
      input.year && candidate.year
        ? input.year === candidate.year
          ? 20
          : Math.abs(input.year - candidate.year) <= 1
            ? 10
            : 0
        : 0;
    scored.push({
      candidate,
      score: 100 + yearScore
    });
  }

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      right.candidate.popularity - left.candidate.popularity
  );
  const best = scored[0];
  if (!best) {
    return null;
  }
  const tied = scored.filter(
    (entry) =>
      entry.score === best.score &&
      entry.candidate.externalId !== best.candidate.externalId
  );
  return tied.length > 0 ? null : best.candidate;
}

export function selectDoubanTmdbSeasonNumber(input: {
  title: string;
  year: number | null;
  parsedSeason: number | null;
  tmdbSeasons: readonly MetadataSeason[];
}): number {
  const seasons = input.tmdbSeasons.filter(
    (season) => season.seasonNumber > 0 && season.episodeCount > 0
  );
  if (input.parsedSeason !== null) {
    const season = seasons.find(
      (candidate) => candidate.seasonNumber === input.parsedSeason
    );
    if (!season) {
      throw new Error(`TMDB 中没有《${input.title}》第 ${input.parsedSeason} 季。`);
    }
    if (
      input.year &&
      season.airDate &&
      Number(season.airDate.slice(0, 4)) &&
      Math.abs(Number(season.airDate.slice(0, 4)) - input.year) > 1
    ) {
      throw new Error(
        `《${input.title}》与 TMDB 第 ${input.parsedSeason} 季首播年份不一致。`
      );
    }
    return input.parsedSeason;
  }

  const yearMatched = input.year
    ? seasons.filter(
        (season) =>
          season.airDate &&
          Number(season.airDate.slice(0, 4)) === input.year
      )
    : [];
  if (yearMatched.length === 1) {
    return yearMatched[0]!.seasonNumber;
  }
  if (seasons.length === 1) {
    return seasons[0]!.seasonNumber;
  }
  throw new Error(`无法从豆瓣标题识别《${input.title}》的季号。`);
}

function compactTitleNames(values: Array<string | null | undefined>): Set<string> {
  const names = new Set<string>();
  for (const value of values) {
    if (!value?.trim()) {
      continue;
    }
    const stripped = stripSeasonQualifier(value);
    for (const candidate of [stripped, value]) {
      const compact = compactTitle(candidate);
      if (compact.length >= 1) {
        names.add(compact);
      }
    }
  }
  return names;
}

function compactTitle(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[（(][^）)]*[）)]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function overlaps(left: Set<string>, right: Set<string>): boolean {
  for (const value of left) {
    if (right.has(value)) {
      return true;
    }
  }
  return false;
}

function parseSeasonValue(value: string): number | null {
  if (/^\d+$/.test(value)) {
    const number = Number(value);
    return number > 0 && number <= 99 ? number : null;
  }
  const digits: Record<string, number> = {
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    百: 100
  };
  if (value === "十") {
    return 10;
  }
  if (value.includes("十")) {
    const [tensText, onesText] = value.split("十");
    const tens = tensText ? digits[tensText] : 1;
    const ones = onesText ? digits[onesText] : 0;
    const number = (tens ?? 0) * 10 + (ones ?? 0);
    return number > 0 && number <= 99 ? number : null;
  }
  const number = digits[value];
  return number && number <= 99 ? number : null;
}

function extractTag(body: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = body.match(
    new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i")
  );
  return stripCdata(match?.[1] ?? "");
}

function stripCdata(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) {
    return trimmed.slice(9, -3);
  }
  return trimmed;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, decimal: string) =>
      String.fromCodePoint(Number(decimal))
    );
}
