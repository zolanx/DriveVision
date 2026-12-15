import { describe, expect, it } from "vitest";
import {
  aggregateSourceSubscribedSeasons,
  canonicalSeasonsForSourceSeason,
  canonicalSeasonsForSourceSeasons,
  normalizeSeasonMappings,
  resolveSearchCardState,
  sourceSeasonsForCanonicalSeason,
  sourceSeasonsForCanonicalSeasons
} from "../src/cross-source";

const mappings = normalizeSeasonMappings([
  {
    sourceSeasonNumber: 1,
    canonicalSeasonNumbers: [1, 2]
  },
  {
    sourceSeasonNumber: 2,
    canonicalSeasonNumbers: [2]
  },
  {
    sourceSeasonNumber: 3,
    canonicalSeasonNumbers: [4]
  }
]);

describe("cross-source season mappings", () => {
  it("supports one-to-many and many-to-one mappings", () => {
    expect(canonicalSeasonsForSourceSeason(mappings, 1)).toEqual([1, 2]);
    expect(sourceSeasonsForCanonicalSeason(mappings, 2)).toEqual([1, 2]);
  });

  it("resolves season sets in both directions", () => {
    expect(canonicalSeasonsForSourceSeasons(mappings, [1, 3])).toEqual([
      1, 2, 4
    ]);
    expect(
      sourceSeasonsForCanonicalSeasons(mappings, [2, 4])
    ).toEqual([1, 2, 3]);
  });

  it("aggregates source subscribed seasons from canonical seasons", () => {
    expect(aggregateSourceSubscribedSeasons(mappings, [2])).toEqual([1, 2]);
    expect(aggregateSourceSubscribedSeasons(mappings, [4])).toEqual([3]);
    expect(aggregateSourceSubscribedSeasons(mappings, [3])).toEqual([]);
  });

  it("normalizes duplicate and invalid season entries", () => {
    expect(
      normalizeSeasonMappings([
        {
          sourceSeasonNumber: 2,
          canonicalSeasonNumbers: [3, 1, 3, 0]
        },
        {
          sourceSeasonNumber: 1,
          canonicalSeasonNumbers: [2]
        },
        {
          sourceSeasonNumber: 0,
          canonicalSeasonNumbers: [1]
        }
      ])
    ).toEqual([
      { sourceSeasonNumber: 1, canonicalSeasonNumbers: [2] },
      { sourceSeasonNumber: 2, canonicalSeasonNumbers: [1, 3] }
    ]);
  });
});

describe("search card state", () => {
  it("prioritizes full ingestion over an active subscription", () => {
    expect(
      resolveSearchCardState({ fullyIngested: true, subscribed: true })
    ).toBe("completed");
    expect(
      resolveSearchCardState({ fullyIngested: true, subscribed: false })
    ).toBe("completed");
    expect(
      resolveSearchCardState({ fullyIngested: false, subscribed: true })
    ).toBe("subscribed");
    expect(
      resolveSearchCardState({ fullyIngested: false, subscribed: false })
    ).toBe("none");
  });
});
