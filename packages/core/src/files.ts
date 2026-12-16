export const VIDEO_EXTENSIONS = [
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".mov",
  ".wmv",
  ".ts",
  ".m2ts"
] as const;

export const SUBTITLE_EXTENSIONS = [".ass", ".srt", ".ssa", ".vtt", ".sup"] as const;

export interface MediaFile {
  fid: string;
  name: string;
  size: number;
  path?: string;
}

export interface ParsedEpisode {
  seasonNumber: number | null;
  episodeNumber: number;
}

export interface SeasonScope {
  seasons: number[];
  allSeasons: boolean;
}

export interface ShareFileSelection {
  episodeNumbers: number[];
  seasonNumber: number;
  isMovie: boolean;
  subtitleLanguages: string[];
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function isVideoFile(name: string): boolean {
  return (VIDEO_EXTENSIONS as readonly string[]).includes(fileExtension(name));
}

export function isSubtitleFile(name: string): boolean {
  return (SUBTITLE_EXTENSIONS as readonly string[]).includes(fileExtension(name));
}

export function parseEpisodeFromFileName(name: string): ParsedEpisode | null {
  const base = name.replace(/\.[^.]+$/, "");
  const seasonEpisode = base.match(/S(\d{1,2})[\s._-]*E(\d{1,4})/i);
  if (seasonEpisode?.[1] && seasonEpisode[2]) {
    return {
      seasonNumber: Number(seasonEpisode[1]),
      episodeNumber: Number(seasonEpisode[2])
    };
  }
  const seasonNumber = singleSeasonNumberFromText(base);
  const chinese = base.match(/第\s*(\d{1,4})\s*[集话]/);
  if (chinese?.[1]) {
    return { seasonNumber, episodeNumber: Number(chinese[1]) };
  }
  const ep = base.match(/(?:^|[\s._([-])(?:E|EP)\s*(\d{1,4})(?:[\s._)\] -]|$)/i);
  if (ep?.[1]) {
    return { seasonNumber, episodeNumber: Number(ep[1]) };
  }
  const trailing = base.match(/(?:^|[\s._-])(\d{1,3})$/);
  if (trailing?.[1]) {
    return { seasonNumber, episodeNumber: Number(trailing[1]) };
  }
  return null;
}

export function episodeNumbersFromVideoFiles(
  files: Array<{ name: string; path?: string }>,
  seasonNumber: number
): number[] {
  const episodes = new Set<number>();
  for (const file of files) {
    if (!isVideoFile(file.name)) {
      continue;
    }
    const parsed = parseEpisodeFromFileName(file.name);
    if (!parsed) {
      continue;
    }
    if (!fileMatchesSeason(file, seasonNumber)) {
      continue;
    }
    episodes.add(parsed.episodeNumber);
  }
  return [...episodes].sort((left, right) => left - right);
}

export function matchVideoFilesToEpisodes(
  files: MediaFile[],
  requestedEpisodes: number[],
  seasonNumber: number
): Map<number, MediaFile> {
  const requested = new Set(requestedEpisodes);
  const selected = new Map<number, MediaFile>();
  for (const file of files) {
    if (!isVideoFile(file.name)) {
      continue;
    }
    const parsed = parseEpisodeFromFileName(file.name);
    if (!parsed || !requested.has(parsed.episodeNumber)) {
      continue;
    }
    if (!fileMatchesSeason(file, seasonNumber)) {
      continue;
    }
    const existing = selected.get(parsed.episodeNumber);
    if (!existing || file.size > existing.size) {
      selected.set(parsed.episodeNumber, file);
    }
  }
  return selected;
}

export function pickLargestVideo(files: MediaFile[]): MediaFile | null {
  return files
    .filter((file) => isVideoFile(file.name))
    .sort((left, right) => right.size - left.size)[0] ?? null;
}

export function matchSubtitlesForVideo(
  subtitles: MediaFile[],
  video: MediaFile,
  options: { languages?: string[] } = {}
): MediaFile[] {
  const videoBase = normalizeStem(video.name);
  const videoEpisode = parseEpisodeFromFileName(video.name);
  const videoSeasonScope = fileSeasonScope(video);
  return subtitles.filter((subtitle) => {
    if (options.languages && !subtitleLanguageAllowed(subtitle.name, options.languages)) {
      return false;
    }
    if (!seasonScopesOverlap(videoSeasonScope, fileSeasonScope(subtitle))) {
      return false;
    }
    const subtitleBase = normalizeStem(subtitle.name);
    if (videoBase === subtitleBase) {
      return true;
    }
    if (
      subtitleBase.startsWith(videoBase) ||
      videoBase.startsWith(subtitleBase)
    ) {
      return true;
    }
    if (!videoEpisode) {
      return false;
    }
    const subtitleEpisode = parseEpisodeFromFileName(subtitle.name);
    return (
      subtitleEpisode !== null &&
      subtitleEpisode.episodeNumber === videoEpisode.episodeNumber &&
      (subtitleEpisode.seasonNumber === null ||
        videoEpisode.seasonNumber === null ||
        subtitleEpisode.seasonNumber === videoEpisode.seasonNumber)
    );
  });
}

export function normalizeStem(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[\s._-]+/g, " ")
    .trim();
}

