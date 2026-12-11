import { describe, expect, it } from "vitest";
import {
  extractDoubanSubjectId,
  extractDoubanUserId,
  isWithinSyncDays,
  normalizeDoubanUsers,
  parseDoubanInterestsRss,
  parseDoubanSeasonNumber,
  pickMetadataCandidate,
  type DoubanSubjectIdentity
} from "../src/douban-wish";
import type { MetadataMediaSummary } from "../src/metadata";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>阿北 的收藏</title>
  <item>
    <title>想看暴裂无声</title>
    <link>https://movie.douban.com/subject/26647117/</link>
    <dc:creator>阿北</dc:creator>
    <pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate>
  </item>
  <item>
    <title>最近在读Exhalation</title>
    <link>https://book.douban.com/subject/30403392/</link>
    <dc:creator>阿北</dc:creator>
    <pubDate>Sat, 27 Jul 2019 07:07:13 GMT</pubDate>
  </item>
  <item>
    <title>想看爱 &amp; 机器人</title>
    <link>https://movie.douban.com/subject/30424374/</link>
    <pubDate>Sun, 29 Nov 2026 12:00:00 GMT</pubDate>
  </item>
</channel>
</rss>`;

function summary(
  input: Partial<MetadataMediaSummary> & Pick<MetadataMediaSummary, "externalId" | "title">
): MetadataMediaSummary {
  return {
    source: "tmdb",
    originalTitle: input.title,
    mediaType: "movie",
    year: 2026,
    overview: "",
    posterPath: null,
    backdropPath: null,
    genreIds: [],
    popularity: 10,
    voteAverage: 0,
    ...input
  };
}

describe("Douban wish parsing", () => {
  it("parses wish items and ignores other interest kinds", () => {
    const items = parseDoubanInterestsRss(RSS, "ahbei");
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      kind: "wish",
      title: "暴裂无声",
      doubanId: "26647117",
      userName: "阿北"
    });
    expect(items[1]?.kind).toBe("other");
    expect(items[2]?.title).toBe("爱 & 机器人");
  });

  it("accepts IDs and profile URLs", () => {
    expect(extractDoubanUserId("ahbei")).toBe("ahbei");
    expect(extractDoubanUserId("https://www.douban.com/people/123456/")).toBe(
      "123456"
    );
    expect(extractDoubanUserId("not a user id")).toBeNull();
    expect(normalizeDoubanUsers("ahbei, https://www.douban.com/people/123456/"))
      .toEqual(["ahbei", "123456"]);
  });

  it("only reads movie subject links", () => {
    expect(
      extractDoubanSubjectId("https://movie.douban.com/subject/26647117/")
    ).toBe("26647117");
    expect(
      extractDoubanSubjectId("https://book.douban.com/subject/26647117/")
    ).toBeNull();
  });

  it("checks the sync window", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    expect(
      isWithinSyncDays(new Date("2026-11-30T12:00:00.000Z"), now, 7)
    ).toBe(true);
    expect(
      isWithinSyncDays(new Date("2026-11-20T12:00:00.000Z"), now, 7)
    ).toBe(false);
    expect(isWithinSyncDays(null, now, 7)).toBe(false);
  });
});

describe("Douban title matching", () => {
  it("extracts Chinese and English season numbers", () => {
    expect(parseDoubanSeasonNumber("权力的游戏 第八季")).toBe(8);
    expect(parseDoubanSeasonNumber("Game of Thrones Season 8")).toBe(8);
    expect(parseDoubanSeasonNumber("The Bear S03")).toBe(3);
    expect(parseDoubanSeasonNumber("某剧 第十一季")).toBe(11);
    expect(parseDoubanSeasonNumber("电影")).toBeNull();
  });

  it("matches a movie by localized title and year", () => {
    const identity: DoubanSubjectIdentity = {
      title: "暴裂无声",
      originalTitle: "Wrath of Silence",
      year: 2017,
      mediaType: "movie",
      seasonNumber: null
    };
    expect(
      pickMetadataCandidate(identity, [
        summary({
          externalId: "1",
          title: "暴裂无声",
          year: 2017
        })
      ])?.externalId
    ).toBe("1");
  });

  it("strips season qualifiers before matching a TV show", () => {
    const identity: DoubanSubjectIdentity = {
      title: "权力的游戏 第八季",
      originalTitle: "Game of Thrones Season 8",
      year: 2019,
      mediaType: "tv",
      seasonNumber: 8
    };
    expect(
      pickMetadataCandidate(identity, [
        summary({
          externalId: "1399",
          title: "权力的游戏",
          originalTitle: "Game of Thrones",
          mediaType: "tv",
          year: 2011
        })
      ])?.externalId
    ).toBe("1399");
  });

  it("rejects ambiguous exact matches", () => {
    const identity: DoubanSubjectIdentity = {
      title: "沙丘",
      originalTitle: "Dune",
      year: 2021,
      mediaType: "movie",
      seasonNumber: null
    };
    expect(
      pickMetadataCandidate(identity, [
        summary({ externalId: "1", title: "沙丘", year: 2021 }),
        summary({ externalId: "2", title: "沙丘", year: 2021 })
      ])
    ).toBeNull();
  });
});
