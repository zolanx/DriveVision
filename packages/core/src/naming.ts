export const NAMING_FIELDS = [
  "titleZh",
  "titleEn",
  "year",
  "season",
  "episodeE",
  "episodeNumber",
  "episodeZh",
  "resolution",
  "source",
  "videoCodec",
  "audioCodec"
] as const;

export type NamingField = (typeof NAMING_FIELDS)[number];

export const MOVIE_NAMING_FIELDS = [
  "titleZh",
  "titleEn",
  "year",
  "resolution",
  "source",
  "videoCodec",
  "audioCodec"
] as const;

export type MovieNamingField = (typeof MOVIE_NAMING_FIELDS)[number];

export const EPISODE_PADDING_FIELDS = [
  "episodeE",
  "episodeNumber",
  "episodeZh"
] as const;

export type EpisodePaddingField = (typeof EPISODE_PADDING_FIELDS)[number];

export const NAMING_SEPARATORS = [".", "-", " "] as const;

export type NamingSeparator = (typeof NAMING_SEPARATORS)[number];

export interface NamingFieldPart {
  type: "field";
  value: NamingField;
}

export interface NamingSeparatorPart {
  type: "separator";
  value: NamingSeparator;
}

export type NamingPart = NamingFieldPart | NamingSeparatorPart;

export interface NamingValues {
  titleZh?: string | null;
  titleEn?: string | null;
  year?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  episodePadding?: 2 | 3;
  episodePaddingFields?: readonly EpisodePaddingField[];
  resolution?: string | null;
  source?: string | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
}

