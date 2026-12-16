import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isUrlAllowedByPluginPermissions,
  parsePluginPackageManifest
} from "../src/plugins";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);
const builtinRoot = join(repoRoot, "plugins", "builtin");

const EXPECTED = [
  { id: "pan115", activation: "toggle", defaultEnabled: true },
  { id: "quark", activation: "toggle", defaultEnabled: true },
  { id: "uc", activation: "toggle", defaultEnabled: true },
  { id: "guangya", activation: "toggle", defaultEnabled: true },
  { id: "tianyi", activation: "toggle", defaultEnabled: true },
  { id: "pan123", activation: "toggle", defaultEnabled: true },
  { id: "douban-wish", activation: "toggle", defaultEnabled: false },
  { id: "tmdb", activation: "required", defaultEnabled: true },
  { id: "douban", activation: "always-on", defaultEnabled: true },
  { id: "wecom_robot", activation: "always-on", defaultEnabled: true }
] as const;

describe("built-in plugin packages", () => {
  it("contains exactly the ten completed plugins with manifest v2", () => {
    for (const expected of EXPECTED) {
      const directory = join(builtinRoot, expected.id);
      const raw = JSON.parse(
        readFileSync(join(directory, "manifest.json"), "utf8")
      ) as Record<string, unknown>;
      const manifest = parsePluginPackageManifest(raw);
      expect(manifest.id).toBe(expected.id);
      expect(manifest.schemaVersion).toBe(2);
      expect(manifest.apiVersion).toBe("2.0");
      expect(manifest.runtime).toBe("worker");
      expect(manifest.activation).toBe(expected.activation);
      expect(manifest.defaultEnabled).toBe(expected.defaultEnabled);
      expect(raw).not.toHaveProperty("categories");
      expect(raw).not.toHaveProperty("required");
      expect(raw).not.toHaveProperty("canDisable");
      expect(raw).not.toHaveProperty("configSchema");
      expect(existsSync(join(directory, "src", "index.ts"))).toBe(true);
      if (manifest.dataView) {
        expect(manifest.ui?.dataView).toBeTruthy();
        expect(
          existsSync(join(directory, ...manifest.ui!.dataView!.split("/")))
        ).toBe(true);
      }
    }
  });

  it("allows both built-in TMDB API servers", () => {
    const raw = JSON.parse(
      readFileSync(join(builtinRoot, "tmdb", "manifest.json"), "utf8")
    ) as Record<string, unknown>;
    const manifest = parsePluginPackageManifest(raw);
    expect(
      isUrlAllowedByPluginPermissions(
        "https://api.themoviedb.org/3/movie/1",
        manifest.permissions.network
      )
    ).toBe(true);
    expect(
      isUrlAllowedByPluginPermissions(
        "https://api.tmdb.org/3/movie/1",
        manifest.permissions.network
      )
    ).toBe(true);
  });
});
