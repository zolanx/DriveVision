import { describe, expect, it } from "vitest";
import {
  candidateMatchesSeason,
  candidateTitleMatches,
  detectSubtitleLanguage,
  episodeNumbersFromVideoFiles,
  episodeRangeMatches,
  fileMatchesSeason,
  isMultiEpisodeRange,
  matchSubtitlesForVideo,
  matchVideoFilesToEpisodes,
  parseEpisodeFromFileName,
  parseSeasonScope,
  parseSeasonFromPath,
  pickLargestVideo,
  replaceTemplate,
  selectShareFilesForTransfer,
  sourcePreferenceMatches,
  subtitleLanguageAllowed,
  uniqueFileName
} from "../src/files";

describe("file matching", () => {
  it("parses common episode naming patterns", () => {
    expect(parseEpisodeFromFileName("Show.S01E03.1080p.mkv")).toEqual({
      seasonNumber: 1,
      episodeNumber: 3
    });
    expect(parseEpisodeFromFileName("剧名 第04集.mkv")).toEqual({
      seasonNumber: null,
      episodeNumber: 4
    });
    expect(parseEpisodeFromFileName("Show - 07.mkv")).toEqual({
      seasonNumber: null,
      episodeNumber: 7
    });
    expect(parseEpisodeFromFileName("Show.1080p.mkv")).toBeNull();
  });

  it("parses explicit season scopes from titles and file names", () => {
    expect(parseSeasonScope("纳米核心 第一季")).toEqual({
      seasons: [1],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 第2季")).toEqual({
      seasons: [2],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 第1-3季")).toEqual({
      seasons: [1, 2, 3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 全三季")).toEqual({
      seasons: [1, 2, 3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 三季全")).toEqual({
      seasons: [1, 2, 3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 第三季全")).toEqual({
      seasons: [3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 第1季+第2季")).toEqual({
      seasons: [1, 2],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 Season 2")).toEqual({
      seasons: [2],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 S01-S03")).toEqual({
      seasons: [1, 2, 3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 S01E01-S03E26")).toEqual({
      seasons: [1, 2, 3],
      allSeasons: false
    });
    expect(parseSeasonScope("纳米核心 全季")).toEqual({
      seasons: [],
      allSeasons: true
    });
    expect(parseSeasonScope("纳米核心 全26集")).toEqual({
      seasons: [],
      allSeasons: false
    });
    expect(parseEpisodeFromFileName("纳米核心 第二季 01.mp4")).toEqual({
      seasonNumber: 2,
      episodeNumber: 1
    });
  });

  it("selects the largest video for each missing episode", () => {
    const files = [
      { fid: "1", name: "Show.S02E01.720p.mkv", size: 100 },
      { fid: "2", name: "Show.S02E01.1080p.mkv", size: 200 },
      { fid: "3", name: "Show.S02E02.mkv", size: 200 },
      { fid: "4", name: "Show.S01E01.mkv", size: 200 }
    ];
    const selected = matchVideoFilesToEpisodes(files, [1, 2], 2);
    expect(selected.get(1)?.fid).toBe("2");
    expect(selected.get(2)?.fid).toBe("3");
    expect(selected.size).toBe(2);
  });

  it("filters files by explicit season from file names or folders", () => {
    const files = [
      { fid: "1", name: "纳米核心 第一季 01.mp4", size: 100 },
      { fid: "2", name: "纳米核心 第二季 01.mp4", size: 100 },
      { fid: "3", name: "01.mp4", size: 100, path: "纳米核心 第一季/01.mp4" },
      { fid: "4", name: "01.mp4", size: 200, path: "纳米核心 第二季/01.mp4" }
    ];
    expect(matchVideoFilesToEpisodes(files, [1], 2).get(1)?.fid).toBe("4");
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心 第一季/01.mp4" }, 2)).toBe(false);
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心 第二季/01.mp4" }, 2)).toBe(true);
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心 全三季/第一季/01.mp4" }, 2)).toBe(false);
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心 全三季/第二季/01.mp4" }, 2)).toBe(true);
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心 全三季/01.mp4" }, 2)).toBe(true);
    expect(fileMatchesSeason({ name: "纳米核心 第二季 01.mp4" }, 2)).toBe(true);
    expect(fileMatchesSeason({ name: "01.mp4", path: "纳米核心/01.mp4" }, 2)).toBe(true);
  });

  it("lists episodes already present in a target season folder", () => {
    expect(
      episodeNumbersFromVideoFiles(
        [
          { name: "1.mp4" },
          { name: "The.Immortal.Ascension.S01E01.2025.mkv" },
          { name: "Show.S01E03.mp4" },
          { name: "Show.S02E04.mp4" },
          { name: "notes.txt" }
        ],
        1
      )
    ).toEqual([1, 3]);
  });

  it("matches subtitles by stem or episode marker", () => {
    const video = { fid: "1", name: "Show.S01E03.1080p.mkv", size: 100 };
    expect(
      matchSubtitlesForVideo(
        [
          { fid: "2", name: "Show.S01E03.zh.ass", size: 1 },
          { fid: "3", name: "Show.S01E04.zh.srt", size: 1 }
        ],
        video
      ).map((file) => file.fid)
    ).toEqual(["2"]);
  });

  it("uses folder context for season packs and filters subtitle languages", () => {
    const files = [
      {
        fid: "1",
        name: "01.mkv",
        size: 100,
        path: "Show Season 2/01.mkv"
      },
      {
        fid: "2",
        name: "01.mkv",
        size: 100,
        path: "Show Season 3/01.mkv"
      }
    ];
    expect(parseSeasonFromPath("Show/Season 02/01.mkv")).toBe(2);
    expect(parseSeasonFromPath("动画/第二季/01.mkv")).toBe(2);
    expect(parseSeasonFromPath("Show/1-3季/Season 02/01.mkv")).toBe(2);
    expect(parseSeasonFromPath("Show/全三季/01.mkv")).toBeNull();
    expect(parseSeasonFromPath("Show/全三季/第二季/01.mkv")).toBe(2);
    expect(matchVideoFilesToEpisodes(files, [1], 2).get(1)?.fid).toBe("1");
    expect(detectSubtitleLanguage("Show.S01E03.chs.ass")).toBe("zh-CN");
    expect(subtitleLanguageAllowed("Show.S01E03.chs.ass", ["zh-CN"])).toBe(true);
    expect(subtitleLanguageAllowed("Show.S01E03.eng.srt", ["zh-CN"])).toBe(false);
    expect(subtitleLanguageAllowed("Show.S01E03.srt", ["zh-CN"])).toBe(true);
    expect(detectSubtitleLanguage("Show.S01E03.fr.srt")).toBe("fr");
    expect(detectSubtitleLanguage("Show.S01E03.german.srt")).toBe("de");
    expect(detectSubtitleLanguage("Show.S01E03.日本语.srt")).toBe("ja");
    expect(subtitleLanguageAllowed("Show.S01E03.fr.srt", ["fr"])).toBe(true);
    expect(subtitleLanguageAllowed("Show.S01E03.de.srt", ["fr"])).toBe(false);
    expect(subtitleLanguageAllowed("Show.S01E03.fr.srt", [])).toBe(true);
  });

  it("chooses the largest movie and handles title/range filters", () => {
    expect(
      pickLargestVideo([
        { fid: "1", name: "movie-sample.mkv", size: 10 },
        { fid: "2", name: "movie.mkv", size: 100 }
      ])?.fid
    ).toBe("2");
    expect(candidateTitleMatches("某剧 S01 全12集", ["某剧"])).toBe(true);
    expect(candidateTitleMatches("另一部作品", ["某剧"])).toBe(false);
    expect(episodeRangeMatches("S1E3", [2, 3])).toBe(true);
    expect(episodeRangeMatches("S1E3", [2, 3], 2)).toBe(false);
    expect(episodeRangeMatches("S2E3", [2, 3], 2)).toBe(true);
    expect(episodeRangeMatches("S2E1-3", [3], 2)).toBe(true);
    expect(episodeRangeMatches("S2E1-3", [3], 1)).toBe(false);
    expect(episodeRangeMatches("S1E1-S3E26", [1], 2)).toBe(true);
    expect(episodeRangeMatches("S1E1-S3E26", [1], 4)).toBe(false);
    expect(episodeRangeMatches("4-8", [1, 2])).toBe(false);
    expect(isMultiEpisodeRange("4-8")).toBe(true);
    expect(isMultiEpisodeRange("S1E3")).toBe(false);
    expect(isMultiEpisodeRange("S2E1-12")).toBe(true);
    expect(isMultiEpisodeRange("S1E1-S3E26")).toBe(true);
    expect(replaceTemplate("{title} - S{season}E{episode}", {
      title: "X",
      season: "01",
      episode: 2
    })).toBe("X - S01E2");
    expect(sourcePreferenceMatches("Show 2024 1080p WEB-DL", ["WEB-DL"])).toBe(true);
    expect(sourcePreferenceMatches("Show 2024 1080p WEB-DL", ["BluRay"])).toBe(false);
    expect(uniqueFileName("Show.mkv", ["show.mkv", "Show (2).mkv"])).toBe("Show (3).mkv");
  });

  it("keeps only target episodes from a flat collection share", () => {
    const files = [
      { name: "Show.S02E01.1080p.mkv", isDirectory: false },
      { name: "Show.S02E02.1080p.mkv", isDirectory: false },
      { name: "Show.S02E03.1080p.mkv", isDirectory: false },
      { name: "Show.S02E03.zh.ass", isDirectory: false },
      { name: "Show.S02E03.en.srt", isDirectory: false },
      { name: "Show.S02E04.zh.ass", isDirectory: false },
      { name: "Show.S02", isDirectory: true }
    ];
    expect(
      selectShareFilesForTransfer(files, {
        episodeNumbers: [3],
        seasonNumber: 2,
        isMovie: false,
        subtitleLanguages: ["zh-CN"]
      }).map((file) => file.name)
    ).toEqual([
      "Show.S02E03.1080p.mkv",
      "Show.S02E03.zh.ass",
      "Show.S02"
    ]);
  });

  it("keeps movie files and unparseable TV files for later matching", () => {
    const files = [
      { name: "Movie.2024.1080p.mkv", isDirectory: false },
      { name: "Show.S02E01.mkv", isDirectory: false },
      { name: "Show.S02E02.mkv", isDirectory: false },
      { name: "Show.S02E03.mkv", isDirectory: false },
      { name: "Show.S02E04.mkv", isDirectory: false },
      { name: "Show.S02E05.mkv", isDirectory: false }
    ];
    expect(
      selectShareFilesForTransfer(files, {
        episodeNumbers: [1],
        seasonNumber: 2,
        isMovie: true,
        subtitleLanguages: []
      })
    ).toHaveLength(6);
    expect(
      selectShareFilesForTransfer(
        [
          { name: "Show.S02.Complete.mkv", isDirectory: false },
          { name: "Show.S02E01.mkv", isDirectory: false }
        ],
        {
          episodeNumbers: [1],
          seasonNumber: 2,
          isMovie: false,
          subtitleLanguages: []
        }
      ).map((file) => file.name)
    ).toEqual(["Show.S02.Complete.mkv", "Show.S02E01.mkv"]);
  });

  it("filters season-mismatched directories and flat files before transfer", () => {
    const files = [
      { name: "纳米核心 第一季", isDirectory: true },
      { name: "纳米核心 第二季", isDirectory: true },
      { name: "纳米核心 全三季", isDirectory: true },
      { name: "01.mp4", isDirectory: false, path: "纳米核心 第一季/01.mp4" },
      { name: "01.mp4", isDirectory: false, path: "纳米核心 第二季/01.mp4" }
    ];
    expect(
      selectShareFilesForTransfer(files, {
        episodeNumbers: [1],
        seasonNumber: 2,
        isMovie: false,
        subtitleLanguages: []
      }).map((file) =>
        `${file.isDirectory ? "dir" : "file"}:${file.name}${file.path ? `@${file.path}` : ""}`
      )
    ).toEqual([
      "dir:纳米核心 第二季",
      "dir:纳米核心 全三季",
      "file:01.mp4@纳米核心 第二季/01.mp4"
    ]);
  });

  it("matches candidate season hints before ranking", () => {
    expect(
      candidateMatchesSeason({ title: "纳米核心 第一季", episodeRange: null }, 2)
    ).toBe(false);
    expect(
      candidateMatchesSeason({ title: "纳米核心 第二季", episodeRange: null }, 2)
    ).toBe(true);
    expect(
      candidateMatchesSeason(
        { title: "纳米核心 全三季", episodeRange: "S1E1-26" },
        2
      )
    ).toBe(true);
    expect(
      candidateMatchesSeason({ title: "纳米核心", episodeRange: "S1E1" }, 2)
    ).toBe(false);
    expect(
      candidateMatchesSeason({ title: "纳米核心", episodeRange: "S2E1" }, 2)
    ).toBe(true);
  });
});
