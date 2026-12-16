import { describe, expect, it } from "vitest";
import {
  buildMediaSearchQueries,
  searchQuerySeasonWarning
} from "../src/search-query";

describe("buildMediaSearchQueries", () => {
  it("starts with the bare title and omits seasons for a single-season show", () => {
    expect(
      buildMediaSearchQueries({
        title: "凡人修仙传",
        originalTitle: "A Record of a Mortal's Journey to Immortality",
        mediaType: "tv",
        seasonNumber: 1,
        numberOfSeasons: 1,
        year: 2020
      })
    ).toEqual(["凡人修仙传", "A Record of a Mortal's Journey to Immortality"]);
  });

  it("adds the season query before the original title for multi-season shows", () => {
    expect(
      buildMediaSearchQueries({
        title: "庆余年",
        originalTitle: null,
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 2
      })
    ).toEqual(["庆余年", "庆余年 第2季"]);
  });

  it("keeps the season query within the two presearch keywords", () => {
    expect(
      buildMediaSearchQueries({
        title: "纳米核心",
        originalTitle: "Nano Core",
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 3
      })
    ).toEqual(["纳米核心", "纳米核心 第2季", "Nano Core"]);
    expect(
      buildMediaSearchQueries({
        title: "纳米核心",
        originalTitle: "Nano Core",
        mediaType: "tv",
        seasonNumber: 3,
        numberOfSeasons: 3,
        missingEpisodes: [1, 2, 3, 4]
      })
    ).toEqual(["纳米核心", "纳米核心 第3季", "Nano Core"]);
    expect(
      buildMediaSearchQueries({
        title: "纳米核心",
        originalTitle: "Nano Core",
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 3,
        missingEpisodes: [5]
      }).slice(0, 2)
    ).toEqual(["纳米核心", "纳米核心 第2季 第5集"]);
  });

  it("keeps the target season when metadata reports one season", () => {
    expect(
      buildMediaSearchQueries({
        title: "纳米核心",
        originalTitle: "Nano Core",
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 1
      })
    ).toEqual(["纳米核心", "纳米核心 第2季", "Nano Core"]);
  });

  it("keeps movie year queries and removes duplicates", () => {
    expect(
      buildMediaSearchQueries({
        title: "沙丘 2",
        originalTitle: "沙丘 2",
        mediaType: "movie",
        seasonNumber: 0,
        numberOfSeasons: 0,
        year: 2024
      })
    ).toEqual(["沙丘 2", "沙丘 2 2024"]);
  });

  it("adds episode-specific queries when only a few episodes are missing", () => {
    expect(
      buildMediaSearchQueries({
        title: "庆余年",
        originalTitle: null,
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 2,
        missingEpisodes: [5, 6]
      })
    ).toEqual([
      "庆余年",
      "庆余年 第2季 第5集",
      "庆余年 第2季 第6集",
      "庆余年 第2季"
    ]);
  });

  it("does not add episode-specific queries when many episodes are missing", () => {
    expect(
      buildMediaSearchQueries({
        title: "庆余年",
        originalTitle: null,
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 2,
        missingEpisodes: [1, 2, 3, 4]
      })
    ).toEqual(["庆余年", "庆余年 第2季"]);
  });

  it("omits the season qualifier for single-season episode queries", () => {
    expect(
      buildMediaSearchQueries({
        title: "凡人修仙传",
        originalTitle: null,
        mediaType: "tv",
        seasonNumber: 1,
        numberOfSeasons: 1,
        missingEpisodes: [7]
      })
    ).toEqual(["凡人修仙传", "凡人修仙传 第7集"]);
  });

  it("puts episode-specific queries before the original title", () => {
    expect(
      buildMediaSearchQueries({
        title: "庆余年",
        originalTitle: "Joy of Life",
        mediaType: "tv",
        seasonNumber: 2,
        numberOfSeasons: 2,
        missingEpisodes: [5]
      }).slice(0, 2)
    ).toEqual(["庆余年", "庆余年 第2季 第5集"]);
  });
});

describe("searchQuerySeasonWarning", () => {
  it("rejects season suffixes for single-season shows", () => {
    expect(
      searchQuerySeasonWarning({
        query: "凡人修仙传 第一季",
        mediaType: "tv",
        numberOfSeasons: 1
      })
    ).toContain("只有一季");
  });

  it("allows one season suffix as a fallback for multi-season shows", () => {
    expect(
      searchQuerySeasonWarning({
        query: "庆余年 第二季",
        mediaType: "tv",
        numberOfSeasons: 2
      })
    ).toBeNull();
  });

  it("rejects multiple season suffixes", () => {
    expect(
      searchQuerySeasonWarning({
        query: "某剧 第一季 第二季",
        mediaType: "tv",
        numberOfSeasons: 2
      })
    ).toContain("多个季号");
  });

  it("does not constrain movie searches", () => {
    expect(
      searchQuerySeasonWarning({
        query: "沙丘 2024",
        mediaType: "movie",
        numberOfSeasons: 0
      })
    ).toBeNull();
  });
});
