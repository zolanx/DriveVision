import { describe, expect, it } from "vitest";
import {
  DEFAULT_CUSTOM_DIRECTORY_RULES,
  customDirectoryName,
  isRestrictedCertification,
  parseCustomDirectoryRules,
  resolveCustomDirectory,
  resolveRestrictedStatus,
  type CustomDirectoryFacts
} from "../src/custom-directory";
import { CUSTOM_DIRECTORY_PRESETS } from "../src/custom-directory-presets";

const sampleRules = `
限制级:
  restricted: true

电影:
  media_type: "movie"

  动画电影:
    genre_ids: "16"

  华语电影:
    original_language: "zh,cn,bo,za"

  外语电影:

电视剧:
  media_type: "tv"

  儿童:
    genre_ids: "10762"

  国漫:
    genre_ids: "16"
    country: "CN,TW,HK"

  日漫:
    genre_ids: "16"
    country: "JP"

  动漫:
    genre_ids: "16"

  纪录片:
    genre_ids: "99"

  综艺:
    genre_ids: "10764,10767"

  国产剧:
    country: "CN,TW,HK"

  欧美剧:
    country: "US,FR,GB,DE,ES,IT,NL,PT,RU,UK"

  日韩剧:
    country: "JP,KP,KR,TH,IN,SG"

  未分类:
`;

function facts(overrides: Partial<CustomDirectoryFacts> = {}): CustomDirectoryFacts {
  return {
    mediaType: "movie",
    genreIds: [],
    originalLanguage: "en",
    countries: ["US"],
    releaseYear: 2026,
    restricted: false,
    ...overrides
  };
}

describe("custom directory rules", () => {
  it("matches a filter-only top-level directory before normal directories", () => {
    const rules = parseCustomDirectoryRules(sampleRules);
    expect(resolveCustomDirectory(rules, facts({ restricted: true })).path).toBe("限制级");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [16], countries: ["CN"] })
      ).path
    ).toBe("电视剧/国漫");
  });

  it("backtracks across sibling containers and keeps container names in the path", () => {
    const rules = parseCustomDirectoryRules(sampleRules);
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "movie", genreIds: [16] })
      ).path
    ).toBe("电影/动画电影");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [10762], countries: ["CN"] })
      ).path
    ).toBe("电视剧/儿童");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [18], countries: ["ZZ"] })
      ).path
    ).toBe("电视剧/未分类");
  });

  it("supports empty catch-all leaves and all mandatory filters", () => {
    const rules = parseCustomDirectoryRules(`
优先:
  media_type: movie
  original_language: "ja,ko"
  country: "JP,KR"
  release_year: "2020-2029"

兜底:
`);
    expect(
      resolveCustomDirectory(
        rules,
        facts({
          mediaType: "movie",
          originalLanguage: "ko",
          countries: ["KR"],
          releaseYear: 2024
        })
      ).path
    ).toBe("优先");
    expect(
      resolveCustomDirectory(
        rules,
        facts({
          mediaType: "movie",
          originalLanguage: "ko",
          countries: ["US"],
          releaseYear: 2024
        })
      ).path
    ).toBe("兜底");
    expect(
      resolveCustomDirectory(rules, facts({ mediaType: "movie", releaseYear: 2030 })).path
    ).toBe("兜底");
  });

  it("uses comma-separated values as OR within one filter", () => {
    const rules = parseCustomDirectoryRules(`
华语:
  original_language: "zh,cn,bo,za"
`);
    expect(
      resolveCustomDirectory(rules, facts({ originalLanguage: "cn" })).path
    ).toBe("华语");
  });

  it("uses the simple directory preset by default", () => {
    expect(DEFAULT_CUSTOM_DIRECTORY_RULES).toBe(CUSTOM_DIRECTORY_PRESETS[0].rules);
    const rules = parseCustomDirectoryRules(DEFAULT_CUSTOM_DIRECTORY_RULES);
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "movie", genreIds: [16] })
      ).path
    ).toBe("动漫");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [16] })
      ).path
    ).toBe("动漫");
    expect(
      resolveCustomDirectory(rules, facts({ mediaType: "tv", genreIds: [18] })).path
    ).toBe("电视剧");
  });

  it("reports invalid YAML, duplicate keys, unsupported filters and unsafe names", () => {
    expect(() => parseCustomDirectoryRules("电影: [")).toThrow("YAML");
    expect(() =>
      parseCustomDirectoryRules(`
电影:
  media_type: movie
电影:
`)
    ).toThrow("unique");
    expect(() =>
      parseCustomDirectoryRules(`
电影:
  origin_country: CN
`)
    ).toThrow("country");
    expect(() =>
      parseCustomDirectoryRules(`
../../电影:
  media_type: movie
`)
    ).toThrow("不合法");
    expect(() =>
      parseCustomDirectoryRules(`
电影:
  genre_ids:
    nested: true
`)
    ).toThrow("值必须");
  });

  it("uses the final segment as the display name", () => {
    expect(customDirectoryName("电视剧/国漫")).toBe("国漫");
    expect(customDirectoryName("限制级")).toBe("限制级");
  });
});