export function episodeRangeMatches(
  range: string | null,
  episodes: number[],
  seasonNumber?: number
): boolean {
  if (!range) {
    return true;
  }
  const crossSeason = range.match(
    /^S(\d{1,2})E(\d{1,4})-S(\d{1,2})E(\d{1,4})$/i
  );
  if (crossSeason?.[1] && crossSeason[2] && crossSeason[3] && crossSeason[4]) {
    const startSeason = Number(crossSeason[1]);
    const startEpisode = Number(crossSeason[2]);
    const endSeason = Number(crossSeason[3]);
    const endEpisode = Number(crossSeason[4]);
    if (seasonNumber !== undefined && seasonNumber > 0) {
      if (seasonNumber < startSeason || seasonNumber > endSeason) {
        return false;
      }
      if (seasonNumber === startSeason && seasonNumber === endSeason) {
        return episodes.some(
          (episode) => episode >= startEpisode && episode <= endEpisode
        );
      }
      if (seasonNumber === startSeason) {
        return episodes.some((episode) => episode >= startEpisode);
      }
      if (seasonNumber === endSeason) {
        return episodes.some((episode) => episode <= endEpisode);
      }
      return true;
    }
    return episodes.some(
      (episode) => episode >= startEpisode && episode <= endEpisode
    );
  }
  const seasonEpisodeRange = range.match(
    /^S(\d{1,2})E(\d{1,4})-(\d{1,4})$/i
  );
  if (
    seasonEpisodeRange?.[1] &&
    seasonEpisodeRange[2] &&
    seasonEpisodeRange[3]
  ) {
    if (
      seasonNumber !== undefined &&
      seasonNumber > 0 &&
      Number(seasonEpisodeRange[1]) !== seasonNumber
    ) {
      return false;
    }
    const start = Number(seasonEpisodeRange[2]);
    const end = Number(seasonEpisodeRange[3]);
    return episodes.some((episode) => episode >= start && episode <= end);
  }
  const seasonEpisode = range.match(/^S(\d{1,2})E(\d{1,4})$/i);
  if (seasonEpisode?.[2]) {
    if (
      seasonNumber !== undefined &&
      seasonNumber > 0 &&
      Number(seasonEpisode[1]) !== seasonNumber
    ) {
      return false;
    }
    return episodes.includes(Number(seasonEpisode[2]));
  }
  const span = range.match(/^(\d{1,4})-(\d{1,4})$/);
  if (span?.[1] && span[2]) {
    const start = Number(span[1]);
    const end = Number(span[2]);
    return episodes.some((episode) => episode >= start && episode <= end);
  }
  if (/^\d{1,4}$/.test(range)) {
    return episodes.includes(Number(range));
  }
  return true;
}

export function isMultiEpisodeRange(range: string | null): boolean {
  if (!range) {
    return false;
  }
  if (/^S\d{1,2}E\d{1,4}-(?:S\d{1,2}E)?\d{1,4}$/i.test(range)) {
    return true;
  }
  const span = range.match(/^(\d{1,4})-(\d{1,4})$/);
  return Boolean(span?.[1] && span[2] && Number(span[2]) > Number(span[1]));
}

export function selectShareFilesForTransfer<
  T extends { name: string; isDirectory: boolean; path?: string }
