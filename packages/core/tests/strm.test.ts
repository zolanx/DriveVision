import { describe, expect, it } from "vitest";
import { buildStrmPublicUrl, buildStrmRelativeSegments } from "../src/strm";

describe("STRM paths", () => {
  it("mirrors a TV media file path and replaces the video extension", () => {
    expect(
      buildStrmRelativeSegments({
        customDirectoryPath: "电视剧/国产剧",
        title: "示例剧",
        year: 2025,
        metadataSource: "tmdb",
        externalId: "42",
        mediaType: "tv",
        seasonNumber: 2,
        remotePath: "/DriveVision/电视剧/国产剧/示例剧 (2025) {tmdb-42}/Season 02/示例剧.S02E03.mkv"
      })
    ).toEqual([
      "电视剧",
      "国产剧",
      "示例剧 (2025) {tmdb-42}",
      "Season 02",
      "示例剧.S02E03.strm"
    ]);
  });

  it("builds a signed public playback URL", () => {
    expect(buildStrmPublicUrl("https://drive.example.com/", 12, "abc")).toBe(
      "https://drive.example.com/api/strm/12?token=abc"
    );
  });
});
