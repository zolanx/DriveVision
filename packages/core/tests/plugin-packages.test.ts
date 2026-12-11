import { describe, expect, it } from "vitest";
import {
  comparePluginVersions,
  isPluginApiVersionCompatible,
  parsePluginCapabilityDescriptors,
  parsePluginPackageManifest
} from "../src/plugins";

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    id: "sample-cloud-client",
    name: "示例网盘",
    description: "用于验证第三方网盘客户端运行时。",
    version: "1.0.0",
    apiVersion: "2.0",
    runtime: "worker",
    activation: "toggle",
    defaultEnabled: true,
    permissions: {
      network: ["https://api.example.com"],
      storage: "kv",
      secrets: true,
      scheduler: false,
      notifications: ["plugin.run_finished"],
      metadataSources: [],
      subscriptions: false,
      http: false,
      cloudClient: true,
      metadataProvider: false,
      notificationChannel: false,
      services: false,
      dataActions: false
    },
    entry: "dist/index.mjs",
    ...overrides
  };
}

describe("plugin package manifest", () => {
  it("parses a valid unsigned third-party cloud client", () => {
    const parsed = parsePluginPackageManifest(manifest());
    expect(parsed.id).toBe("sample-cloud-client");
    expect(parsed.permissions.cloudClient).toBe(true);
    expect(parsed.activation).toBe("toggle");
    expect(parsed.defaultEnabled).toBe(true);
  });

  it("rejects a non-toggle plugin that is disabled by default", () => {
    expect(() =>
      parsePluginPackageManifest(
        manifest({ activation: "required", defaultEnabled: false })
      )
    ).toThrow(/默认启用/);
  });

  it("parses a task worker without a cloud client descriptor", () => {
    const parsed = parsePluginPackageManifest(
      manifest({
        id: "douban-wish-worker",
        activation: "toggle",
        defaultEnabled: false,
        permissions: {
          network: ["https://www.douban.com"],
          storage: "kv",
          secrets: false,
          scheduler: false,
          notifications: ["plugin.run_finished"],
          metadataSources: ["douban", "tmdb"],
          subscriptions: true,
          http: true,
          cloudClient: false,
          metadataProvider: false,
          notificationChannel: false,
          services: false,
          dataActions: true
        }
      })
    );
    expect(parsed.defaultEnabled).toBe(false);
    expect(parsed.permissions.subscriptions).toBe(true);
  });

  it("rejects the removed manifest fields", () => {
    expect(() =>
      parsePluginPackageManifest(
        manifest({
          categories: ["cloud-client"]
        })
      )
    ).toThrow(/Unrecognized key/);
  });

  it("rejects non-HTTPS network patterns", () => {
    expect(() =>
      parsePluginPackageManifest(
        manifest({
          permissions: {
            ...(manifest().permissions as Record<string, unknown>),
            network: ["http://api.example.com"]
          }
        })
      )
    ).toThrow(/HTTPS/);
  });

  it("rejects entry paths outside the package", () => {
    expect(() =>
      parsePluginPackageManifest(manifest({ entry: "../index.mjs" }))
    ).toThrow(/入口/);
  });
});

describe("plugin API compatibility", () => {
  it("accepts the same major with a lower or equal minor", () => {
    expect(isPluginApiVersionCompatible("2.0")).toBe(true);
    expect(isPluginApiVersionCompatible("2.0", "2.1")).toBe(true);
    expect(isPluginApiVersionCompatible("2.1", "2.0")).toBe(false);
    expect(isPluginApiVersionCompatible("3.0", "2.0")).toBe(false);
    expect(isPluginApiVersionCompatible("2", "2.0")).toBe(false);
  });
});

describe("plugin capability descriptors", () => {
  it("parses a cloud client capability", () => {
    const capabilities = parsePluginCapabilityDescriptors([
      {
        id: "sample-cloud-client.pan115",
        type: "cloud-client",
        label: "示例网盘",
        description: "示例网盘客户端。",
        loginMethods: ["cookie"],
        credentialTypes: ["cookie"],
        shareHosts: ["example.com"],
        capabilities: {
          shareLink: true,
          magnet: false,
          ed2k: false,
          subtitleOffline: false,
          strm: false
        }
      }
    ]);
    expect(capabilities[0]?.type).toBe("cloud-client");
  });

  it("rejects duplicate capability ids", () => {
    const task = {
      id: "sample.sync",
      type: "task" as const,
      label: "同步",
      description: "",
      schedules: [],
      manualRun: true
    };
    expect(() =>
      parsePluginCapabilityDescriptors([task, task])
    ).toThrow(/重复/);
  });

  it("rejects more than one task capability per plugin", () => {
    expect(() =>
      parsePluginCapabilityDescriptors([
        {
          id: "sample.one",
          type: "task",
          label: "一",
          description: "",
          schedules: [],
          manualRun: true
        },
        {
          id: "sample.two",
          type: "task",
          label: "二",
          description: "",
          schedules: [],
          manualRun: true
        }
      ])
    ).toThrow(/task/);
  });
});

describe("plugin version ordering", () => {
  it("orders releases and prereleases", () => {
    expect(comparePluginVersions("1.0.0", "1.0.0")).toBe(0);
    expect(comparePluginVersions("1.0.1", "1.0.0")).toBe(1);
    expect(comparePluginVersions("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(comparePluginVersions("1.0.0-beta.2", "1.0.0-beta.1")).toBe(1);
  });
});
