import type { CloudClientId, CredentialType } from "./types";
import type { PluginManifest } from "./plugins";

export type { CloudClientId } from "./types";

export const CLOUD_CLIENT_IDS = [
  "pan115",
  "quark",
  "uc",
  "guangya",
  "tianyi",
  "pan123"
] as const satisfies readonly CloudClientId[];

export type CloudClientLoginMethod = "qr" | "cookie" | "token" | "sson";
export type CloudClientCredentialType = CredentialType;

export interface CloudClientDefinition {
  id: CloudClientId;
  name: string;
  mark: string;
  accent: string;
  credentialTypes: readonly CloudClientCredentialType[];
  loginMethods: readonly CloudClientLoginMethod[];
  available: boolean;
  shareHosts: readonly string[];
  capabilities: {
    shareLink: boolean;
    magnet: boolean;
    ed2k: boolean;
    subtitleOffline: boolean;
    strm: boolean;
  };
}

export const CLOUD_CLIENT_DEFINITIONS: readonly CloudClientDefinition[] = [
  {
    id: "pan115",
    name: "115",
    mark: "115",
    accent: "#2f9cf4",
    credentialTypes: ["cookie"],
    loginMethods: ["qr"],
    available: true,
    shareHosts: ["115.com", "115cdn.com", "anxia.com"],
    capabilities: {
      shareLink: true,
      magnet: true,
      ed2k: false,
      subtitleOffline: true,
      strm: false
    }
  },
  {
    id: "quark",
    name: "夸克",
    mark: "夸",
    accent: "#5b8cff",
    credentialTypes: ["cookie"],
    loginMethods: ["qr", "cookie"],
    available: true,
    shareHosts: ["quark.cn"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: true
    }
  },
  {
    id: "uc",
    name: "UC",
    mark: "UC",
    accent: "#ff8a1f",
    credentialTypes: ["cookie"],
    loginMethods: ["qr", "cookie"],
    available: true,
    shareHosts: ["drive.uc.cn", "fast.uc.cn"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: true
    }
  },
  {
    id: "guangya",
    name: "光鸭",
    mark: "鸭",
    accent: "#f2c94c",
    credentialTypes: ["token"],
    loginMethods: ["token"],
    available: false,
    shareHosts: ["guangyapan.com"],
    capabilities: {
      shareLink: true,
      magnet: true,
      ed2k: true,
      subtitleOffline: true,
      strm: false
    }
  },
  {
    id: "tianyi",
    name: "天翼",
    mark: "翼",
    accent: "#4f9cf9",
    credentialTypes: ["sson", "cookie"],
    loginMethods: ["qr"],
    available: false,
    shareHosts: ["cloud.189.cn"],
    capabilities: {
      shareLink: true,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: false
    }
  },
  {
    id: "pan123",
    name: "123",
    mark: "123",
    accent: "#1f9d55",
    credentialTypes: ["token"],
    loginMethods: ["token"],
    available: false,
    shareHosts: ["123pan.com", "123684.com", "123865.com", "yun.123pan.com"],
    capabilities: {
      shareLink: true,
      magnet: true,
      ed2k: true,
      subtitleOffline: true,
      strm: false
    }
  }
];

export function isCloudClientId(value: unknown): value is CloudClientId {
  return (
    typeof value === "string" &&
    CLOUD_CLIENT_IDS.includes(value as CloudClientId)
  );
}

export function getCloudClientDefinition(
  cloudClientId: CloudClientId
): CloudClientDefinition {
  const definition = CLOUD_CLIENT_DEFINITIONS.find(
    (item) => item.id === cloudClientId
  );
  if (!definition) {
    throw new Error(`Unknown cloud client: ${cloudClientId}`);
  }
  return definition;
}

export function cloudClientLabel(cloudClientId: CloudClientId): string {
  return getCloudClientDefinition(cloudClientId).name;
}

export function cloudClientMark(cloudClientId: CloudClientId): string {
  return getCloudClientDefinition(cloudClientId).mark;
}

export function isCloudClientAvailable(cloudClientId: CloudClientId): boolean {
  return getCloudClientDefinition(cloudClientId).available;
}

export function isCloudClientStrmAvailable(cloudClientId: CloudClientId): boolean {
  return getCloudClientDefinition(cloudClientId).capabilities.strm;
}

export function availableCloudClientDefinitions(): CloudClientDefinition[] {
  return CLOUD_CLIENT_DEFINITIONS.filter((client) => client.available);
}

export function supportedCloudClientIds(): CloudClientId[] {
  return availableCloudClientDefinitions().map((client) => client.id);
}

export function builtInCloudClientManifest(
  definition: CloudClientDefinition
): PluginManifest {
  return {
    schemaVersion: 2,
    id: definition.id,
    name: definition.name,
    description: `${definition.name}内置网盘客户端。`,
    version: "1.0.0",
    apiVersion: "2.0",
    runtime: "worker",
    activation: "toggle",
    defaultEnabled: definition.available,
    entry: "dist/index.mjs",
    dataView: true,
    ui: {
      dataView: "ui/data.html"
    },
    permissions: {
      network: [],
      storage: "none",
      secrets: false,
      scheduler: false,
      notifications: [],
      metadataSources: [],
      subscriptions: false,
      http: false,
      cloudClient: true,
      metadataProvider: false,
      notificationChannel: false,
      services: false,
      dataActions: false
    }
  };
}

export function cloudClientCredentialLabel(
  type: CloudClientCredentialType
): string {
  if (type === "cookie") {
    return "登录 Cookie";
  }
  if (type === "token") {
    return "访问 Token";
  }
  return "SSON";
}

export function cloudClientCredentialPlaceholder(
  cloudClientId: CloudClientId,
  type: CloudClientCredentialType
): string {
  if (type === "token") {
    return `粘贴${cloudClientLabel(cloudClientId)} Token`;
  }
  if (type === "sson") {
    return `粘贴${cloudClientLabel(cloudClientId)} SSON`;
  }
  return `粘贴${cloudClientLabel(cloudClientId)}网页版完整 Cookie`;
}

export function detectShareCloudClient(rawUrl: string): CloudClientId | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  for (const definition of CLOUD_CLIENT_DEFINITIONS) {
    if (!definition.capabilities.shareLink) {
      continue;
    }
    if (!definition.shareHosts.some((host) => hostMatches(url.hostname, host))) {
      continue;
    }
    if (definition.id === "tianyi") {
      if (/^\/t\/[A-Za-z0-9_-]+/.test(url.pathname)) {
        return definition.id;
      }
      continue;
    }
    if (/^\/s\/[A-Za-z0-9_-]+/.test(url.pathname)) {
      return definition.id;
    }
  }
  return null;
}

export function isCloudClientShareUrl(
  cloudClientId: CloudClientId,
  rawUrl: string
): boolean {
  return detectShareCloudClient(rawUrl) === cloudClientId;
}

function hostMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  const normalizedDomain = domain.toLowerCase();
  return host === normalizedDomain || host.endsWith(`.${normalizedDomain}`);
}
