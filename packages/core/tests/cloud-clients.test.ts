import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  availableCloudClientDefinitions,
  cloudClientDefinitionFromCapability,
  cloudClientDefinitions,
  detectShareCloudClient,
  getCloudClientDefinition,
  isCloudClientId,
  isCloudClientShareUrl,
  registerCloudClientDefinitions
} from "../src/cloud-clients";
import {
  clearTestCloudClients,
  registerTestCloudClients
} from "./cloud-client-fixtures";

describe("cloud client registry", () => {
  beforeEach(registerTestCloudClients);
  afterEach(clearTestCloudClients);

  it("registers descriptors as the runtime client fact source", () => {
    expect(cloudClientDefinitions().map((client) => client.id)).toEqual([
      "pan115",
      "quark",
      "uc",
      "guangya",
      "tianyi",
      "pan123"
    ]);
    expect(
      availableCloudClientDefinitions().map((client) => client.id)
    ).toHaveLength(6);
    expect(getCloudClientDefinition("quark").name).toBe("夸克");
    expect(isCloudClientId("uc")).toBe(true);
    expect(isCloudClientId("baidu")).toBe(true);
    expect(isCloudClientId("not a capability id")).toBe(false);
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

  it("maps plugin descriptors without hard-coded brand fields", () => {
    const definition = cloudClientDefinitionFromCapability({
      id: "sample-cloud",
      type: "cloud-client",
      label: "样例",
      description: "样例客户端。",
      loginMethods: ["cookie"],
      credentialTypes: ["cookie"],
      shareHosts: ["example.com"],
      qrClients: [{ id: "web", label: "网页端" }],
      credentialHints: {
        cookie: {
          label: "样例 Cookie",
          placeholder: "粘贴样例 Cookie"
        }
      },
      capabilities: {
        shareLink: true,
        magnet: false,
        ed2k: false,
        subtitleOffline: false,
        strm: false
      }
    });

    expect(definition).toMatchObject({
      id: "sample-cloud",
      name: "样例",
      available: true,
      mark: "样例",
      accent: "#64748b",
      qrClients: [{ id: "web", label: "网页端" }]
    });
  });

  it("returns an unavailable placeholder for unknown capability ids", () => {
    registerCloudClientDefinitions([]);
    expect(getCloudClientDefinition("missing-client")).toMatchObject({
      id: "missing-client",
      available: false,
      shareHosts: []
    });
  });
});
