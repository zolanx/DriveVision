import { describe, expect, it } from "vitest";
import { MediaIdentityResolver } from "../src/media-identity";
import type {
  MetadataAdapter,
  MetadataEpisode,
  MetadataMediaDetail,
  MetadataMediaSummary
} from "../src/metadata";

function summary(
  input: Partial<MetadataMediaSummary> &
    Pick<MetadataMediaSummary, "source" | "externalId" | "title" | "mediaType">
): MetadataMediaSummary {
  return {
    originalTitle: input.title,
    year: null,
    overview: "",
    posterPath: null,
    backdropPath: null,
    genreIds: [],
    popularity: 100,
    voteAverage: 8,
    ...input
  };
}

function detail(
  input: Partial<MetadataMediaDetail> &
    Pick<MetadataMediaDetail, "source" | "externalId" | "title" | "mediaType">
): MetadataMediaDetail {
  const date = input.year ? `${input.year}-01-01` : null;
  return {
    ...summary(input),
    genres: [],
    status: input.mediaType === "movie" ? "Released" : "Ended",
    releaseDate: date,
    runtime: null,
    numberOfSeasons: input.mediaType === "tv" ? 1 : 0,
    seasons:
      input.mediaType === "tv"
        ? [
            {
              seasonNumber: 1,
              title: "第 1 季",
              overview: "",
              airDate: date,
              episodeCount: 1,
              posterPath: null
            }
          ]
        : [],
    originalLanguage: "zh",
    countries: ["CN"],
    certifications: [],
    restricted: false,
    nextEpisodeToAir: null,
    lastEpisodeToAir: null,
    ...input
  };
}

function episode(
  seasonNumber: number,
  episodeNumber = 1
): MetadataEpisode {
  return {
    seasonNumber,
    episodeNumber,
    title: "第一集",
    overview: "",
    airDate: "2024-05-01",
    runtime: 45,
    stillPath: null
  };
}

function resolverFor(
  source: MetadataAdapter,
  canonical: MetadataAdapter,
  requested: string[] = []
): MediaIdentityResolver {
  return new MediaIdentityResolver((name) => {
    requested.push(name);
    if (name === "douban") {
      return source;
    }
    if (name === "tmdb") {
      return canonical;
    }
    return null;
  });
}

