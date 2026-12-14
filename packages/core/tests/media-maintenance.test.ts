import { describe, expect, it } from "vitest";
import {
  groupByEpisode,
  maintenanceEpisodeNumber,
  maintenanceStatusFromStats,
  maintenanceWorkStatus,
  pickPreferredCandidate,
  sourcePreferenceRank,
  subtitleBelongsToVideo,
  type DedupeCandidateScore
} from "../src/media-maintenance";

function candidate(
  input: Partial<DedupeCandidateScore> & { fileId: string }
): DedupeCandidateScore {
  return {
    sourceRank: 0,
    targetAccount: false,
    accountRank: 0,
    size: 100,
    name: "Show.S01E01.mkv",
    ...input
  };
}

describe("media maintenance", () => {
  it("ranks source preferences by configured order", () => {
    expect(sourcePreferenceRank("Show.1080p.WEB-DL.mkv", ["BluRay", "WEB-DL"])).toBe(1);
    expect(sourcePreferenceRank("Show.1080p.BluRay.mkv", ["BluRay", "WEB-DL"])).toBe(0);
    expect(sourcePreferenceRank("Show.1080p.HDTV.mkv", ["BluRay", "WEB-DL"])).toBe(2);
  });

  it("keeps the preferred source before target account and drive order", () => {
    const preferredSource = candidate({
      fileId: "a",
      sourceRank: 0,
      targetAccount: false,
      accountRank: 5
    });
    const targetAccount = candidate({
      fileId: "b",
      sourceRank: 1,
      targetAccount: true,
      accountRank: 0
    });
    expect(pickPreferredCandidate([targetAccount, preferredSource])?.fileId).toBe("a");
  });

  it("uses target account, drive order, size and file id as tie breakers", () => {
    const target = candidate({ fileId: "target", targetAccount: true });
    const driveFirst = candidate({ fileId: "drive-first", accountRank: 0 });
    const large = candidate({ fileId: "large", accountRank: 1, size: 500 });
    const small = candidate({ fileId: "small", accountRank: 1, size: 100 });
    expect(pickPreferredCandidate([driveFirst, target])?.fileId).toBe("target");
    expect(pickPreferredCandidate([large, driveFirst])?.fileId).toBe("drive-first");
    expect(pickPreferredCandidate([small, large])?.fileId).toBe("large");
  });

  it("groups candidates by season and episode", () => {
    const groups = groupByEpisode([
      { seasonNumber: 1, episodeNumber: 1, fileId: "a" },
      { seasonNumber: 1, episodeNumber: 2, fileId: "b" },
      { seasonNumber: 1, episodeNumber: 1, fileId: "c" }
    ]);
    expect([...groups.keys()]).toEqual(["1:1", "1:2"]);
    expect(groups.get("1:1")?.map((item) => item.fileId)).toEqual(["a", "c"]);
  });

  it("matches subtitles by release stem", () => {
    expect(
      subtitleBelongsToVideo(
        "Show.S01E01.zh-CN.ass",
        "Show.S01E01.1080p.WEB-DL.mkv"
      )
    ).toBe(true);
    expect(
      subtitleBelongsToVideo(
        "Show.S01E01.1080p.zh-CN.ass",
        "Show.S01E01.1080p.WEB-DL.mkv"
      )
    ).toBe(true);
    expect(
      subtitleBelongsToVideo("Show.S01E02.zh-CN.ass", "Show.S01E01.1080p.WEB-DL.mkv")
    ).toBe(false);
  });

  it("selects recognizable maintenance videos", () => {
    expect(
      maintenanceEpisodeNumber(
        { name: "Show.S01E02.1080p.mkv", path: "Season 1/Show.S01E02.1080p.mkv" },
        "tv",
        1,
        new Set([2, 3])
      )
    ).toBe(2);
    expect(
      maintenanceEpisodeNumber(
        { name: "Show.S02E02.1080p.mkv", path: "Season 2/Show.S02E02.1080p.mkv" },
        "tv",
        1,
        new Set([2])
      )
    ).toBeNull();
    expect(
      maintenanceEpisodeNumber(
        { name: "Show.S01E04.1080p.mkv" },
        "tv",
        1,
        new Set([2])
      )
    ).toBeNull();
    expect(
      maintenanceEpisodeNumber({ name: "Movie.2024.mkv" }, "movie", 0)
    ).toBe(0);
    expect(
      maintenanceEpisodeNumber({ name: "Movie.2024.nfo" }, "movie", 0)
    ).toBeNull();
  });

  it("derives step and work statuses", () => {
    expect(
      maintenanceStatusFromStats({
        failed: 0,
        accountsScanned: 0,
        foldersScanned: 0,
        groupsScanned: 0
      })
    ).toBe("succeeded");
    expect(
      maintenanceStatusFromStats({
        failed: 1,
        accountsScanned: 1,
        foldersScanned: 0,
        groupsScanned: 0
      })
    ).toBe("partial_failed");
    expect(
      maintenanceStatusFromStats({
        failed: 1,
        accountsScanned: 0,
        foldersScanned: 0,
        groupsScanned: 0
      })
    ).toBe("failed");
    expect(
      maintenanceWorkStatus(["succeeded", "partial_failed", "failed"])
    ).toBe("partial_failed");
    expect(maintenanceWorkStatus(["failed", "failed"])).toBe("failed");
    expect(maintenanceWorkStatus([])).toBe("failed");
  });
});