>(files: T[], options: ShareFileSelection): T[] {
  const targetEpisodes = new Set(
    options.episodeNumbers.filter(
      (episode) => Number.isInteger(episode) && episode > 0
    )
  );
  return files.filter((file) => {
    if (!fileMatchesSeason(file, options.seasonNumber)) {
      return false;
    }
    if (file.isDirectory) {
      return true;
    }
    if (isSubtitleFile(file.name)) {
      if (!subtitleLanguageAllowed(file.name, options.subtitleLanguages)) {
        return false;
      }
      if (options.isMovie) {
        return true;
      }
      const parsed = parseEpisodeFromFileName(file.name);
      if (!parsed) {
        return true;
      }
      if (
        parsed.seasonNumber !== null &&
        parsed.seasonNumber !== options.seasonNumber
      ) {
        return false;
      }
      return targetEpisodes.has(parsed.episodeNumber);
    }
    if (options.isMovie || !isVideoFile(file.name)) {
      return true;
    }
    const parsed = parseEpisodeFromFileName(file.name);
    if (!parsed) {
      return true;
    }
    if (
      parsed.seasonNumber !== null &&
      parsed.seasonNumber !== options.seasonNumber
    ) {
      return false;
    }
    return targetEpisodes.has(parsed.episodeNumber);
  });
}

export function candidateTitleMatches(
  candidateTitle: string,
  titles: string[]
): boolean {
  const normalizedCandidate = normalizeForMatch(candidateTitle);
  if (!normalizedCandidate) {
    return false;
  }
  return titles.some((title) => {
    const normalizedTitle = normalizeForMatch(title);
    return normalizedTitle.length >= 2 && normalizedCandidate.includes(normalizedTitle);
  });
}

export function replaceTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : `{${key}}`
  );
}

export function parseSeasonFromPath(path: string): number | null {
  const scope = seasonScopeFromPath(path);
  if (scope.allSeasons || scope.seasons.length !== 1) {
    return null;
  }
  return scope.seasons[0] ?? null;
}