describe("restricted certification", () => {
  it("treats age ratings as restricted only for known adult tokens", () => {
    expect(isRestrictedCertification("US", "R")).toBe(true);
    expect(isRestrictedCertification("US", "PG-13")).toBe(false);
    expect(isRestrictedCertification("CH", "16")).toBe(false);
    expect(isRestrictedCertification("HK", "III")).toBe(true);
    expect(isRestrictedCertification("JP", "R18+")).toBe(true);
  });
});

describe("restricted rating scope", () => {
  const certifications = [
    { country: "US", rating: "TV-MA" },
    { country: "AU", rating: "MA 15+" },
    { country: "KR", rating: "19" }
  ];

  it("uses only source countries when scope is source", () => {
    expect(
      resolveRestrictedStatus({
        certifications,
        countries: ["CN"],
        scope: "source"
      })
    ).toBe(false);
    expect(
      resolveRestrictedStatus({
        certifications,
        countries: ["kr"],
        scope: "source"
      })
    ).toBe(true);
    expect(
      resolveRestrictedStatus({
        certifications,
        countries: ["CN"],
        scope: "source",
        fallback: true
      })
    ).toBe(false);
  });

  it("aggregates all countries when scope is all", () => {
    expect(
      resolveRestrictedStatus({
        certifications,
        countries: ["CN"],
        scope: "all"
      })
    ).toBe(true);
    expect(
      resolveRestrictedStatus({
        certifications: [{ country: "US", rating: "TV-14" }],
        countries: ["CN"],
        scope: "all"
      })
    ).toBe(false);
  });

  it("only uses the provider fallback when all scope has no certifications", () => {
    expect(
      resolveRestrictedStatus({
        certifications: [],
        countries: ["CN"],
        scope: "all",
        fallback: true
      })
    ).toBe(true);
    expect(
      resolveRestrictedStatus({
        certifications: [],
        countries: ["CN"],
        scope: "source",
        fallback: true
      })
    ).toBe(false);
  });
});

describe("custom directory presets", () => {
  it("exposes three uniquely named presets", () => {
    expect(CUSTOM_DIRECTORY_PRESETS).toHaveLength(3);
    expect(new Set(CUSTOM_DIRECTORY_PRESETS.map((preset) => preset.id)).size).toBe(3);
    expect(new Set(CUSTOM_DIRECTORY_PRESETS.map((preset) => preset.name)).size).toBe(3);
  });

  for (const preset of CUSTOM_DIRECTORY_PRESETS) {
    it(`keeps ${preset.name} valid and country-only`, () => {
      expect(() => parseCustomDirectoryRules(preset.rules)).not.toThrow();
      expect(preset.rules).not.toContain("origin_country");
      expect(preset.rules).not.toContain("production_countries");
      expect(preset.rules).not.toContain("certification");
    });
  }

  it("matches the simple preset in animation-first order", () => {
    const rules = parseCustomDirectoryRules(CUSTOM_DIRECTORY_PRESETS[0].rules);
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "movie", genreIds: [16] })
      ).path
    ).toBe("动漫");
    expect(resolveCustomDirectory(rules, facts({ mediaType: "movie" })).path).toBe(
      "电影"
    );
    expect(resolveCustomDirectory(rules, facts({ mediaType: "tv" })).path).toBe(
      "电视剧"
    );
  });

  it("matches restricted before other directories", () => {
    const rules = parseCustomDirectoryRules(CUSTOM_DIRECTORY_PRESETS[1].rules);
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "movie", genreIds: [16], restricted: true })
      ).path
    ).toBe("限制级");
    expect(resolveCustomDirectory(rules, facts({ mediaType: "movie" })).path).toBe(
      "电影"
    );
  });

  it("matches the complex preset with movie and tv subdivisions", () => {
    const rules = parseCustomDirectoryRules(CUSTOM_DIRECTORY_PRESETS[2].rules);
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "movie", originalLanguage: "zh" })
      ).path
    ).toBe("电影/华语电影");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [16], countries: ["CN"] })
      ).path
    ).toBe("电视剧/国漫");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [99], countries: ["ZZ"] })
      ).path
    ).toBe("电视剧/纪录片");
    expect(
      resolveCustomDirectory(
        rules,
        facts({ mediaType: "tv", genreIds: [18], countries: ["ZZ"] })
      ).path
    ).toBe("电视剧/未分类");
  });
});
