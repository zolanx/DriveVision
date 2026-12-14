import { describe, expect, it } from "vitest";
import {
  buildDrivevisionRootPath,
  buildMediaPath,
  buildStagingPath,
  buildStagingTaskPath,
  sanitizePathName
} from "../src/paths";

describe("library paths", () => {
  it("builds the standard movie and season paths", () => {
    expect(
      buildMediaPath({
        libraryRoot: "/DriveVision",
        directoryPath: "电视剧",
        title: "测试剧",
        year: 2026,
        metadataSource: "tmdb",
        externalId: "42",
        mediaType: "tv",
        seasonNumber: 2
      })
    ).toBe("/DriveVision/电视剧/测试剧 (2026) {tmdb-42}/Season 02");
    expect(
      buildMediaPath({
        libraryRoot: "/DriveVision",
        directoryPath: "电视剧/国漫",
        title: "测试剧",
        year: 2026,
        metadataSource: "tmdb",
        externalId: "42",
        mediaType: "tv",
        seasonNumber: 1
      })
    ).toBe("/DriveVision/电视剧/国漫/测试剧 (2026) {tmdb-42}/Season 01");
  });

  it("uses the metadata source and external id for non-TMDB media", () => {
    expect(
      buildMediaPath({
        libraryRoot: "/DriveVision",
        directoryPath: "电影",
        title: "示例电影",
        year: 2026,
        metadataSource: "tvdb",
        externalId: "series/42",
        mediaType: "movie"
      })
    ).toBe("/DriveVision/电影/示例电影 (2026) {tvdb-series 42}");
  });

  it("strips path separators from titles and rejects traversal segments", () => {
    expect(sanitizePathName("A/B: C?")).toBe("A B C");
    expect(() =>
      buildMediaPath({
        libraryRoot: "/../../etc",
        directoryPath: "电影",
        title: "X",
        year: null,
        metadataSource: "tmdb",
        externalId: "1",
        mediaType: "movie"
      })
    ).toThrow();
    expect(
      buildStagingPath({
        libraryRoot: "/DriveVision",
        inspectionTaskId: 3,
        title: "凡人修仙传"
      })
    ).toBe("/DriveVision/.drivevision/staging-凡人修仙传-task3/转存文件");
    expect(
      buildStagingPath({
        libraryRoot: "/DriveVision",
        inspectionTaskId: 3,
        title: "A/B: C?"
      })
    ).toBe("/DriveVision/.drivevision/staging-A B C-task3/转存文件");
    expect(
      buildStagingPath({
        libraryRoot: "/DriveVision",
        inspectionTaskId: 3,
        title: "凡人修仙传",
        discriminator: "candidate13-account2"
      })
    ).toBe(
      "/DriveVision/.drivevision/staging-凡人修仙传-task3-candidate13-account2/转存文件"
    );
    expect(
      buildStagingTaskPath({
        libraryRoot: "/DriveVision",
        inspectionTaskId: 3,
        title: "凡人修仙传"
      })
    ).toBe("/DriveVision/.drivevision/staging-凡人修仙传-task3");
    expect(buildDrivevisionRootPath("/DriveVision")).toBe("/DriveVision/.drivevision");
  });
});