export function parseSeasonScope(text: string): SeasonScope {
  const seasons = new Set<number>();
  let allSeasons = false;
  let remaining = normalizeSeasonText(text);
  const token = "(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})";
  const separator = "(?:-|~|～|—|–|至|到)";

  const replaceRange = (
    pattern: RegExp,
    startIndex: number,
    endIndex: number
  ) => {
    remaining = remaining.replace(pattern, (...args: unknown[]) => {
      const startToken = String(args[startIndex] ?? "");
      const endToken = String(args[endIndex] ?? "");
      addSeasonRange(seasons, startToken, endToken);
      return " ";
    });
  };

  replaceRange(
    new RegExp(
      `第\\s*(${token})\\s*季?\\s*${separator}\\s*第?\\s*(${token})\\s*季`,
      "g"
    ),
    1,
    2
  );
  replaceRange(
    new RegExp(
      `(?<![\\d第])(${token})\\s*季?\\s*${separator}\\s*(${token})\\s*季`,
      "g"
    ),
    1,
    2
  );
  replaceRange(
    new RegExp(
      `(?<![A-Za-z0-9])S(\\d{1,2})\\s*E\\d{1,4}\\s*${separator}\\s*S(\\d{1,2})\\s*E\\d{1,4}`,
      "gi"
    ),
    1,
    2
  );
  replaceRange(
    new RegExp(
      `(?<![A-Za-z0-9])S(\\d{1,2})\\s*${separator}\\s*S?(\\d{1,2})(?!\\d)`,
      "gi"
    ),
    1,
    2
  );
  replaceRange(
    new RegExp(
      `(?<![A-Za-z0-9])Season\\s*(\\d{1,2})\\s*${separator}\\s*S?(\\d{1,2})(?!\\d)`,
      "gi"
    ),
    1,
    2
  );

  remaining = remaining.replace(
    new RegExp(`全\\s*(${token})\\s*季`, "g"),
    (_match: string, countToken: string) => {
      addSeasonsUpTo(seasons, countToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    new RegExp(`(?<!第)(${token})\\s*季\\s*(?:全|合集|完结)`, "g"),
    (_match: string, countToken: string) => {
      addSeasonsUpTo(seasons, countToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    new RegExp(`第\\s*(${token})\\s*季`, "g"),
    (_match: string, seasonToken: string) => {
      addSeasonToken(seasons, seasonToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    new RegExp(`(?<![A-Za-z0-9])Season\\s*(\\d{1,2})(?!\\d)`, "gi"),
    (_match: string, seasonToken: string) => {
      addSeasonToken(seasons, seasonToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    /(\d{1,2})(?:st|nd|rd|th)\s+Season/gi,
    (_match: string, seasonToken: string) => {
      addSeasonToken(seasons, seasonToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    /(?<![A-Za-z0-9])S(\d{1,2})(?!\d)/gi,
    (_match: string, seasonToken: string) => {
      addSeasonToken(seasons, seasonToken);
      return " ";
    }
  );
  remaining = remaining.replace(
    new RegExp(`(?<![\\d第])(${token})\\s*季`, "g"),
    (_match: string, seasonToken: string) => {
      addSeasonToken(seasons, seasonToken);
      return " ";
    }
  );
  if (/全部?\s*季/.test(remaining)) {
    allSeasons = true;
  }

  return {
    seasons: [...seasons].sort((left, right) => left - right),
    allSeasons
  };
}

export function seasonScopeAllows(
  scope: SeasonScope,
  seasonNumber: number
): boolean {
  if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) {
    return true;
  }
  if (scope.allSeasons || scope.seasons.length === 0) {
    return true;
  }
  return scope.seasons.includes(seasonNumber);
}

export function hasExplicitSeasonScope(scope: SeasonScope): boolean {
  return scope.allSeasons || scope.seasons.length > 0;
}

export function seasonScopesOverlap(
  left: SeasonScope,
  right: SeasonScope
): boolean {
  if (!hasExplicitSeasonScope(left) || !hasExplicitSeasonScope(right)) {
    return true;
  }
  if (left.allSeasons || right.allSeasons) {
    return true;
  }
  return left.seasons.some((season) => right.seasons.includes(season));
}

export function candidateSeasonScope(candidate: {
  title: string;
  episodeRange?: string | null;
}): SeasonScope {
  const titleScope = parseSeasonScope(candidate.title);
  if (hasExplicitSeasonScope(titleScope)) {
    return titleScope;
  }
  return candidate.episodeRange
    ? parseSeasonScope(candidate.episodeRange)
    : { seasons: [], allSeasons: false };
}

export function candidateMatchesSeason(
  candidate: { title: string; episodeRange?: string | null },
  seasonNumber: number
): boolean {
  return seasonScopeAllows(candidateSeasonScope(candidate), seasonNumber);
}

export function candidateSeasonRank(
  candidate: { title: string; episodeRange?: string | null },
  seasonNumber: number
): number {
  if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) {
    return 0;
  }
  const scope = candidateSeasonScope(candidate);
  if (scope.allSeasons) {
    return 3;
  }
  if (scope.seasons.includes(seasonNumber)) {
    return scope.seasons.length === 1 ? 4 : 3;
  }
  return 0;
}

export function fileSeasonScope(file: {
  name: string;
  path?: string;
}): SeasonScope {
  const nameScope = parseSeasonScope(file.name);
  if (hasExplicitSeasonScope(nameScope)) {
    return nameScope;
  }
  return seasonScopeFromPath(file.path ?? "");
}

export function fileMatchesSeason(
  file: { name: string; path?: string },
  seasonNumber: number
): boolean {
  return seasonScopeAllows(fileSeasonScope(file), seasonNumber);
}

export function detectSubtitleLanguage(name: string): string | null {
  const stem = name.toLowerCase().replace(/\.[^.]+$/, "");
  for (const [pattern, language] of SUBTITLE_LANGUAGE_PATTERNS) {
    if (pattern.test(stem)) {
      return language;
    }
  }
  return null;
}

export function subtitleLanguageAllowed(name: string, languages: string[]): boolean {
  if (languages.length === 0) {
    return true;
  }
  const language = detectSubtitleLanguage(name);
  if (language === null) {
    return true;
  }
  const allowed = new Set(languages.map(normalizeLanguageTag));
  return allowed.has(normalizeLanguageTag(language));
}

export function sourcePreferenceMatches(title: string, preferences: string[]): boolean {
  const normalizedTitle = normalizeForMatch(title);
  return preferences.some((preference) => {
    const normalizedPreference = normalizeForMatch(preference);
    return normalizedPreference.length > 0 && normalizedTitle.includes(normalizedPreference);
  });
}

export function replaceFileExtension(name: string, extension: string): string {
  const normalizedExtension = extension.startsWith(".") ? extension : `.${extension}`;
  return `${name.replace(/\.[^.]+$/, "")}${normalizedExtension.toLowerCase()}`;
}

export function uniqueFileName(desired: string, existingNames: Iterable<string>): string {
  const names = new Set([...existingNames].map((name) => name.toLowerCase()));
  if (!names.has(desired.toLowerCase())) {
    return desired;
  }
  const dot = desired.lastIndexOf(".");
  const stem = dot > 0 ? desired.slice(0, dot) : desired;
  const extension = dot > 0 ? desired.slice(dot) : "";
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${stem} (${index})${extension}`;
    if (!names.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  throw new Error("无法生成不冲突的文件名。");
}

const SUBTITLE_LANGUAGE_PATTERNS: Array<[RegExp, string]> = [
  [/(?:^|[\s._-])(zh[-_]?cn|zh[-_]?hans|chs|sc|简中|简体|简)(?=$|[\s._\-\]])/, "zh-CN"],
  [/(?:^|[\s._-])(zh[-_]?tw|zh[-_]?hant|cht|tc|繁中|繁體|繁体|繁)(?=$|[\s._\-\]])/, "zh-TW"],
  [/(?:^|[\s._-])(en|eng|english|英文|英语)(?=$|[\s._\-\]])/, "en"],
  [/(?:^|[\s._-])(fr|fra|fre|french|法文|法语)(?=$|[\s._\-\]])/, "fr"],
  [/(?:^|[\s._-])(de|deu|ger|german|德文|德语)(?=$|[\s._\-\]])/, "de"],
  [/(?:^|[\s._-])(ja|jp|jpn|japanese|日文|日语|日本语)(?=$|[\s._\-\]])/, "ja"],
  [/(?:^|[\s._-])(ko|kor|korean|韩文|韩语)(?=$|[\s._\-\]])/, "ko"]
];

function normalizeLanguageTag(value: string): string {
  const tag = value.trim().toLowerCase().replace(/_/g, "-");
  const aliases: Record<string, string> = {
    chs: "zh-cn",
    sc: "zh-cn",
    "zh-hans": "zh-cn",
    简: "zh-cn",
    简体: "zh-cn",
    简中: "zh-cn",
    cht: "zh-tw",
    tc: "zh-tw",
    "zh-hant": "zh-tw",
    繁: "zh-tw",
    繁体: "zh-tw",
    繁體: "zh-tw",
    繁中: "zh-tw",
    eng: "en",
    english: "en",
    jp: "ja",
    jpn: "ja",
    japanese: "ja",
    kor: "ko",
    korean: "ko"
  };
  return aliases[tag] ?? tag;
}

function normalizeSeasonText(text: string): string {
  return text.replace(/[０-９]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xfee0)
  );
}

function seasonScopeFromPath(path: string): SeasonScope {
  const segments = path.split(/[\\/]/).filter(Boolean);
  let fallback: SeasonScope = { seasons: [], allSeasons: false };
  for (const segment of [...segments].reverse()) {
    const scope = parseSeasonScope(segment);
    if (!hasExplicitSeasonScope(scope)) {
      continue;
    }
    if (scope.allSeasons || scope.seasons.length > 1) {
      if (!hasExplicitSeasonScope(fallback)) {
        fallback = scope;
      }
      continue;
    }
    return scope;
  }
  return fallback;
}

function parseSeasonNumberToken(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed);
    return Number.isInteger(numeric) ? numeric : null;
  }
  if (!/^[零一二两三四五六七八九十]+$/.test(trimmed)) {
    return null;
  }
  const digits: Record<string, number> = {
    零: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  };
  if (!trimmed.includes("十")) {
    return trimmed.length === 1 ? digits[trimmed] ?? null : null;
  }
  const [tensPart = "", onesPart = ""] = trimmed.split("十");
  const tens = tensPart ? digits[tensPart] ?? null : 1;
  const ones = onesPart ? digits[onesPart] ?? null : 0;
  if (tens === null || ones === null) {
    return null;
  }
  return tens * 10 + ones;
}

function addSeasonToken(seasons: Set<number>, token: string): void {
  const season = parseSeasonNumberToken(token);
  if (season !== null && season > 0 && season <= 99) {
    seasons.add(season);
  }
}

function addSeasonRange(
  seasons: Set<number>,
  startToken: string,
  endToken: string
): void {
  const start = parseSeasonNumberToken(startToken);
  const end = parseSeasonNumberToken(endToken);
  if (start === null || end === null) {
    return;
  }
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  if (low < 1 || high > 99 || high - low > 50) {
    return;
  }
  for (let season = low; season <= high; season += 1) {
    seasons.add(season);
  }
}

function addSeasonsUpTo(seasons: Set<number>, countToken: string): void {
  const count = parseSeasonNumberToken(countToken);
  if (count === null || count < 1 || count > 99) {
    return;
  }
  for (let season = 1; season <= count; season += 1) {
    seasons.add(season);
  }
}

function singleSeasonNumberFromText(text: string): number | null {
  const scope = parseSeasonScope(text);
  if (!scope.allSeasons && scope.seasons.length === 1) {
    return scope.seasons[0] ?? null;
  }
  return null;
}

function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s._:：·—\-[\]()（）]+/g, "");
}
