import { describe, expect, it } from "vitest";
import { stripSeasonQualifier } from "../src/search-query";
import { TmdbClient, tmdbImageUrl } from "../src/tmdb";

describe("TMDB helpers", () => {
  it("strips season qualifiers before searching", () => {
    expect(stripSeasonQualifier("进击的巨人 第二季")).toBe("进击的巨人");
    expect(stripSeasonQualifier("The Bear S03")).toBe("The Bear");
    expect(stripSeasonQualifier("Severance Season 2")).toBe("Severance");
  });

  it("builds image URLs", () => {
    expect(tmdbImageUrl("/poster.jpg")).toBe("https://image.tmdb.org/t/p/w500/poster.jpg");
    expect(tmdbImageUrl("/poster.jpg", "w342", "https://images.example.com/")).toBe(
      "https://images.example.com/t/p/w342/poster.jpg"
    );
    expect(tmdbImageUrl(null)).toBeNull();
  });

  it("collects countries and adult certifications from movie details", async () => {
    let requestedUrl = "";
    const client = new TmdbClient({
      apiKey: "test-key",
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return new Response(
          JSON.stringify({
            id: 1,
            title: "Test",
            original_title: "Test",
            original_language: "en",
            release_date: "2025-01-01",
            genres: [],
            vote_count: 42,
            production_countries: [{ iso_3166_1: "CH" }, { iso_3166_1: "US" }],
            credits: {
              cast: [
                {
                  id: 10,
                  name: "Lead Actor",
                  character: "Hero",
                  profile_path: "/actor.jpg"
                }
              ],
              crew: [
                {
                  id: 11,
                  name: "Director Name",
                  job: "Director",
                  department: "Directing",
                  profile_path: null
                },
                {
                  id: 12,
                  name: "Writer Name",
                  job: "Screenplay",
                  department: "Writing",
                  profile_path: null
                }
              ]
            },
            release_dates: {
              results: [
                {
                  iso_3166_1: "CH",
                  release_dates: [
                    {
                      certification: "16",
                      iso_639_1: "de",
                      release_date: "2025-01-01T00:00:00.000Z",
                      type: 3
                    }
                  ]
                },
                {
                  iso_3166_1: "US",
                  release_dates: [
                    {
                      certification: "R",
                      iso_639_1: "en",
                      release_date: "2025-01-02T00:00:00.000Z",
                      type: 3
                    }
                  ]
                }
              ]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const detail = await client.detail("movie", 1);
    expect(new URL(requestedUrl).searchParams.get("append_to_response")).toBe(
      "release_dates,credits"
    );
    expect(detail.countries).toEqual(["CH", "US"]);
    expect(detail.originalLanguage).toBe("en");
    expect(detail.certifications).toHaveLength(2);
    expect(detail.restricted).toBe(true);
    expect(detail.ratingCount).toBe(42);
    expect(detail.credits?.directors[0]?.name).toBe("Director Name");
    expect(detail.credits?.writers[0]?.name).toBe("Writer Name");
    expect(detail.credits?.cast[0]).toMatchObject({
      name: "Lead Actor",
      role: "Hero",
      avatarPath: "/actor.jpg"
    });
  });

  it("collects TV content ratings and treats missing ratings as unrestricted", async () => {
    let requestedUrl = "";
    const client = new TmdbClient({
      apiKey: "test-key",
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return new Response(
          JSON.stringify({
            id: 2,
            name: "Test Show",
            original_name: "Test Show",
            original_language: "ja",
            first_air_date: "2025-01-01",
            origin_country: ["JP"],
            genres: [],
            next_episode_to_air: {
              season_number: 2,
              episode_number: 5,
              name: "Next",
              air_date: "2026-12-08"
            },
            last_episode_to_air: {
              season_number: 2,
              episode_number: 4,
              name: "Last",
              air_date: "2026-12-01"
            },
            content_ratings: {
              results: [{ iso_3166_1: "US", rating: "TV-14" }]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const detail = await client.detail("tv", 2);
    expect(new URL(requestedUrl).searchParams.get("append_to_response")).toBe(
      "content_ratings,credits"
    );
    expect(detail.countries).toEqual(["JP"]);
    expect(detail.certifications[0]?.rating).toBe("TV-14");
    expect(detail.restricted).toBe(false);
    expect(detail.nextEpisodeToAir).toEqual({
      seasonNumber: 2,
      episodeNumber: 5,
      title: "Next",
      airDate: "2026-12-08"
    });
    expect(detail.lastEpisodeToAir?.episodeNumber).toBe(4);
  });

  it("falls back to the alternate TMDB host when the configured host is unreachable", async () => {
    const requestedUrls: string[] = [];
    const client = new TmdbClient({
      apiKey: "test-key",
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        requestedUrls.push(url.origin);
        if (url.origin === "https://api.themoviedb.org") {
          throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("Connect Timeout Error"), {
              name: "TimeoutError"
            })
          });
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    await expect(client.search("凡人修仙传")).resolves.toEqual([]);
    expect(requestedUrls).toEqual([
      "https://api.themoviedb.org",
      "https://api.tmdb.org"
    ]);
  });

  it("does not retry the alternate host when TMDB rejects the API key", async () => {
    const requestedUrls: string[] = [];
    const client = new TmdbClient({
      apiKey: "bad-key",
      baseUrl: "https://api.tmdb.org/3",
      fetchImpl: async (input) => {
        requestedUrls.push(new URL(String(input)).origin);
        return new Response(JSON.stringify({ status_message: "Invalid API key" }), {
          status: 401,
          headers: { "content-type": "application/json" }
        });
      }
    });

    await expect(client.search("test")).rejects.toMatchObject({
      message: "TMDB 返回 HTTP 401。"
    });
    expect(requestedUrls).toEqual(["https://api.tmdb.org"]);
  });
});
