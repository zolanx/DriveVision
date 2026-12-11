import { describe, expect, it } from "vitest";
import {
  buildNamingStem,
  parseVideoNameMetadata,
  type NamingPart,
  type NamingValues
} from "../src/naming";

const values: NamingValues = {
  titleZh: "测试剧",
  titleEn: "Test Show",
  year: 2026,
  seasonNumber: 1,
  episodeNumber: 2,
  episodePadding: 2,
  resolution: "1080p",
  source: "WEB-DL",
  videoCodec: "H264",
  audioCodec: "AAC"
};

function field(value: Extract<NamingPart, { type: "field" }>["value"]): NamingPart {
  return { type: "field", value };
}

function separator(value: Extract<NamingPart, { type: "separator" }>["value"]): NamingPart {
  return { type: "separator", value };
}

describe("file naming", () => {
  it("renders metadata and separators in the configured order", () => {
    expect(
      buildNamingStem(
        [
          field("titleZh"),
          separator("."),
          field("year"),
          separator("."),
          field("season"),
          field("episodeE"),
          separator("-"),
          field("resolution"),
          separator(" "),
          field("source")
        ],
        values
      )
    ).toBe("测试剧.2026.S01E02-1080p WEB DL");
  });

  it("keeps repeated separators when all fields have values", () => {
    expect(
      buildNamingStem(
        [field("titleZh"), separator("."), separator("."), field("year")],
        values
      )
    ).toBe("测试剧..2026");
  });

  it("skips missing metadata together with an adjacent separator", () => {
    expect(
      buildNamingStem(
        [
          field("titleZh"),
          separator("."),
          field("year"),
          separator("."),
          field("season"),
          field("episodeE"),
          separator("."),
          field("resolution")
        ],
        { ...values, year: null }
      )
    ).toBe("测试剧.S01E02.1080p");

    expect(
      buildNamingStem(
        [
          field("titleZh"),
          separator("."),
          field("season"),
          field("episodeE")
        ],
        { ...values, seasonNumber: null, episodeNumber: null }
      )
    ).toBe("测试剧");
  });

  it("supports two or three digit episode padding", () => {
    const parts = [
      field("season"),
      field("episodeE"),
      separator("."),
      field("episodeNumber"),
      separator("."),
      field("episodeZh")
    ];
    expect(buildNamingStem(parts, { ...values, episodePadding: 3 })).toBe(
      "S01E002.002.第 002 集"
    );
    expect(buildNamingStem(parts, { ...values, episodePadding: 2 })).toBe(
      "S01E02.02.第 02 集"
    );
  });

  it("pads only the selected episode metadata", () => {
    const parts = [
      field("season"),
      field("episodeE"),
      separator("."),
      field("episodeNumber"),
      separator("."),
      field("episodeZh")
    ];
    expect(
      buildNamingStem(parts, {
        ...values,
        episodePadding: 3,
        episodePaddingFields: ["episodeE", "episodeZh"]
      })
    ).toBe("S01E002.2.第 002 集");
    expect(
      buildNamingStem(parts, {
        ...values,
        episodePadding: 3,
        episodePaddingFields: []
      })
    ).toBe("S01E2.2.第 2 集");
  });

  it("removes used separators from metadata values", () => {
    expect(
      buildNamingStem(
        [
          field("titleEn"),
          separator("."),
          field("videoCodec"),
          separator("-"),
          field("audioCodec")
        ],
        {
          titleEn: "Mr. Robot",
          videoCodec: "H264",
          audioCodec: "DTS-HD MA"
        }
      )
    ).toBe("Mr Robot.H264-DTS HD MA");
  });

  it("returns an empty stem when no selected field has a value", () => {
    expect(
      buildNamingStem(
        [
          field("titleEn"),
          separator("."),
          field("season"),
          field("episodeE"),
          separator("-"),
          field("resolution")
        ],
        {
          titleEn: null,
          seasonNumber: null,
          episodeNumber: null,
          resolution: ""
        }
      )
    ).toBe("");
  });

  it("extracts release metadata from common video file names", () => {
    expect(
      parseVideoNameMetadata(
        "Test.Show.S01E02.2160p.WEB-DL.H.265.DDP5.1.Atmos.mkv"
      )
    ).toEqual({
      resolution: "2160p",
      source: "WEB-DL",
      videoCodec: "H265",
      audioCodec: "E-AC-3"
    });
    expect(
      parseVideoNameMetadata(
        "[Group] Show - 02 [1080p][BluRay][x264][DTS-HD MA][FLAC].mkv"
      )
    ).toEqual({
      resolution: "1080p",
      source: "BluRay",
      videoCodec: "H264",
      audioCodec: "DTS-HD MA"
    });
    expect(parseVideoNameMetadata("Show 第02集.mkv")).toEqual({
      resolution: null,
      source: null,
      videoCodec: null,
      audioCodec: null
    });
  });
});
