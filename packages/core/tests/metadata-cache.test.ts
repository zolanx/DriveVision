import { describe, expect, it } from "vitest";
import { computeMetadataDetailExpiresAt } from "../src/metadata-cache";

describe("metadata cache expiry", () => {
  const fetchedAt = new Date("2026-12-02T00:00:00Z");

  it("uses the configured TTL when there is no next episode", () => {
    expect(
      computeMetadataDetailExpiresAt({
        mediaType: "tv",
        fetchedAt,
        ttlHours: 24,
        nextEpisodeAirDate: null
      }).toISOString()
    ).toBe("2026-12-03T00:00:00.000Z");
  });

  it("refreshes after the next episode airs and TMDB has time to update", () => {
    expect(
      computeMetadataDetailExpiresAt({
        mediaType: "tv",
        fetchedAt,
        ttlHours: 168,
        nextEpisodeAirDate: "2026-12-05"
      }).toISOString()
    ).toBe("2026-12-05T12:00:00.000Z");
  });

  it("keeps the shorter TTL when it expires before the next episode refresh", () => {
    expect(
      computeMetadataDetailExpiresAt({
        mediaType: "tv",
        fetchedAt,
        ttlHours: 24,
        nextEpisodeAirDate: "2026-12-05"
      }).toISOString()
    ).toBe("2026-12-03T00:00:00.000Z");
  });

  it("retries hourly when the next episode date has already arrived", () => {
    expect(
      computeMetadataDetailExpiresAt({
        mediaType: "tv",
        fetchedAt,
        ttlHours: 24,
        nextEpisodeAirDate: "2026-12-01"
      }).toISOString()
    ).toBe("2026-12-02T01:00:00.000Z");
  });

  it("does not apply episode refresh rules to movies", () => {
    expect(
      computeMetadataDetailExpiresAt({
        mediaType: "movie",
        fetchedAt,
        ttlHours: 24,
        nextEpisodeAirDate: "2026-12-01"
      }).toISOString()
    ).toBe("2026-12-03T00:00:00.000Z");
  });
});
