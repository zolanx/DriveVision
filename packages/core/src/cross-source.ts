import type { MetadataSeasonMapping } from "./metadata";

export type MediaLinkStatus = "linked" | "unlinked" | "conflict";
export type SearchCardState = "completed" | "subscribed" | "none";

export interface CanonicalSeasonMapping {
  sourceSeasonNumber: number;
  canonicalSeasonNumbers: number[];
}

export function normalizeSeasonMappings(
  mappings: readonly (MetadataSeasonMapping | CanonicalSeasonMapping)[]
): CanonicalSeasonMapping[] {
  const bySource = new Map<number, Set<number>>();
  for (const mapping of mappings) {
    if (
      !Number.isInteger(mapping.sourceSeasonNumber) ||
      mapping.sourceSeasonNumber <= 0
    ) {
      continue;
    }
    const canonical = bySource.get(mapping.sourceSeasonNumber) ?? new Set<number>();
    for (const season of mapping.canonicalSeasonNumbers) {
      if (Number.isInteger(season) && season > 0) {
        canonical.add(season);
      }
    }
    if (canonical.size > 0) {
      bySource.set(mapping.sourceSeasonNumber, canonical);
    }
  }
  return [...bySource.entries()]
    .map(([sourceSeasonNumber, canonical]) => ({
      sourceSeasonNumber,
      canonicalSeasonNumbers: [...canonical].sort((left, right) => left - right)
    }))
    .sort((left, right) => left.sourceSeasonNumber - right.sourceSeasonNumber);
}

export function canonicalSeasonsForSourceSeason(
  mappings: readonly CanonicalSeasonMapping[],
  sourceSeasonNumber: number
): number[] {
  return (
    mappings.find(
      (mapping) => mapping.sourceSeasonNumber === sourceSeasonNumber
    )?.canonicalSeasonNumbers ?? []
  );
}

export function canonicalSeasonsForSourceSeasons(
  mappings: readonly CanonicalSeasonMapping[],
  sourceSeasonNumbers: readonly number[]
): number[] {
  const wanted = new Set(sourceSeasonNumbers);
  const result = new Set<number>();
  for (const mapping of mappings) {
    if (!wanted.has(mapping.sourceSeasonNumber)) {
      continue;
    }
    for (const season of mapping.canonicalSeasonNumbers) {
      result.add(season);
    }
  }
  return [...result].sort((left, right) => left - right);
}

export function sourceSeasonsForCanonicalSeason(
  mappings: readonly CanonicalSeasonMapping[],
  canonicalSeasonNumber: number
): number[] {
  return mappings
    .filter((mapping) =>
      mapping.canonicalSeasonNumbers.includes(canonicalSeasonNumber)
    )
    .map((mapping) => mapping.sourceSeasonNumber)
    .sort((left, right) => left - right);
}

export function sourceSeasonsForCanonicalSeasons(
  mappings: readonly CanonicalSeasonMapping[],
  canonicalSeasonNumbers: readonly number[]
): number[] {
  const wanted = new Set(canonicalSeasonNumbers);
  const result = new Set<number>();
  for (const mapping of mappings) {
    if (
      mapping.canonicalSeasonNumbers.some((season) => wanted.has(season))
    ) {
      result.add(mapping.sourceSeasonNumber);
    }
  }
  return [...result].sort((left, right) => left - right);
}

export function aggregateSourceSubscribedSeasons(
  mappings: readonly CanonicalSeasonMapping[],
  canonicalSubscribedSeasons: readonly number[]
): number[] {
  const subscribed = new Set(canonicalSubscribedSeasons);
  return mappings
    .filter((mapping) =>
      mapping.canonicalSeasonNumbers.some((season) => subscribed.has(season))
    )
    .map((mapping) => mapping.sourceSeasonNumber)
    .sort((left, right) => left - right);
}

export function resolveSearchCardState(input: {
  fullyIngested: boolean;
  subscribed: boolean;
}): SearchCardState {
  if (input.fullyIngested) {
    return "completed";
  }
  if (input.subscribed) {
    return "subscribed";
  }
  return "none";
}