export interface VideoNameMetadata {
  resolution: string | null;
  source: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

const resolutionPatterns: Array<[RegExp, string]> = [
  [/\b(?:4320p|8k)\b/i, "4320p"],
  [/\b(?:2160p|4k)\b/i, "2160p"],
  [/\b1440p\b/i, "1440p"],
  [/\b1080p\b/i, "1080p"],
  [/\b1080i\b/i, "1080i"],
  [/\b720p\b/i, "720p"],
  [/\b576p\b/i, "576p"],
  [/\b480p\b/i, "480p"]
];

const sourcePatterns: Array<[RegExp, string]> = [
  [/\bWEB[ ._-]?DL\b/i, "WEB-DL"],
  [/\bWEB[ ._-]?Rip\b/i, "WEBRip"],
  [/\bBlu[ ._-]?Ray\b/i, "BluRay"],
  [/\bBD[ ._-]?Remux\b/i, "BDRemux"],
  [/\bBD[ ._-]?Rip\b/i, "BDRip"],
  [/\bRemux\b/i, "Remux"],
  [/\bHDTV\b/i, "HDTV"],
  [/\bHDRip\b/i, "HDRip"],
  [/\bDVDRip\b/i, "DVDRip"],
  [/\bWEB\b/i, "WEB"],
  [/\bHDTC\b/i, "HDTC"],
  [/\bCAM\b/i, "CAM"]
];

const videoCodecPatterns: Array<[RegExp, string]> = [
  [/\b(?:H[ ._-]?265|HEVC|X265)\b/i, "H265"],
  [/\b(?:H[ ._-]?264|AVC|X264)\b/i, "H264"],
  [/\bAV1\b/i, "AV1"],
  [/\bVP9\b/i, "VP9"],
  [/\bMPEG[ ._-]?2\b/i, "MPEG-2"],
  [/\bXviD\b/i, "XviD"],
  [/\bDivX\b/i, "DivX"]
];

const audioCodecPatterns: Array<[RegExp, string]> = [
  [/\bDTS[ ._-]?HD[ ._-]?MA\b/i, "DTS-HD MA"],
  [/\bDTS[ ._-]?HD[ ._-]?HR\b/i, "DTS-HD HR"],
  [/\bDTS[ ._-]?X\b/i, "DTS:X"],
  [/\bDTS\b/i, "DTS"],
  [/\bTRUE[ ._-]?HD\b/i, "TrueHD"],
  [
    /\b(?:E[ ._-]?AC[ ._-]?3|EAC3|DDP(?:[ ._-]?\d(?:[ ._-]?\d)?)?|DD\+)(?![A-Z0-9])/i,
    "E-AC-3"
  ],
  [/\b(?:AC[ ._-]?3|DD(?:[ ._-]?\d(?:[ ._-]?\d)?)?)(?![A-Z0-9])/i, "AC-3"],
  [/\bAAC\b/i, "AAC"],
  [/\bFLAC\b/i, "FLAC"],
  [/\bOpus\b/i, "Opus"],
  [/\bMP3\b/i, "MP3"],
  [/\b(?:LPCM|PCM)\b/i, "PCM"]
];

export function parseVideoNameMetadata(name: string): VideoNameMetadata {
  const stem = name.replace(/\.[^.]+$/, "");
  return {
    resolution: firstMatch(stem, resolutionPatterns),
    source: firstMatch(stem, sourcePatterns),
    videoCodec: firstMatch(stem, videoCodecPatterns),
    audioCodec: firstMatch(stem, audioCodecPatterns)
  };
}

export function buildNamingStem(
  parts: readonly NamingPart[],
  values: NamingValues
): string {
  const separators = new Set(
    parts
      .filter((part): part is NamingSeparatorPart => part.type === "separator")
      .map((part) => part.value)
  );
  const nodes: Array<
    { type: "field"; value: string | null } | { type: "separator"; value: string }
  > = parts.map((part) =>
    part.type === "field"
      ? {
          type: "field",
          value: normalizeFieldValue(
            namingFieldValue(part.value, values),
            separators
          )
        }
      : { type: "separator", value: part.value }
  );

  for (let index = 0; index < nodes.length; ) {
    const node = nodes[index];
    if (!node || node.type !== "field" || node.value) {
      index += 1;
      continue;
    }
    if (index > 0 && nodes[index - 1]?.type === "separator") {
      nodes.splice(index - 1, 2);
      index = Math.max(0, index - 2);
    } else if (nodes[index + 1]?.type === "separator") {
      nodes.splice(index, 2);
    } else {
      nodes.splice(index, 1);
    }
  }

  while (nodes[0]?.type === "separator") {
    nodes.shift();
  }
  while (nodes[nodes.length - 1]?.type === "separator") {
    nodes.pop();
  }

  return nodes.map((node) => node.value).filter(Boolean).join("");
}

export function namingFieldValue(field: NamingField, values: NamingValues): string | null {
  switch (field) {
    case "titleZh":
      return textValue(values.titleZh);
    case "titleEn":
      return textValue(values.titleEn);
    case "year":
      return typeof values.year === "number" && Number.isInteger(values.year) && values.year > 0
        ? String(values.year)
        : null;
    case "season":
      return hasSeason(values) ? `S${paddedNumber(values.seasonNumber, 2)}` : null;
    case "episodeE":
      return hasEpisode(values)
        ? `E${formatEpisodeNumber("episodeE", values)}`
        : null;
    case "episodeNumber":
      return hasEpisode(values) ? formatEpisodeNumber("episodeNumber", values) : null;
    case "episodeZh":
      return hasEpisode(values)
        ? `第 ${formatEpisodeNumber("episodeZh", values)} 集`
        : null;
    case "resolution":
      return textValue(values.resolution);
    case "source":
      return textValue(values.source);
    case "videoCodec":
      return textValue(values.videoCodec);
    case "audioCodec":
      return textValue(values.audioCodec);
  }
}

function firstMatch(value: string, patterns: Array<[RegExp, string]>): string | null {
  for (const [pattern, normalized] of patterns) {
    if (pattern.test(value)) {
      return normalized;
    }
  }
  return null;
}

function textValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function normalizeFieldValue(
  value: string | null,
  separators: ReadonlySet<NamingSeparator>
): string | null {
  if (!value) {
    return null;
  }
  let cleaned = value;
  for (const separator of separators) {
    if (separator !== " ") {
      cleaned = cleaned.split(separator).join(" ");
    }
  }
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  return normalized || null;
}

function hasSeason(values: NamingValues): boolean {
  return (
    typeof values.seasonNumber === "number" &&
    Number.isInteger(values.seasonNumber) &&
    values.seasonNumber > 0
  );
}

function hasEpisode(values: NamingValues): boolean {
  return (
    typeof values.episodeNumber === "number" &&
    Number.isInteger(values.episodeNumber) &&
    values.episodeNumber > 0
  );
}

function episodePadding(values: NamingValues): 2 | 3 {
  return values.episodePadding === 3 ? 3 : 2;
}

function formatEpisodeNumber(field: EpisodePaddingField, values: NamingValues): string {
  const value = String(values.episodeNumber);
  const shouldPad = values.episodePaddingFields?.includes(field) ?? true;
  return shouldPad ? value.padStart(episodePadding(values), "0") : value;
}

function paddedNumber(value: number | null | undefined, padding: number): string {
  return String(value).padStart(padding, "0");
}
