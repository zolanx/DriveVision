import { describe, expect, it } from "vitest";
import {
  DOUBAN_METADATA_SOURCE,
  doubanMetadataConfigSchema,
  doubanMetadataProvider,
  type DoubanMetadataConfig
} from "../src/metadata-douban";
import { metadataProviderRegistry } from "../src/metadata-builtins";
import type {
  MetadataClient,
  MetadataClientContext,
  MetadataEpisode,
  MetadataMediaDetail,
  MetadataMediaSummary
} from "../src/metadata";

const config: DoubanMetadataConfig = doubanMetadataConfigSchema.parse({});

function clientWith(
  handler: (url: URL) => unknown,
  context?: Omit<MetadataClientContext, "fetchImpl">
) {
  return doubanMetadataProvider.createClient(config, {
    fetchImpl: async (input) => {
      const url = input instanceof URL ? input : new URL(String(input));
      return new Response(JSON.stringify(handler(url)), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    },
    ...context
  });
}

function tmdbSummary(
  input: Partial<MetadataMediaSummary> &
    Pick<MetadataMediaSummary, "externalId" | "title" | "mediaType">
): MetadataMediaSummary {
  return {
    source: "tmdb",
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

function tmdbDetail(
  summary: MetadataMediaSummary,
  input: Partial<MetadataMediaDetail> = {}
): MetadataMediaDetail {
  const date = summary.year ? `${summary.year}-01-01` : null;
  return {
    ...summary,
    genres: [],
    status: summary.mediaType === "movie" ? "Released" : "Ended",
    releaseDate: date,
    runtime: null,
    numberOfSeasons: summary.mediaType === "tv" ? 1 : 0,
    seasons:
      summary.mediaType === "tv"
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

describe("Douban metadata provider", () => {
  it("is registered as an optional built-in metadata provider", () => {
    expect(metadataProviderRegistry.require(DOUBAN_METADATA_SOURCE)).toBe(
      doubanMetadataProvider
    );
    expect(doubanMetadataProvider.manifest.required).toBe(false);
    expect(doubanMetadataProvider.manifest.capabilities.season).toBe(true);
  });

  it("filters search results to movie and tv subjects", async () => {
    const client = clientWith((url) => {
      expect(url.pathname).toBe("/rexxar/api/v2/search/subjects");
      expect(url.searchParams.get("q")).toBe("权力的游戏");
      return {
        subjects: {
          items: [
            {
              target_type: "tv",
              target: {
                id: "26584183",
                title: "权力的游戏 第八季",
                year: "2019",
                uri: "douban://douban.com/tv/26584183",
                cover_url: "https://img.example.com/poster.jpg",
                rating: { value: 6, count: 312233 }
              }
            },
            {
              target_type: "movie",
              target: {
                id: "26647117",
                title: "暴裂无声",
                year: "2017",
                uri: "douban://douban.com/movie/26647117"
              }
            },
            {
              target_type: "subject_collection",
              target: {
                id: "ECGEHCH2Q",
                title: "权力的游戏",
                uri: "douban://douban.com/subject_collection/ECGEHCH2Q"
              }
            }
          ]
        }
      };
    });

    const results = await client.search?.("权力的游戏");
    expect(results).toHaveLength(2);
    expect(results?.[0]).toMatchObject({
      source: DOUBAN_METADATA_SOURCE,
      externalId: "26584183",
      mediaType: "tv",
      title: "权力的游戏 第八季",
      year: 2019,
      voteAverage: 6
    });
    expect(results?.[1]?.mediaType).toBe("movie");
  });

  it("maps movie details into catalog-ready fields", async () => {
    const client = clientWith(() => ({
      id: 26647117,
      title: "暴裂无声",
      original_title: "",
      aka: ["Villain", "寻山"],
      year: "2017",
      type: "movie",
      is_tv: false,
      durations: ["120分钟"],
      countries: ["中国大陆"],
      languages: ["汉语普通话"],
      genres: ["剧情", "悬疑", "犯罪"],
      cover_url: "https://img2.doubanio.com/poster.jpg",
      intro: "一个矿工寻找儿子的故事。",
      rating: { count: 553096, value: 8.2 },
      pubdate: ["2018-04-04(中国大陆)"],
      episodes_count: 0,
      directors: [{ id: "1001", name: "导演甲" }],
      writers: [{ id: "1002", name: "编剧乙" }],
      actors: [
        {
          id: "1003",
          name: "演员丙",
          character: "矿工",
          avatar: { url: "https://img.example.com/actor.jpg" }
        }
      ]
    }));

    const detail = await client.detail?.("movie", "26647117");
    expect(detail).toMatchObject({
      source: "douban",
      externalId: "26647117",
      mediaType: "movie",
      title: "暴裂无声",
      originalTitle: "Villain",
      year: 2017,
      releaseDate: "2018-04-04",
      runtime: 120,
      numberOfSeasons: 0,
      originalLanguage: "zh",
      countries: ["CN"],
      genreIds: [18, 9648, 80],
      posterPath: "https://img2.doubanio.com/poster.jpg",
      popularity: 553096,
      voteAverage: 8.2,
      ratingCount: 553096
    });
    expect(detail?.seasons).toEqual([]);
    expect(detail?.genres.map((genre) => genre.id)).toEqual([18, 9648, 80]);
    expect(detail?.credits).toEqual({
      directors: [
        { id: "1001", name: "导演甲", role: null, avatarPath: null }
      ],
      writers: [
        { id: "1002", name: "编剧乙", role: null, avatarPath: null }
      ],
      cast: [
        {
          id: "1003",
          name: "演员丙",
          role: "矿工",
          avatarPath: "https://img.example.com/actor.jpg"
        }
      ]
    });
  });

  it("maps Douban TV details and exposes subscription resolution", async () => {
    const client = clientWith(() => ({
      id: "26584183",
      title: "权力的游戏 第八季",
      original_title: "Game of Thrones Season 8",
      year: "2019",
      type: "tv",
      is_tv: true,
      durations: ["60分钟(E1-E2)", "80分钟(E3-E6)"],
      countries: ["美国"],
      languages: ["英语"],
      genres: ["剧情", "奇幻", "冒险"],
      cover_url: "https://img9.doubanio.com/poster.jpg",
      intro: "临冬城大战一触即发。",
      rating: { count: 312233, value: 6 },
      pubdate: ["2019-04-14(美国)"],
      episodes_count: 6,
      last_episode_number: 6
    }));

    const detail = await client.detail?.("tv", "26584183");
    expect(detail).toMatchObject({
      mediaType: "tv",
      status: "已完结",
      runtime: null,
      numberOfSeasons: 1,
      originalLanguage: "en",
      countries: ["US"]
    });
    expect(detail?.seasons).toEqual([
      {
        seasonNumber: 8,
        title: "权力的游戏 第八季",
        overview: "",
        airDate: "2019-04-14",
        episodeCount: 6,
        posterPath: "https://img9.doubanio.com/poster.jpg"
      }
    ]);
    expect(client.season).toBeTypeOf("function");
  });

  it("resolves a Douban TV subscription through TMDB while keeping Douban identity", async () => {
    const episodes: MetadataEpisode[] = Array.from({ length: 6 }, (_, index) => ({
      seasonNumber: 8,
      episodeNumber: index + 1,
      title: `第 ${index + 1} 集`,
      overview: "",
      airDate: `2019-04-${String(14 + index).padStart(2, "0")}`,
      runtime: 60,
      stillPath: null
    }));
    const tmdbSummary: MetadataMediaSummary = {
      source: "tmdb",
      externalId: "1399",
      mediaType: "tv",
      title: "权力的游戏",
      originalTitle: "Game of Thrones",
      year: 2011,
      overview: "",
      posterPath: null,
      backdropPath: null,
      genreIds: [],
      popularity: 100,
      voteAverage: 8.4
    };
    const tmdbDetail: MetadataMediaDetail = {
      ...tmdbSummary,
      genres: [],
      status: "Ended",
      releaseDate: "2011-04-17",
      runtime: null,
      numberOfSeasons: 8,
      seasons: [
        {
          seasonNumber: 8,
          title: "第 8 季",
          overview: "",
          airDate: "2019-04-14",
          episodeCount: 6,
          posterPath: null
        }
      ],
      originalLanguage: "en",
      countries: ["US"],
      certifications: [],
      restricted: false,
      nextEpisodeToAir: null,
      lastEpisodeToAir: null
    };
    const tmdbClient: MetadataClient = {
      source: "tmdb",
      async search() {
        return [tmdbSummary];
      },
      async detail() {
        return tmdbDetail;
      },
      async season() {
        return episodes;
      }
    };
    const client = clientWith(
      () => ({
        id: "26584183",
        title: "权力的游戏 第八季",
        original_title: "Game of Thrones Season 8",
        year: "2019",
        type: "tv",
        is_tv: true,
        episodes_count: 6,
        last_episode_number: 6,
        pubdate: ["2019-04-14(美国)"]
      }),
      {
        resolveMetadataClient: (source) => {
          expect(source).toBe("tmdb");
          return tmdbClient;
        }
      }
    );

    const resolved = await client.resolveSubscription?.({
      mediaType: "tv",
      externalId: "26584183"
    });
    expect(resolved).toMatchObject({
      mediaType: "tv",
      externalId: "26584183",
      title: "权力的游戏 第八季",
      year: 2019
    });
    expect(resolved?.seasons).toHaveLength(1);
    expect(resolved?.seasons[0]).toMatchObject({
      seasonNumber: 8,
      episodeCount: 6,
      airDate: "2019-04-14"
    });
    expect(resolved?.seasons[0]?.episodes).toEqual(episodes);
  });

  it("resolves a Douban movie subscription without TMDB", async () => {
    let resolveClientCalled = false;
    const client = clientWith(
      () => ({
        id: "26647117",
        title: "暴裂无声",
        year: "2017",
        type: "movie",
        is_tv: false,
        durations: ["120分钟"],
        pubdate: ["2018-04-04(中国大陆)"]
      }),
      {
        resolveMetadataClient: () => {
          resolveClientCalled = true;
          throw new Error("movie should not use TMDB");
        }
      }
    );

    const resolved = await client.resolveSubscription?.({
      mediaType: "movie",
      externalId: "26647117",
      seasonNumbers: [0]
    });
    expect(resolveClientCalled).toBe(false);
    expect(resolved).toEqual({
      mediaType: "movie",
      externalId: "26647117",
      title: "暴裂无声",
      year: 2017,
      seasons: []
    });
  });

  it("selects the matching TMDB season by year when the Douban title has no season", async () => {
    const episodes: MetadataEpisode[] = [
      {
        seasonNumber: 2,
        episodeNumber: 1,
        title: "第一集",
        overview: "",
        airDate: "2024-05-01",
        runtime: 45,
        stillPath: null
      }
    ];
    const tmdbSummary: MetadataMediaSummary = {
      source: "tmdb",
      externalId: "9001",
      mediaType: "tv",
      title: "年度剧集",
      originalTitle: "Annual Series",
      year: 2024,
      overview: "",
      posterPath: null,
      backdropPath: null,
      genreIds: [],
      popularity: 100,
      voteAverage: 8
    };
    const tmdbDetail: MetadataMediaDetail = {
      ...tmdbSummary,
      genres: [],
      status: "Ended",
      releaseDate: "2020-01-01",
      runtime: null,
      numberOfSeasons: 2,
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
          episodeCount: 1,
          posterPath: null
        }
      ],
      originalLanguage: "zh",
      countries: ["CN"],
      certifications: [],
      restricted: false,
      nextEpisodeToAir: null,
      lastEpisodeToAir: null
    };
    const tmdbClient: MetadataClient = {
      source: "tmdb",
      async search() {
        return [tmdbSummary];
      },
      async detail() {
        return tmdbDetail;
      },
      async season(_externalId, seasonNumber) {
        return episodes.filter(
          (episode) => episode.seasonNumber === seasonNumber
        );
      }
    };
    const client = clientWith(
      () => ({
        id: "9001",
        title: "年度剧集",
        original_title: "Annual Series",
        year: "2024",
        type: "tv",
        is_tv: true,
        episodes_count: 1,
        pubdate: ["2024-05-01(中国大陆)"]
      }),
      {
        resolveMetadataClient: () => tmdbClient
      }
    );

    const resolved = await client.resolveSubscription?.({
      mediaType: "tv",
      externalId: "9001"
    });
    expect(resolved?.seasons).toEqual([
      expect.objectContaining({
        seasonNumber: 2,
        episodeCount: 1,
        episodes
      })
    ]);
    expect(await client.season?.("9001", 2)).toEqual(episodes);
    await expect(
      client.resolveSubscription?.({
        mediaType: "tv",
        externalId: "9001",
        seasonNumbers: [1]
      })
    ).rejects.toThrow(/第 2 季/);
  });

  it("prefers a Douban-supplied TMDB ID during subscription resolution", async () => {
    const episodes: MetadataEpisode[] = [
      {
        seasonNumber: 2,
        episodeNumber: 1,
        title: "第一集",
        overview: "",
        airDate: "2024-05-01",
        runtime: 45,
        stillPath: null
      }
    ];
    const summary = tmdbSummary({
      externalId: "9001",
      title: "年度剧集",
      originalTitle: "Annual Series",
      mediaType: "tv",
      year: 2020
    });
    const detail = tmdbDetail(summary, {
      numberOfSeasons: 2,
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
          episodeCount: 1,
          posterPath: null
        }
      ]
    });
    let searchCalls = 0;
    const detailIds: string[] = [];
    const tmdbClient: MetadataClient = {
      source: "tmdb",
      async search() {
        searchCalls += 1;
        return [summary];
      },
      async detail(_mediaType, externalId) {
        detailIds.push(externalId);
        return detail;
      },
      async season(_externalId, seasonNumber) {
        return episodes.filter(
          (episode) => episode.seasonNumber === seasonNumber
        );
      }
    };
    const client = clientWith(
      () => ({
        id: "9001",
        tmdb_id: "9001",
        title: "年度剧集 第二季",
        original_title: "Annual Series Season 2",
        year: "2024",
        type: "tv",
        is_tv: true,
        episodes_count: 1,
        last_episode_number: 1,
        pubdate: ["2024-05-01(美国)"]
      }),
      {
        resolveMetadataClient: () => tmdbClient
      }
    );

    const resolved = await client.resolveSubscription?.({
      mediaType: "tv",
      externalId: "9001"
    });
    expect(searchCalls).toBe(0);
    expect(detailIds).toEqual(["9001"]);
    expect(resolved?.seasons[0]).toMatchObject({
      seasonNumber: 2,
      episodeCount: 1,
      episodes
    });
  });

  it("matches a unique TMDB candidate by title, type, and year", async () => {
    const summary = tmdbSummary({
      externalId: "501",
      title: "暴裂无声",
      originalTitle: "Wrath of Silence",
      mediaType: "movie",
      year: 2017
    });
    const detail = tmdbDetail(summary, {
      status: "Released",
      releaseDate: "2018-04-04"
    });
    const detailIds: string[] = [];
    const tmdbClient: MetadataClient = {
      source: "tmdb",
      async search(query) {
        expect(query).toBe("暴裂无声");
        return [
          tmdbSummary({
            externalId: "999",
            title: "暴裂无声",
            mediaType: "tv",
            year: 2017
          }),
          summary
        ];
      },
      async detail(_mediaType, externalId) {
        detailIds.push(externalId);
        return detail;
      }
    };
    const client = clientWith(
      () => ({
        id: "26647117",
        title: "暴裂无声",
        original_title: "Wrath of Silence",
        year: "2017",
        type: "movie",
        is_tv: false
      }),
      {
        resolveMetadataClient: () => tmdbClient
      }
    );

    const resolved = await client.resolveCanonical?.({
      mediaType: "movie",
      externalId: "26647117"
    });
    expect(resolved).toMatchObject({
      canonicalExternalId: "501",
      canonicalMediaType: "movie",
      matchMethod: "title_year",
      seasonMappings: []
    });
    expect(detailIds).toEqual(["501"]);
  });

  it("rejects missing and ambiguous TMDB search results", async () => {
    const summary = tmdbSummary({
      externalId: "1",
      title: "沙丘",
      originalTitle: "Dune",
      mediaType: "movie",
      year: 2021
    });
    const missingClient = clientWith(
      () => ({
        id: "100",
        title: "沙丘",
        original_title: "Dune",
        year: "2021",
        type: "movie",
        is_tv: false
      }),
      {
        resolveMetadataClient: () => ({
          source: "tmdb",
          async search() {
            return [];
          },
          async detail() {
            throw new Error("detail should not be called");
          }
        })
      }
    );
    await expect(
      missingClient.resolveCanonical?.({
        mediaType: "movie",
        externalId: "100"
      })
    ).rejects.toThrow(/未能在 TMDB 唯一匹配/);

    const ambiguousClient = clientWith(
      () => ({
        id: "100",
        title: "沙丘",
        original_title: "Dune",
        year: "2021",
        type: "movie",
        is_tv: false
      }),
      {
        resolveMetadataClient: () => ({
          source: "tmdb",
          async search() {
            return [
              summary,
              { ...summary, externalId: "2" }
            ];
          },
          async detail() {
            throw new Error("detail should not be called");
          }
        })
      }
    );
    await expect(
      ambiguousClient.resolveCanonical?.({
        mediaType: "movie",
        externalId: "100"
      })
    ).rejects.toThrow(/存在多个候选/);
  });

  it("matches a later season by premiere year and returns a consistent mapping", async () => {
    const episodes: MetadataEpisode[] = [
      {
        seasonNumber: 2,
        episodeNumber: 1,
        title: "第一集",
        overview: "",
        airDate: "2024-05-01",
        runtime: 45,
        stillPath: null
      }
    ];
    const summary = tmdbSummary({
      externalId: "9001",
      title: "年度剧集",
      originalTitle: "Annual Series",
      mediaType: "tv",
      year: 2020
    });
    const detail = tmdbDetail(summary, {
      numberOfSeasons: 2,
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
          episodeCount: 1,
          posterPath: null
        }
      ]
    });
    const tmdbClient: MetadataClient = {
      source: "tmdb",
      async search() {
        return [summary];
      },
      async detail() {
        return detail;
      },
      async season(_externalId, seasonNumber) {
        return episodes.filter(
          (episode) => episode.seasonNumber === seasonNumber
        );
      }
    };
    let payload: Record<string, unknown> = {
      id: "9001",
      title: "年度剧集 第二季",
      original_title: "Annual Series Season 2",
      year: "2024",
      type: "tv",
      is_tv: true
    };
    const client = clientWith(() => payload, {
      resolveMetadataClient: () => tmdbClient
    });
    const explicit = await client.resolveCanonical?.({
      mediaType: "tv",
      externalId: "9001"
    });
    expect(explicit).toMatchObject({
      canonicalExternalId: "9001",
      seasonMappings: [
        { sourceSeasonNumber: 2, canonicalSeasonNumbers: [2] }
      ]
    });

    payload = {
      ...payload,
      title: "年度剧集",
      original_title: "Annual Series"
    };
    const inferred = await client.resolveCanonical?.({
      mediaType: "tv",
      externalId: "9001"
    });
    expect(inferred?.seasonMappings).toEqual([
      { sourceSeasonNumber: 2, canonicalSeasonNumbers: [2] }
    ]);
  });

  it("loads the three discover collections", async () => {
    const client = clientWith((url) => {
      const match = url.pathname.match(/subject_collection\/([^/]+)\/items/);
      const collection = match?.[1] ?? "";
      const type = collection === "movie_hot_gaia" ? "movie" : "tv";
      return {
        subject_collection_items: [
          {
            id: "36847425",
            title: collection,
            type,
            uri: `douban://douban.com/${type}/36847425`,
            cover: { url: `https://img.example.com/${collection}.jpg` }
          },
          {
            id: "ECGEHCH2Q",
            title: "片单推荐",
            type: "subject_collection",
            uri: "douban://douban.com/subject_collection/ECGEHCH2Q"
          }
        ]
      };
    });

    const groups = await client.discoverAll?.();
    expect(groups?.map((group) => group.key)).toEqual([
      "movie",
      "tv",
      "anime"
    ]);
    expect(groups?.[0]?.items[0]).toMatchObject({
      title: "movie_hot_gaia",
      externalId: "36847425",
      mediaType: "movie",
      posterPath: "https://img.example.com/movie_hot_gaia.jpg"
    });
    expect(groups?.[0]?.items).toHaveLength(1);
  });

  it("returns full image URLs and normalizes relative paths", () => {
    const client = doubanMetadataProvider.createClient(config);
    expect(client.imageUrl?.("https://img.example.com/a.jpg")).toBe(
      "https://img.example.com/a.jpg"
    );
    expect(client.imageUrl?.("//img.example.com/b.jpg")).toBe(
      "https://img.example.com/b.jpg"
    );
    expect(client.imageUrl?.("/view/photo/c.jpg")).toBe(
      "https://img9.doubanio.com/view/photo/c.jpg"
    );
    expect(client.imageUrl?.(null)).toBeNull();
  });
});
