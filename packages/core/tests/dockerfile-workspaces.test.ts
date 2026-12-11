import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findMissingWorkspaceManifests,
  listDepsCopySources
} from "../../../scripts/check-docker-workspace-manifests.mjs";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);

describe("Dockerfile workspace manifests", () => {
  it("extracts copy sources from the deps stage only", () => {
    const dockerfile = [
      "FROM base AS deps",
      "COPY package.json package-lock.json* ./",
      "COPY packages/core/package.json packages/core/package.json",
      "RUN npm install",
      "COPY packages/plugin-sdk/package.json packages/plugin-sdk/package.json",
      "FROM base AS builder",
      "COPY --from=builder /app ./"
    ].join("\n");

    expect(listDepsCopySources(dockerfile)).toEqual([
      "package.json",
      "package-lock.json*",
      "packages/core/package.json"
    ]);
  });

  it("keeps every workspace manifest in the real Dockerfile", () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(repoRoot, "package.json"), "utf8")
    ) as { workspaces?: string[] };
    const dockerfile = readFileSync(resolve(repoRoot, "Dockerfile"), "utf8");

    expect(
      findMissingWorkspaceManifests(packageJson, dockerfile, repoRoot)
    ).toEqual([]);
  });

  it("reports a missing workspace manifest", () => {
    const dockerfile = [
      "FROM base AS deps",
      "COPY packages/core/package.json packages/core/package.json",
      "RUN npm install"
    ].join("\n");
    const packageJson = {
      workspaces: ["packages/*"]
    };

    expect(
      findMissingWorkspaceManifests(packageJson, dockerfile, repoRoot)
    ).toContain("packages/plugin-sdk/package.json");
  });
});
