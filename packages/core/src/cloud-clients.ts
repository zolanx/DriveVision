import type { CloudClientId, CredentialType } from "./types";
import type {
  PluginCloudClientCapability,
  PluginCloudClientCredentialHint,
  PluginCloudClientQrClient
} from "./plugins";

export type { CloudClientId } from "./types";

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
  shareUrlPatterns?: readonly string[];
  qrClients?: readonly PluginCloudClientQrClient[];
  credentialHints?: Partial<
    Record<CloudClientCredentialType, PluginCloudClientCredentialHint>
  >;
  capabilities: {
    shareLink: boolean;
    magnet: boolean;
    ed2k: boolean;
    subtitleOffline: boolean;
    strm: boolean;
  };
}

const registry = new Map<CloudClientId, CloudClientDefinition>();

export function registerCloudClientDefinitions(
  definitions: readonly CloudClientDefinition[]
): void {
  registry.clear();
  for (const definition of definitions) {
    registry.set(definition.id, definition);
  }
}

export function cloudClientDefinitionFromCapability(
  capability: PluginCloudClientCapability
): CloudClientDefinition {
  return {
    id: capability.id,
    name: capability.label,
    mark: capability.mark ?? capability.label.slice(0, 2),
    accent: capability.accent ?? "#64748b",
    credentialTypes: capability.credentialTypes,
    loginMethods: capability.loginMethods,
    available: true,
    shareHosts: capability.shareHosts,
    shareUrlPatterns: capability.shareUrlPatterns,
    qrClients: capability.qrClients,
    credentialHints: capability.credentialHints,
    capabilities: capability.capabilities
  };
}

export function cloudClientDefinitions(): CloudClientDefinition[] {
  return [...registry.values()];
}

export function isCloudClientId(value: unknown): value is CloudClientId {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9_.-]{0,127}$/.test(value)
  );
}

export function getCloudClientDefinition(
  cloudClientId: CloudClientId
): CloudClientDefinition {
  return registry.get(cloudClientId) ?? unknownCloudClient(cloudClientId);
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

export function isCloudClientStrmAvailable(
  cloudClientId: CloudClientId
): boolean {
  return getCloudClientDefinition(cloudClientId).capabilities.strm;
}

export function availableCloudClientDefinitions(): CloudClientDefinition[] {
  return cloudClientDefinitions().filter((client) => client.available);
}

export function supportedCloudClientIds(): CloudClientId[] {
  return availableCloudClientDefinitions().map((client) => client.id);
}

export function cloudClientCredentialLabel(
  type: CloudClientCredentialType,
  definition?: CloudClientDefinition
): string {
  return (
    definition?.credentialHints?.[type]?.label ??
    defaultCredentialLabel(type)
  );
}

export function cloudClientCredentialPlaceholder(
  cloudClientId: CloudClientId,
  type: CloudClientCredentialType,
  definition = getCloudClientDefinition(cloudClientId)
): string {
  return (
    definition.credentialHints?.[type]?.placeholder ??
    defaultCredentialPlaceholder(definition, type)
  );
}

export function cloudClientCredentialHelp(
  cloudClientId: CloudClientId,
  type: CloudClientCredentialType,
  definition = getCloudClientDefinition(cloudClientId)
): string {
  return (
    definition.credentialHints?.[type]?.help ??
    defaultCredentialHelp(definition, type)
  );
}

export function detectShareCloudClient(
  rawUrl: string,
  definitions: readonly CloudClientDefinition[] = cloudClientDefinitions()
): CloudClientId | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  for (const definition of definitions) {
    if (matchesShareUrl(definition, url)) {
      return definition.id;
    }
  }
  return null;
}

export function isCloudClientShareUrl(
  cloudClientId: CloudClientId,
  rawUrl: string,
  definitions: readonly CloudClientDefinition[] = cloudClientDefinitions()
): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const definition =
    definitions.find((item) => item.id === cloudClientId) ??
    registry.get(cloudClientId);
  return definition ? matchesShareUrl(definition, url) : false;
}

export function matchesShareUrl(
  definition: CloudClientDefinition,
  url: URL
): boolean {
  if (!definition.capabilities.shareLink) {
    return false;
  }
  if (
    !definition.shareHosts.some((host) =>
      hostMatches(url.hostname, host)
    )
  ) {
    return false;
  }
  const patterns = definition.shareUrlPatterns ?? [];
  if (patterns.length === 0) {
    return url.pathname.length > 1;
  }
  return patterns.some((pattern) => {
    try {
      return new RegExp(pattern).test(url.pathname);
    } catch {
      return false;
    }
  });
}

function unknownCloudClient(cloudClientId: CloudClientId): CloudClientDefinition {
  return {
    id: cloudClientId,
    name: cloudClientId,
    mark: cloudClientId.slice(0, 2).toUpperCase(),
    accent: "#64748b",
    credentialTypes: ["cookie"],
    loginMethods: ["cookie"],
    available: false,
    shareHosts: [],
    capabilities: {
      shareLink: false,
      magnet: false,
      ed2k: false,
      subtitleOffline: false,
      strm: false
    }
  };
}

function defaultCredentialLabel(type: CloudClientCredentialType): string {
  if (type === "cookie") {
    return "登录 Cookie";
  }
  if (type === "token") {
    return "访问 Token";
  }
  return "SSON";
}

function defaultCredentialPlaceholder(
  definition: CloudClientDefinition,
  type: CloudClientCredentialType
): string {
  if (type === "token") {
    return `粘贴${definition.name} Token`;
  }
  if (type === "sson") {
    return `粘贴${definition.name} SSON`;
  }
  return `粘贴${definition.name}网页版完整 Cookie`;
}

function defaultCredentialHelp(
  definition: CloudClientDefinition,
  type: CloudClientCredentialType
): string {
  if (type === "token") {
    return `在${definition.name}网页端登录后复制访问 Token 或登录凭据。`;
  }
  if (type === "sson") {
    return `在${definition.name}网页端登录后复制完整 SSON。`;
  }
  return `在浏览器登录${definition.name}，从开发者网页端网络请求中复制完整 Cookie。`;
}

function hostMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  const normalizedDomain = domain.toLowerCase();
  return host === normalizedDomain || host.endsWith(`.${normalizedDomain}`);
}
