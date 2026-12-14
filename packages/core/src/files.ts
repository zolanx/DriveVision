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
  const chinese = base.match(/第\s*(\d{1,4})\s*[集话]/);
  if (chinese?.[1]) {
    return { seasonNumber: null, episodeNumber: Number(chinese[1]) };
  }
  const ep = base.match(/(?:^|[\s._([-])(?:E|EP)\s*(\d{1,4})(?:[\s._)\] -]|$)/i);
  if (ep?.[1]) {
    return { seasonNumber: null, episodeNumber: Number(ep[1]) };
  }
  const trailing = base.match(/(?:^|[\s._-])(\d{1,3})$/);
  if (trailing?.[1]) {
    return { seasonNumber: null, episodeNumber: Number(trailing[1]) };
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
    const fileSeason = parsed.seasonNumber ?? parseSeasonFromPath(file.path ?? "");
    if (fileSeason !== null && fileSeason !== seasonNumber) {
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
    const parsedSeason = parsed.seasonNumber ?? parseSeasonFromPath(file.path ?? "");
    if (parsedSeason !== null && parsedSeason !== seasonNumber) {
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
  return subtitles.filter((subtitle) => {
    if (options.languages && !subtitleLanguageAllowed(subtitle.name, options.languages)) {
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

export function episodeRangeMatches(range: string | null, episodes: number[]): boolean {
  if (!range) {
    return true;
  }
  const seasonEpisode = range.match(/^S(\d{1,2})E(\d{1,4})$/i);
  if (seasonEpisode?.[2]) {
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
  const span = range.match(/^(\d{1,4})-(\d{1,4})$/);
  return Boolean(span?.[1] && span[2] && Number(span[2]) > Number(span[1]));
}

export function selectShareFilesForTransfer<
  T extends { name: string; isDirectory: boolean }
>(files: T[], options: ShareFileSelection): T[] {
  const targetEpisodes = new Set(
    options.episodeNumbers.filter(
      (episode) => Number.isInteger(episode) && episode > 0
    )
  );
  return files.filter((file) => {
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
  const segments = path.split("/").filter(Boolean);
  for (const segment of [...segments].reverse()) {
    const patterns = [
      /(?:^|[\s._-])S(\d{1,2})(?:$|[\s._-])/i,
      /season[\s._-]*(\d{1,2})/i,
      /第\s*(\d{1,2})\s*季/,
      /^(\d{1,2})\s*季$/,
      /第\s*([一二三四五六七八九十])\s*季/,
      /^([一二三四五六七八九十])\s*季$/
    ];
    for (const pattern of patterns) {
      const match = segment.match(pattern);
      if (match?.[1]) {
        const seasonNumber = chineseSeasonNumber(match[1]);
        if (Number.isInteger(seasonNumber) && seasonNumber > 0) {
          return seasonNumber;
        }
      }
    }
  }
  return null;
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

function chineseSeasonNumber(value: string): number {
  const numeric = Number(value);
  if (Number.isInteger(numeric)) {
    return numeric;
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
    十: 10
  };
  return digits[value] ?? Number.NaN;
}

function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s._:：·—\-[\]()（）]+/g, "");
}
