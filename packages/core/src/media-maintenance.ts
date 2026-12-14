import {
  isVideoFile,
  normalizeStem,
  parseEpisodeFromFileName,
  parseSeasonFromPath,
  sourcePreferenceMatches
} from "./files";
import type { MediaType } from "./types";

export interface DedupeCandidateScore {
  sourceRank: number;
  targetAccount: boolean;
  accountRank: number;
  size: number;
  name: string;
  fileId: string;
}

export function sourcePreferenceRank(
  fileName: string,
  preferences: string[]
): number {
  const index = preferences.findIndex((preference) =>
    sourcePreferenceMatches(fileName, [preference])
  );
  return index >= 0 ? index : preferences.length;
}

export function compareDedupeCandidates(
  left: DedupeCandidateScore,
  right: DedupeCandidateScore
): number {
  return (
    left.sourceRank - right.sourceRank ||
    Number(right.targetAccount) - Number(left.targetAccount) ||
    left.accountRank - right.accountRank ||
    right.size - left.size ||
    left.name.localeCompare(right.name) ||
    left.fileId.localeCompare(right.fileId)
  );
}

export function pickPreferredCandidate<T extends DedupeCandidateScore>(
  candidates: T[]
): T | null {
  return [...candidates].sort(compareDedupeCandidates)[0] ?? null;
}

export function dedupeGroupKey(
  seasonNumber: number,
  episodeNumber: number
): string {
  return `${seasonNumber}:${episodeNumber}`;
}

export function groupByEpisode<
  T extends { seasonNumber: number; episodeNumber: number }
>(items: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = dedupeGroupKey(item.seasonNumber, item.episodeNumber);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return groups;
}

export function subtitleBelongsToVideo(
  subtitleName: string,
  videoName: string
): boolean {
  const videoTokens = subtitleComparableTokens(videoName);
  const subtitleTokens = subtitleComparableTokens(subtitleName);
  if (videoTokens.length === 0 || subtitleTokens.length === 0) {
    return false;
  }
  return isTokenPrefix(subtitleTokens, videoTokens) ||
    isTokenPrefix(videoTokens, subtitleTokens);
}

export function maintenanceEpisodeNumber(
  file: { name: string; path?: string },
  mediaType: MediaType,
  seasonNumber: number,
  knownEpisodes?: Set<number> | number[]
): number | null {
  if (!isVideoFile(file.name)) {
    return null;
  }
  if (mediaType === "movie") {
    return 0;
  }
  const parsed = parseEpisodeFromFileName(file.name);
  if (!parsed) {
    return null;
  }
  const fileSeason =
    parsed.seasonNumber ?? parseSeasonFromPath(file.path ?? "");
  if (fileSeason !== null && fileSeason !== seasonNumber) {
    return null;
  }
  const known =
    knownEpisodes instanceof Set
      ? knownEpisodes
      : knownEpisodes
        ? new Set(knownEpisodes)
        : null;
  if (known && !known.has(parsed.episodeNumber)) {
    return null;
  }
  return parsed.episodeNumber;
}

export type MaintenanceTaskStatus =
  | "succeeded"
  | "partial_failed"
  | "failed";

export function maintenanceStatusFromStats(stats: {
  failed: number;
  accountsScanned: number;
  foldersScanned: number;
  groupsScanned: number;
}): MaintenanceTaskStatus {
  if (stats.failed === 0) {
    return "succeeded";
  }
  if (
    stats.accountsScanned > 0 ||
    stats.foldersScanned > 0 ||
    stats.groupsScanned > 0
  ) {
    return "partial_failed";
  }
  return "failed";
}

export function maintenanceWorkStatus(
  statuses: MaintenanceTaskStatus[]
): MaintenanceTaskStatus {
  if (statuses.length === 0) {
    return "failed";
  }
  if (statuses.every((status) => status === "succeeded")) {
    return "succeeded";
  }
  if (statuses.every((status) => status === "failed")) {
    return "failed";
  }
  return "partial_failed";
}

const SUBTITLE_LANGUAGE_TOKENS = new Set([
  "zh",
  "cn",
  "tw",
  "hk",
  "chs",
  "cht",
  "sc",
  "tc",
  "eng",
  "en",
  "ja",
  "jp",
  "jpn",
  "kor",
  "ko",
  "fr",
  "fra",
  "fre",
  "de",
  "deu",
  "ger",
  "und",
  "简体",
  "繁体",
  "简中",
  "繁中"
]);

function subtitleComparableTokens(name: string): string[] {
  return normalizeStem(name)
    .split(" ")
    .filter((token) => token && !SUBTITLE_LANGUAGE_TOKENS.has(token));
}

function isTokenPrefix(prefix: string[], value: string[]): boolean {
  return (
    prefix.length <= value.length &&
    prefix.every((token, index) => token === value[index])
  );
}
