import { describe, expect, it } from "vitest";
import {
  parseGitHubRepositoryUrl,
  parsePluginRepositoryIndex,
  pluginRepositoryLabels,
  repositoryBlobUrl,
  repositoryIndexUrl,
  repositoryRawUrl
} from "../src/plugin-repositories";

describe("plugin repository index", () => {
  it("accepts a root index with multiple stable plugins", () => {
    const index = parsePluginRepositoryIndex({
      schemaVersion: 1,
      plugins: {
        "example-plugin": {
          name: "示例插件",
          description: "示例简介",
          version: "1.2.0",
          author: "DriveVision",
          icon: "icons/example.svg",
          apiVersion: "2.0",
          release: true,
          labels: ["工具", "订阅"],
          readme: "README.md"
        }
      }
    });

    expect(index.plugins["example-plugin"]?.version).toBe("1.2.0");
    expect(pluginRepositoryLabels(index.plugins["example-plugin"]!)).toEqual([
      "工具",
      "订阅"
    ]);
  });

  it("rejects unstable versions and unsafe icon paths", () => {
    expect(() =>
      parsePluginRepositoryIndex({
        schemaVersion: 1,
        plugins: {
          example: {
            name: "示例",
            description: "简介",
            version: "1.2.0-beta.1",
            author: "作者",
            icon: "icons/example.svg",
            apiVersion: "2.0",
            release: true
          }
        }
      })
    ).toThrow();

    expect(() =>
      parsePluginRepositoryIndex({
        schemaVersion: 1,
        plugins: {
          example: {
            name: "示例",
            description: "简介",
            version: "1.2.0",
            author: "作者",
            icon: "../example.svg",
            apiVersion: "2.0",
            release: true
          }
        }
      })
    ).toThrow();
  });
});

describe("GitHub plugin repository URLs", () => {
  it("normalizes public repository URLs and rejects unsupported hosts", () => {
    expect(parseGitHubRepositoryUrl("https://github.com/owner/repo.git")).toEqual({
      owner: "owner",
      repo: "repo",
      url: "https://github.com/owner/repo"
    });
    expect(() =>
      parseGitHubRepositoryUrl("https://gitlab.com/owner/repo")
    ).toThrow();
    expect(() =>
      parseGitHubRepositoryUrl("https://github.com/owner")
    ).toThrow();
  });

  it("builds raw, blob and index URLs", () => {
    const repository = { owner: "owner", repo: "repo" };
    expect(repositoryIndexUrl(repository)).toBe(
      "https://raw.githubusercontent.com/owner/repo/HEAD/plugins.json"
    );
    expect(repositoryRawUrl(repository, "icons/示例.svg")).toContain(
      "/HEAD/icons/"
    );
    expect(repositoryBlobUrl(repository, "README.md")).toBe(
      "https://github.com/owner/repo/blob/HEAD/README.md"
    );
  });
});