describe("MediaIdentityResolver", () => {
  it("prefers a source-supplied TMDB ID and skips title search", async () => {
    const detailIds: string[] = [];
    let searchCalls = 0;
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "26647117",
          title: "暴裂无声",
          mediaType: "movie",
          year: 2017,
          externalIds: { tmdb: "501" }
        });
      }
    };
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async search() {
        searchCalls += 1;
        return [];
      },
      async detail(mediaType, externalId) {
        detailIds.push(externalId);
        return detail({
          source: "tmdb",
          externalId,
          title: "暴裂无声",
          mediaType,
          year: 2017
        });
      }
    };

    const resolved = await resolverFor(source, canonical).resolveCanonical({
      metadataSource: "douban",
      mediaType: "movie",
      externalId: "26647117"
    });

    expect(searchCalls).toBe(0);
    expect(detailIds).toEqual(["501"]);
    expect(resolved).toMatchObject({
      canonicalExternalId: "501",
      canonicalMediaType: "movie",
      matchMethod: "tmdb_id",
      seasonMappings: []
    });
  });

  it("matches only a unique candidate by title, media type, and year", async () => {
    const detailIds: string[] = [];
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "100",
          title: "沙丘",
          originalTitle: "Dune",
          mediaType: "movie",
          year: 2021
        });
      }
    };
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async search(query) {
        expect(query).toBe("沙丘");
        return [
          summary({
            source: "tmdb",
            externalId: "tv-1",
            title: "沙丘",
            originalTitle: "Dune",
            mediaType: "tv",
            year: 2021
          }),
          summary({
            source: "tmdb",
            externalId: "old",
            title: "沙丘",
            originalTitle: "Dune",
            mediaType: "movie",
            year: 1984
          }),
          summary({
            source: "tmdb",
            externalId: "438631",
            title: "沙丘",
            originalTitle: "Dune",
            mediaType: "movie",
            year: 2021
          })
        ];
      },
      async detail(mediaType, externalId) {
        detailIds.push(externalId);
        return detail({
          source: "tmdb",
          externalId,
          title: "沙丘",
          originalTitle: "Dune",
          mediaType,
          year: 2021
        });
      }
    };

    const resolved = await resolverFor(source, canonical).resolveCanonical({
      metadataSource: "douban",
      mediaType: "movie",
      externalId: "100"
    });

    expect(detailIds).toEqual(["438631"]);
    expect(resolved).toMatchObject({
      canonicalExternalId: "438631",
      matchMethod: "title_year"
    });
  });

  it("rejects missing and ambiguous TMDB matches", async () => {
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "100",
          title: "沙丘",
          originalTitle: "Dune",
          mediaType: "movie",
          year: 2021
        });
      }
    };
    const matching = summary({
      source: "tmdb",
      externalId: "1",
      title: "沙丘",
      originalTitle: "Dune",
      mediaType: "movie",
      year: 2021
    });
    const missing = await resolverFor(source, {
      source: "tmdb",
      async search() {
        return [];
      },
      async detail() {
        throw new Error("detail should not be called");
      }
    }).resolveCanonical({
      metadataSource: "douban",
      mediaType: "movie",
      externalId: "100"
    }).catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(Error);
    expect((missing as Error).message).toMatch(/未能在 TMDB 唯一匹配/);

    const ambiguous = await resolverFor(source, {
      source: "tmdb",
      async search() {
        return [matching, { ...matching, externalId: "2" }];
      },
      async detail() {
        throw new Error("detail should not be called");
      }
    }).resolveCanonical({
      metadataSource: "douban",
      mediaType: "movie",
      externalId: "100"
    }).catch((error: unknown) => error);
    expect(ambiguous).toBeInstanceOf(Error);
    expect((ambiguous as Error).message).toMatch(/存在多个候选/);
  });

  it("resolves a movie subscription without consulting TMDB", async () => {
    const requested: string[] = [];
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "26647117",
          title: "暴裂无声",
          mediaType: "movie",
          year: 2017
        });
      }
    };
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async detail() {
        throw new Error("movie should not use TMDB");
      }
    };

    const resolved = await resolverFor(
      source,
      canonical,
      requested
    ).resolveSubscription({
      metadataSource: "douban",
      mediaType: "movie",
      externalId: "26647117",
      seasonNumbers: [0]
    });

    expect(requested).toEqual(["douban"]);
    expect(resolved).toEqual({
      mediaType: "movie",
      externalId: "26647117",
      title: "暴裂无声",
      year: 2017,
      seasons: []
    });
  });

  it("maps an explicit source season to the canonical season and episodes", async () => {
    const episodes = [episode(8)];
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "26584183",
          title: "权力的游戏 第八季",
          originalTitle: "Game of Thrones Season 8",
          mediaType: "tv",
          year: 2019,
          sourceSeasonNumber: 8,
          seasons: [
            {
              seasonNumber: 8,
              title: "权力的游戏 第八季",
              overview: "",
              airDate: "2019-04-14",
              episodeCount: 6,
              posterPath: null
            }
          ]
        });
      }
    };
    const canonicalSummary = summary({
      source: "tmdb",
      externalId: "1399",
      title: "权力的游戏",
      originalTitle: "Game of Thrones",
      mediaType: "tv",
      year: 2011
    });
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async search() {
        return [canonicalSummary];
      },
      async detail() {
        return detail({
          ...canonicalSummary,
          seasons: Array.from({ length: 8 }, (_, index) => ({
            seasonNumber: index + 1,
            title: `第 ${index + 1} 季`,
            overview: "",
            airDate:
              index === 7 ? "2019-04-14" : `${2011 + index}-04-17`,
            episodeCount: index === 7 ? episodes.length : 10,
            posterPath: null
          }))
        });
      },
      async season() {
        return episodes;
      }
    };
    const resolver = resolverFor(source, canonical);

    const canonicalResolution = await resolver.resolveCanonical({
      metadataSource: "douban",
      mediaType: "tv",
      externalId: "26584183"
    });
    expect(canonicalResolution.seasonMappings).toEqual([
      { sourceSeasonNumber: 8, canonicalSeasonNumbers: [8] }
    ]);

    const subscription = await resolver.resolveSubscription({
      metadataSource: "douban",
      mediaType: "tv",
      externalId: "26584183"
    });
    expect(subscription.seasons).toEqual([
      expect.objectContaining({
        seasonNumber: 8,
        episodeCount: 1,
        episodes
      })
    ]);
  });

  it("infers the canonical season instead of trusting a default source season", async () => {
    const episodes = [episode(2)];
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "9001",
          title: "年度剧集",
          originalTitle: "Annual Series",
          mediaType: "tv",
          year: 2024,
          sourceSeasonNumber: null,
          seasons: [
            {
              seasonNumber: 1,
              title: "年度剧集",
              overview: "",
              airDate: "2024-05-01",
              episodeCount: 1,
              posterPath: null
            }
          ]
        });
      }
    };
    const canonicalSummary = summary({
      source: "tmdb",
      externalId: "9001",
      title: "年度剧集",
      originalTitle: "Annual Series",
      mediaType: "tv",
      year: 2020
    });
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async search() {
        return [canonicalSummary];
      },
      async detail() {
        return detail({
          ...canonicalSummary,
          seasons: [
            {
              seasonNumber: 1,
              title: "第 1 季",
              overview: "",
              airDate: "2020-01-01",
              episodeCount: 8,
              posterPath: null
            },
            {
              seasonNumber: 2,
              title: "第 2 季",
              overview: "",
              airDate: "2024-05-01",
              episodeCount: episodes.length,
              posterPath: null
            }
          ]
        });
      },
      async season() {
        return episodes;
      }
    };
    const resolver = resolverFor(source, canonical);

    const canonicalResolution = await resolver.resolveCanonical({
      metadataSource: "douban",
      mediaType: "tv",
      externalId: "9001"
    });
    expect(canonicalResolution.seasonMappings).toEqual([
      { sourceSeasonNumber: 2, canonicalSeasonNumbers: [2] }
    ]);

    const subscription = await resolver.resolveSubscription({
      metadataSource: "douban",
      mediaType: "tv",
      externalId: "9001"
    });
    expect(subscription.seasons).toEqual([
      expect.objectContaining({ seasonNumber: 2, episodes })
    ]);
  });

  it("prefers the injected canonical season loader for TMDB subscriptions", async () => {
    let adapterSeasonCalls = 0;
    const loaded: Array<[string, number]> = [];
    const adapter: MetadataAdapter = {
      source: "tmdb",
      async detail(mediaType, externalId) {
        return detail({
          source: "tmdb",
          externalId,
          title: "测试剧",
          mediaType,
          year: 2024,
          seasons: [
            {
              seasonNumber: 1,
              title: "第 1 季",
              overview: "",
              airDate: "2024-01-01",
              episodeCount: 1,
              posterPath: null
            },
            {
              seasonNumber: 2,
              title: "第 2 季",
              overview: "",
              airDate: "2025-01-01",
              episodeCount: 1,
              posterPath: null
            }
          ]
        });
      },
      async season() {
        adapterSeasonCalls += 1;
        return [];
      }
    };
    const resolver = new MediaIdentityResolver(() => adapter, "tmdb", {
      async loadCanonicalSeason(externalId, seasonNumber) {
        loaded.push([externalId, seasonNumber]);
        return [episode(seasonNumber)];
      }
    });

    const subscription = await resolver.resolveSubscription({
      metadataSource: "tmdb",
      mediaType: "tv",
      externalId: "42",
      seasonNumbers: [2]
    });

    expect(adapterSeasonCalls).toBe(0);
    expect(loaded).toEqual([["42", 2]]);
    expect(subscription.seasons).toEqual([
      expect.objectContaining({
        seasonNumber: 2,
        episodeCount: 1,
        episodes: [episode(2)]
      })
    ]);
  });

  it("uses the injected canonical season loader for mapped source subscriptions", async () => {
    let adapterSeasonCalls = 0;
    const loaded: Array<[string, number]> = [];
    const source: MetadataAdapter = {
      source: "douban",
      async detail() {
        return detail({
          source: "douban",
          externalId: "9001",
          title: "年度剧集 第二季",
          mediaType: "tv",
          year: 2025,
          sourceSeasonNumber: 2,
          externalIds: { tmdb: "501" },
          seasons: [
            {
              seasonNumber: 2,
              title: "年度剧集 第二季",
              overview: "",
              airDate: "2025-01-01",
              episodeCount: 1,
              posterPath: null
            }
          ]
        });
      }
    };
    const canonical: MetadataAdapter = {
      source: "tmdb",
      async search() {
        return [];
      },
      async detail(mediaType, externalId) {
        return detail({
          source: "tmdb",
          externalId,
          title: "年度剧集",
          mediaType,
          year: 2024,
          seasons: [
            {
              seasonNumber: 1,
              title: "第 1 季",
              overview: "",
              airDate: "2024-01-01",
              episodeCount: 1,
              posterPath: null
            },
            {
              seasonNumber: 2,
              title: "第 2 季",
              overview: "",
              airDate: "2025-01-01",
              episodeCount: 1,
              posterPath: null
            }
          ]
        });
      },
      async season() {
        adapterSeasonCalls += 1;
        return [];
      }
    };
    const resolver = new MediaIdentityResolver(
      (name) => (name === "douban" ? source : canonical),
      "tmdb",
      {
        async loadCanonicalSeason(externalId, seasonNumber) {
          loaded.push([externalId, seasonNumber]);
          return [episode(seasonNumber)];
        }
      }
    );

    const subscription = await resolver.resolveSubscription({
      metadataSource: "douban",
      mediaType: "tv",
      externalId: "9001"
    });

    expect(adapterSeasonCalls).toBe(0);
    expect(loaded).toEqual([["501", 2]]);
    expect(subscription.seasons).toEqual([
      expect.objectContaining({
        seasonNumber: 2,
        episodeCount: 1,
        episodes: [episode(2)]
      })
    ]);
  });
});
