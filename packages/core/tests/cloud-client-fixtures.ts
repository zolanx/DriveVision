import {
  cloudClientDefinitionFromCapability,
  registerCloudClientDefinitions
} from "../src/cloud-clients";
import type { PluginCloudClientCapability } from "../src/plugins";

const CAPABILITIES: PluginCloudClientCapability[] = [
  {
    id: "pan115",
    type: "cloud-client",
    label: "115",
    description: "115 网盘客户端。",
    loginMethods: ["qr"],
    credentialTypes: ["cookie"],
    shareHosts: ["115.com", "115cdn.com", "anxia.com"],
    shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: true,
      ed2k: false,
      subtitleOffline: true,
      strm: false
    },
    mark: "115",
    accent: "#2f9cf4"
  },
  {
    id: "quark",
    type: "cloud-client",
    label: "夸克",
    description: "夸克网盘客户端。",
    loginMethods: ["qr", "cookie"],
    credentialTypes: ["cookie"],
    shareHosts: ["quark.cn"],
    shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: true
    },
    mark: "夸",
    accent: "#5b8cff"
  },
  {
    id: "uc",
    type: "cloud-client",
    label: "UC",
    description: "UC 网盘客户端。",
    loginMethods: ["qr", "cookie"],
    credentialTypes: ["cookie"],
    shareHosts: ["uc.cn"],
    shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: true
    },
    mark: "UC",
    accent: "#ff8a1f"
  },
  {
    id: "guangya",
    type: "cloud-client",
    label: "光鸭",
    description: "光鸭网盘客户端。",
    loginMethods: ["qr", "token"],
    credentialTypes: ["token"],
    shareHosts: ["guangyapan.com"],
    shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: false
    },
    mark: "鸭",
    accent: "#f2c94c"
  },
  {
    id: "tianyi",
    type: "cloud-client",
    label: "天翼",
    description: "天翼云盘客户端。",
    loginMethods: ["qr"],
    credentialTypes: ["sson", "cookie"],
    shareHosts: ["189.cn"],
    shareUrlPatterns: ["^/t/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: false
    },
    mark: "翼",
    accent: "#4f9cf9"
  },
  {
    id: "pan123",
    type: "cloud-client",
    label: "123",
    description: "123 网盘客户端。",
    loginMethods: ["qr", "token"],
    credentialTypes: ["token"],
    shareHosts: ["123pan.com"],
    shareUrlPatterns: ["^/s/[A-Za-z0-9_-]+"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: false
    },
    mark: "123",
    accent: "#1f9d55"
  }
];

export function registerTestCloudClients(): void {
  registerCloudClientDefinitions(
    CAPABILITIES.map(cloudClientDefinitionFromCapability)
  );
}

export function clearTestCloudClients(): void {
  registerCloudClientDefinitions([]);
}
