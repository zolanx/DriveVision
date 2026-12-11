import { describe, expect, it } from "vitest";
import {
  CLOUD_CLIENT_DEFINITIONS,
  availableCloudClientDefinitions,
  detectShareCloudClient,
  getCloudClientDefinition,
  isCloudClientId,
  isCloudClientShareUrl
} from "../src/cloud-clients";

describe("cloud client registry", () => {
  it("registers the supported brand matrix and exposes adapter availability", () => {
    expect(CLOUD_CLIENT_DEFINITIONS.map((client) => client.id)).toEqual([
      "pan115",
      "quark",
      "uc",
      "guangya",
      "tianyi",
      "pan123"
    ]);
    expect(availableCloudClientDefinitions().map((client) => client.id)).toEqual([
      "pan115",
      "quark",
      "uc"
    ]);
    expect(getCloudClientDefinition("quark").name).toBe("夸克");
    expect(isCloudClientId("uc")).toBe(true);
    expect(isCloudClientId("baidu")).toBe(false);
  });

  it("detects share links by brand and rejects cross-brand paths", () => {
    expect(detectShareCloudClient("https://pan.quark.cn/s/abc123?pwd=1111")).toBe("quark");
    expect(detectShareCloudClient("https://drive.uc.cn/s/uc123")).toBe("uc");
    expect(detectShareCloudClient("https://115.com/s/abc123")).toBe("pan115");
    expect(detectShareCloudClient("https://www.guangyapan.com/s/gy123")).toBe("guangya");
    expect(detectShareCloudClient("https://cloud.189.cn/t/ty123")).toBe("tianyi");
    expect(detectShareCloudClient("https://www.123pan.com/s/pan123")).toBe("pan123");
    expect(detectShareCloudClient("https://pan.baidu.com/s/abc123")).toBeNull();
    expect(isCloudClientShareUrl("quark", "https://drive.uc.cn/s/uc123")).toBe(false);
    expect(isCloudClientShareUrl("uc", "https://drive.uc.cn/s/uc123")).toBe(true);
  });
});
