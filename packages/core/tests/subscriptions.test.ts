import { describe, expect, it } from "vitest";
import {
  assertValidSeasonNumbers,
  computeEpisodeCoverage,
  isFullyIngested,
  isSeriesFinished,
  planSubscriptionReconciliation,
  summarizeMediaLibraryProgress,
  subscriptionSubscriberLabel,
  subscriptionShouldComplete
} from "../src/subscriptions";
import { DOUBAN_WISH_PLUGIN_ID } from "../src/douban-wish";

const episodes = [
  { seasonNumber: 1, episodeNumber: 1, airDate: "2026-01-01" },
  { seasonNumber: 1, episodeNumber: 2, airDate: "2026-01-08" },
  { seasonNumber: 1, episodeNumber: 3, airDate: "2099-01-01" }
];

describe("episode coverage", () => {
  it("only treats aired episodes as missing", () => {
    const result = computeEpisodeCoverage({
      episodes,
      coverage: [{ seasonNumber: 1, episodeNumber: 1, state: "ingested" }],
      today: new Date("2026-02-01T00:00:00Z")
    });
    expect(result.aired).toHaveLength(2);
    expect(result.missing).toEqual([{ seasonNumber: 1, episodeNumber: 2, airDate: "2026-01-08" }]);
  });

  it("counts ahead as covered", () => {
    const result = computeEpisodeCoverage({
      episodes: episodes.slice(0, 2),
      coverage: [{ seasonNumber: 1, episodeNumber: 2, state: "ahead" }],
      today: new Date("2026-02-01T00:00:00Z")
    });
    expect(result.covered).toHaveLength(1);
    expect(result.missing).toHaveLength(1);
  });
});

describe("subscription completion", () => {
  it("keeps an ongoing series active even when all aired episodes exist", () => {
    expect(
      subscriptionShouldComplete({
        mediaType: "tv",
        releaseDate: "2026-01-01",
        metadataStatus: "Returning Series",
        episodes,
        coverage: [
          { seasonNumber: 1, episodeNumber: 1, state: "ingested" },
          { seasonNumber: 1, episodeNumber: 2, state: "ingested" }
        ],
        seasonNumber: 1,
        today: new Date("2026-02-01T00:00:00Z")
      })
    ).toBe(false);
  });

  it("completes an ended series after every aired episode is covered", () => {
    expect(
      subscriptionShouldComplete({
        mediaType: "tv",
        releaseDate: "2026-01-01",
        metadataStatus: "Ended",
        episodes,
        coverage: [
          { seasonNumber: 1, episodeNumber: 1, state: "ingested" },
          { seasonNumber: 1, episodeNumber: 2, state: "ingested" }
        ],
        seasonNumber: 1,
        today: new Date("2026-02-01T00:00:00Z")
      })
    ).toBe(true);
  });

  it("completes a released movie only when covered", () => {
    const base = {
      mediaType: "movie" as const,
      releaseDate: "2026-01-01",
      metadataStatus: "Released",
      episodes: [],
      coverage: [{ seasonNumber: 0, episodeNumber: 0, state: "ingested" as const }],
      seasonNumber: 0,
      today: new Date("2026-02-01T00:00:00Z")
    };
    expect(subscriptionShouldComplete(base)).toBe(true);
    expect(subscriptionShouldComplete({ ...base, coverage: [] })).toBe(false);
  });

  it("recognizes cancelled shows and validates season inputs", () => {
    expect(isSeriesFinished("Canceled")).toBe(true);
    expect(isSeriesFinished("已完结")).toBe(true);
    expect(isSeriesFinished("已取消")).toBe(true);
    expect(isSeriesFinished("连载中")).toBe(false);
    expect(() => assertValidSeasonNumbers("movie", [0])).not.toThrow();
    expect(() => assertValidSeasonNumbers("tv", [2, 1])).not.toThrow();
    expect(() => assertValidSeasonNumbers("tv", [])).toThrow();
    expect(() => assertValidSeasonNumbers("movie", [1])).toThrow();
  });
});

