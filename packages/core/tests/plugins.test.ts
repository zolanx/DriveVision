import { describe, expect, it } from "vitest";
import {
  PLUGIN_KV_LIMITS,
  assertPluginCollection,
  assertPluginId,
  assertPluginKey,
  isPrivateHostname,
  isUrlAllowedByPluginPermissions,
  measurePluginValueBytes
} from "../src/plugins";

describe("plugin identifiers and storage keys", () => {
  it("accepts stable plugin IDs and rejects path-like IDs", () => {
    expect(assertPluginId("douban-wish")).toBe("douban-wish");
    expect(() => assertPluginId("Douban-Wish")).toThrow();
    expect(() => assertPluginId("../douban-wish")).toThrow();
  });

  it("accepts collection names and JSON-safe keys", () => {
    expect(assertPluginCollection("records")).toBe("records");
    expect(assertPluginKey("ahbei:26647117")).toBe("ahbei:26647117");
    expect(() => assertPluginCollection("Records")).toThrow();
    expect(() => assertPluginKey("../record")).toThrow();
  });

  it("measures UTF-8 JSON payload size", () => {
    expect(measurePluginValueBytes({ title: "测试" })).toBe(
      Buffer.byteLength(JSON.stringify({ title: "测试" }), "utf8")
    );
    expect(measurePluginValueBytes({ title: "测试" })).toBeLessThan(
      PLUGIN_KV_LIMITS.maxValueBytes
    );
    expect(() => measurePluginValueBytes(undefined)).toThrow();
  });
});

describe("plugin outbound network permissions", () => {
  it("allows only declared HTTPS origins", () => {
    expect(
      isUrlAllowedByPluginPermissions(
        "https://www.douban.com/feed/people/ahbei/interests",
        ["https://www.douban.com"]
      )
    ).toBe(true);
    expect(
      isUrlAllowedByPluginPermissions(
        "https://movie.douban.com/subject/1/",
        ["https://www.douban.com"]
      )
    ).toBe(false);
    expect(
      isUrlAllowedByPluginPermissions("http://www.douban.com/", [
        "https://www.douban.com"
      ])
    ).toBe(false);
  });

  it("blocks local and private network targets", () => {
    expect(isPrivateHostname("127.0.0.1")).toBe(true);
    expect(isPrivateHostname("192.168.1.10")).toBe(true);
    expect(isPrivateHostname("100.64.0.1")).toBe(true);
    expect(isPrivateHostname("198.18.0.1")).toBe(true);
    expect(isPrivateHostname("203.0.113.10")).toBe(true);
    expect(isPrivateHostname("224.0.0.1")).toBe(true);
    expect(isPrivateHostname("localhost.")).toBe(true);
    expect(isPrivateHostname("intranet.internal")).toBe(true);
    expect(isPrivateHostname("::1")).toBe(true);
    expect(isPrivateHostname("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateHostname("::ffff:7f00:1")).toBe(true);
    expect(isPrivateHostname("::ffff:808:808")).toBe(false);
    expect(isPrivateHostname("fc00::1")).toBe(true);
    expect(isPrivateHostname("fd12:3456::1")).toBe(true);
    expect(isPrivateHostname("fe80::1")).toBe(true);
    expect(isPrivateHostname("2001:db8::1")).toBe(true);
    expect(isPrivateHostname("2001:4860:4860::8888")).toBe(false);
    expect(isPrivateHostname("www.douban.com")).toBe(false);
    expect(isPrivateHostname("fc2.com")).toBe(false);
    expect(isPrivateHostname("fdic.gov")).toBe(false);
    expect(
      isUrlAllowedByPluginPermissions("https://127.0.0.1/", [
        "https://127.0.0.1"
      ])
    ).toBe(false);
    expect(
      isUrlAllowedByPluginPermissions("https://[::ffff:127.0.0.1]/", [
        "https://[::ffff:127.0.0.1]"
      ])
    ).toBe(false);
  });
});
