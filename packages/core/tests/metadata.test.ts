import { describe, expect, it } from "vitest";
import {
  MetadataProviderRegistry,
  type MetadataAdapter,
  type MetadataClient,
  type MetadataProvider,
  type MetadataProviderManifest
} from "../src/metadata";
import { metadataProviderRegistry } from "../src/metadata-builtins";
import {
  TMDB_METADATA_SOURCE,
  tmdbMetadataConfigSchema,
  tmdbMetadataProvider
} from "../src/metadata-tmdb";

const TEST_API_KEY = ["unit", "test", "key"].join("-");

function testProvider(
  id: string,
  overrides: Partial<MetadataProviderManifest<unknown>> = {}
): MetadataProvider<unknown> {
  return {
    manifest: {
      id,
      name: id,
      description: "",
      version: "1.0.0",
      contractVersion: 1,
      required: false,
      canDisable: true,
      capabilities: {
        discover: false,
        search: false,
        detail: false,
        season: false,
        imageUrl: false,
        healthCheck: false
      },
      configFields: [],
      configSchema: {
        parse: (value) => value
      } as MetadataProviderManifest<unknown>["configSchema"],
      ...overrides
    },
    createClient(): MetadataClient {
      return { source: id };
    }
  };
}

describe("metadata provider registry", () => {
  it("registers providers and rejects duplicate ids", () => {
    const registry = new MetadataProviderRegistry([
      testProvider("one"),
      testProvider("two")
    ]);

    expect(registry.list().map((provider) => provider.manifest.id)).toEqual([
      "one",
      "two"
    ]);
    expect(registry.get("missing")).toBeNull();
    expect(() => registry.register(testProvider("one"))).toThrow(
      "Metadata provider already registered: one"
    );
  });

  it("does not allow a required provider to be disabled or uninstalled", () => {
    const registry = new MetadataProviderRegistry([
      testProvider("tmdb", { required: true, canDisable: false }),
      testProvider("optional")
    ]);

    expect(() => registry.assertCanDisable("tmdb")).toThrow(
      "is required and cannot be disabled"
    );
    expect(registry.assertCanDisable("optional").manifest.id).toBe("optional");
  });

  it("rejects a required provider that claims to be disableable", () => {
    const registry = new MetadataProviderRegistry();
    expect(() =>
      registry.register(testProvider("broken", { required: true, canDisable: true }))
    ).toThrow("must set canDisable to false");
  });
});

describe("TMDB metadata provider", () => {
  it("exposes the source-local metadata adapter contract", () => {
    const config = tmdbMetadataConfigSchema.parse({});
    const adapter = tmdbMetadataProvider.createClient(
      config
    ) satisfies MetadataAdapter;

    expect(adapter.source).toBe("tmdb");
  });

  it("is registered in the built-in metadata registry", () => {
    expect(metadataProviderRegistry.require(TMDB_METADATA_SOURCE)).toBe(
      tmdbMetadataProvider
    );
  });

  it("is a required built-in provider with a non-secret config contract", () => {
    expect(tmdbMetadataProvider.manifest.id).toBe(TMDB_METADATA_SOURCE);
    expect(tmdbMetadataProvider.manifest.required).toBe(true);
    expect(tmdbMetadataProvider.manifest.canDisable).toBe(false);
    expect(tmdbMetadataProvider.manifest.capabilities.detail).toBe(true);

    const config = tmdbMetadataConfigSchema.parse({});
    expect(config.apiKey).toBe("");
    expect(config.language).toBe("zh-CN");
  });

  it("maps TMDB identities into source/external-id pairs", async () => {
    let requestedUrl = "";
    const config = tmdbMetadataConfigSchema.parse({
      apiKey: TEST_API_KEY
    });
    const client = tmdbMetadataProvider.createClient(config, {
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return new Response(
          JSON.stringify({
            id: 42,
            title: "Test Movie",
            original_title: "Test Movie",
            release_date: "2025-01-01",
            genres: [],
            production_countries: [],
            release_dates: { results: [] }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const detail = await client.detail?.("movie", "42");
    expect(detail?.source).toBe("tmdb");
    expect(detail?.externalId).toBe("42");
    expect(detail?.title).toBe("Test Movie");
    expect(new URL(requestedUrl).pathname).toBe("/3/movie/42");
  });

  it("maps semantic image sizes to TMDB image widths", () => {
    const config = tmdbMetadataConfigSchema.parse({
      apiKey: TEST_API_KEY,
      imageBaseUrl: "https://images.example.com/"
    });
    const client = tmdbMetadataProvider.createClient(config);

    expect(client.imageUrl?.("/poster.jpg", "small")).toBe(
      "https://images.example.com/t/p/w342/poster.jpg"
    );
    expect(client.imageUrl?.("/poster.jpg", "large")).toBe(
      "https://images.example.com/t/p/w780/poster.jpg"
    );
  });

  it("keeps the app bootable without an API key while failing requests", async () => {
    const config = tmdbMetadataConfigSchema.parse({});
    const client = tmdbMetadataProvider.createClient(config);

    expect(client.imageUrl?.("/poster.jpg")).toBe(
      "https://image.tmdb.org/t/p/w500/poster.jpg"
    );
    await expect(client.detail?.("movie", "42")).rejects.toThrow(
      "尚未配置 TMDB API Key"
    );
  });
});