describe("full library ingestion", () => {
  it("treats a movie as fully ingested when its coverage exists", () => {
    expect(
      isFullyIngested({
        mediaType: "movie",
        metadataStatus: "Released",
        episodes: [],
        coverage: [{ seasonNumber: 0, episodeNumber: 0, state: "ingested" }]
      })
    ).toBe(true);
    expect(
      isFullyIngested({
        mediaType: "movie",
        metadataStatus: "Released",
        episodes: [],
        coverage: []
      })
    ).toBe(false);
  });

  it("requires a finished series and all aired regular episodes covered", () => {
    const base = {
      mediaType: "tv" as const,
      metadataStatus: "Ended",
      episodes: [
        { seasonNumber: 1, episodeNumber: 1, airDate: "2026-01-01" },
        { seasonNumber: 1, episodeNumber: 2, airDate: "2026-01-08" },
        { seasonNumber: 1, episodeNumber: 3, airDate: "2099-01-01" }
      ],
      coverage: [
        { seasonNumber: 1, episodeNumber: 1, state: "ingested" as const },
        { seasonNumber: 1, episodeNumber: 2, state: "ahead" as const }
      ],
      today: new Date("2026-02-01T00:00:00Z")
    };
    expect(isFullyIngested(base)).toBe(true);
    expect(
      isFullyIngested({ ...base, metadataStatus: "Returning Series" })
    ).toBe(false);
    expect(
      isFullyIngested({
        ...base,
        coverage: base.coverage.slice(0, 1)
      })
    ).toBe(false);
  });

  it("excludes specials and ignored seasons from full ingestion", () => {
    const base = {
      mediaType: "tv" as const,
      metadataStatus: "Ended",
      episodes: [
        { seasonNumber: 0, episodeNumber: 1, airDate: "2025-01-01" },
        { seasonNumber: 1, episodeNumber: 1, airDate: "2026-01-01" },
        { seasonNumber: 2, episodeNumber: 1, airDate: "2026-02-01" }
      ],
      coverage: [
        { seasonNumber: 1, episodeNumber: 1, state: "ingested" as const }
      ],
      ignoredSeasonNumbers: [2],
      today: new Date("2026-03-01T00:00:00Z")
    };
    expect(isFullyIngested(base)).toBe(true);
    expect(
      isFullyIngested({ ...base, ignoredSeasonNumbers: [] })
    ).toBe(false);
  });
});

describe("media library progress", () => {
  it("counts covered episodes against total episodes excluding ignored", () => {
    expect(
      summarizeMediaLibraryProgress([
        {
          totalEpisodes: 10,
          coveredEpisodes: 7,
          ignoredEpisodes: 3
        }
      ])
    ).toEqual({ covered: 7, total: 7 });
  });

  it("includes ahead episodes without letting progress exceed the denominator", () => {
    expect(
      summarizeMediaLibraryProgress([
        {
          totalEpisodes: 2,
          coveredEpisodes: 3,
          ignoredEpisodes: 0
        }
      ])
    ).toEqual({ covered: 3, total: 3 });
  });
});

describe("subscription subscriber labels", () => {
  it("uses the system account nickname for system subscriptions", () => {
    expect(subscriptionSubscriberLabel("system", "admin")).toBe("admin");
  });

  it("falls back to the current account for legacy system subscriptions", () => {
    expect(subscriptionSubscriberLabel("system", null, "admin")).toBe("admin");
  });

  it("prefixes douban wish subscribers with the source", () => {
    expect(
      subscriptionSubscriberLabel(DOUBAN_WISH_PLUGIN_ID, "阿北")
    ).toBe("豆瓣想看[阿北]");
  });
});

describe("subscription reconciliation", () => {
  it("plans creates, removals, and unchanged seasons", () => {
    expect(
      planSubscriptionReconciliation({
        mediaType: "tv",
        existingSeasons: [1, 2],
        desired: [
          { seasonNumber: 1, subscribed: true },
          { seasonNumber: 2, subscribed: false },
          { seasonNumber: 3, subscribed: true },
          { seasonNumber: 4, subscribed: false }
        ]
      })
    ).toEqual({
      create: [3],
      remove: [2],
      unchanged: [1, 4]
    });
  });

  it("rejects movie reconciliation and duplicate toggles", () => {
    expect(() =>
      planSubscriptionReconciliation({
        mediaType: "movie",
        existingSeasons: [],
        desired: [{ seasonNumber: 1, subscribed: true }]
      })
    ).toThrow();
    expect(() =>
      planSubscriptionReconciliation({
        mediaType: "tv",
        existingSeasons: [],
        desired: [
          { seasonNumber: 1, subscribed: true },
          { seasonNumber: 1, subscribed: false }
        ]
      })
    ).toThrow();
  });
});
