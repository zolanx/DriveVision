import { describe, expect, it } from "vitest";
import {
  DOUBAN_METADATA_SOURCE,
  doubanMetadataConfigSchema,
  doubanMetadataProvider,
  type DoubanMetadataConfig
} from "../src/metadata-douban";
import { metadataProviderRegistry } from "../src/metadata-builtins";

const config: DoubanMetadataConfig = doubanMetadataConfigSchema.parse({});

function clientWith(
  handler: (url: URL) => unknown
) {
  return doubanMetadataProvider.createClient(config, {
    fetchImpl: async (input) => {
      const url = input instanceof URL ? input : new URL(String(input));
      return new Response(JSON.stringify(handler(url)), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });
}

describe("Douban metadata provider", () => {
  it("is registered as an optional built-in metadata provider", () => {
    expect(metadataProviderRegistry.require(DOUBAN_METADATA_SOURCE)).toBe(
      doubanMetadataProvider
    );
    expect(doubanMetadataProvider.manifest.required).toBe(false);
    expect(doubanMetadataProvider.manifest.capabilities.season).toBe(false);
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

  it("keeps Douban TV season identity without inventing episodes", async () => {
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
    expect(client.season).toBeUndefined();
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
