import "server-only";
import {
  AppError,
  isAppError,
  doubanImageUrl,
  tmdbImageUrl,
  type MetadataClient,
  type MetadataImageSize,
  type MetadataProviderManifest
} from "@drivevision/core";
import { listPluginCapabilities } from "./plugin-capabilities.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";

type MetadataWorkerMethod =
  | "metadataProvider.discoverAll"
  | "metadataProvider.discover"
  | "metadataProvider.search"
  | "metadataProvider.detail"
  | "metadataProvider.season"
  | "metadataProvider.healthCheck";

type MetadataCapabilityKey =
  | "discoverAll"
  | "discover"
  | "search"
  | "detail"
  | "season"
  | "healthCheck";

const CAPABILITY_BY_METHOD: Record<
  MetadataWorkerMethod,
  MetadataCapabilityKey
> = {
  "metadataProvider.discoverAll": "discoverAll",
  "metadataProvider.discover": "discover",
  "metadataProvider.search": "search",
  "metadataProvider.detail": "detail",
  "metadataProvider.season": "season",
  "metadataProvider.healthCheck": "healthCheck"
};

const METADATA_WORKER_ERROR_CODES = new Set([
  "VALIDATION_ERROR",
  "PROVIDER_NOT_SUPPORTED",
  "TMDB_NOT_CONFIGURED",
  "TMDB_TIMEOUT",
  "TMDB_UPSTREAM_ERROR",
  "DOUBAN_TIMEOUT",
  "DOUBAN_UPSTREAM_ERROR",
  "METADATA_UPSTREAM_ERROR"
]);

const TMDB_IMAGE_SIZES: Record<
  MetadataImageSize,
  "w342" | "w500" | "w780" | "original"
> = {
  small: "w342",
  medium: "w500",
  large: "w780",
  original: "original"
};

export interface WorkerMetadataClientInput {
  manifest: MetadataProviderManifest;
  config: Record<string, unknown>;
}

export function createWorkerMetadataClient(
  input: WorkerMetadataClientInput
): MetadataClient {
  const capabilities = input.manifest.capabilities;
  const client: MetadataClient = {
    source: input.manifest.id,
    imageUrl(path, size = "medium") {
      return buildMetadataImageUrl(
        input.manifest.id,
        input.config,
        path,
        size
      );
    }
  };

  if (capabilities.discoverAll) {
    client.discoverAll = () =>
      invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.discoverAll",
        {}
      );
  }
  if (capabilities.discover) {
    client.discover = (mediaType, params = {}) =>
      invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.discover",
        { mediaType, params }
      );
  }
  if (capabilities.search) {
    client.search = (query, page = 1) =>
      invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.search",
        { query, page }
      );
  }
  if (capabilities.detail) {
    client.detail = (mediaType, externalId) =>
      invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.detail",
        { mediaType, externalId }
      );
  }
  if (capabilities.season) {
    client.season = (externalId, seasonNumber) =>
      invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.season",
        { externalId, seasonNumber }
      );
  }
  if (capabilities.healthCheck) {
    client.healthCheck = async () => {
      await invokeMetadataProvider(
        input.manifest.id,
        "metadataProvider.healthCheck",
        {}
      );
    };
  }
  return client;
}

export async function invokeMetadataProvider<T>(
  source: string,
  method: MetadataWorkerMethod,
  params: unknown
): Promise<T> {
  const [runtime, capabilities] = await Promise.all([
    loadRuntimePluginPackage(source, { requireEnabled: true }),
    listPluginCapabilities({
      pluginId: source,
      type: "metadata-provider",
      status: "active"
    })
  ]);
  if (
    runtime.manifest.runtime !== "worker" ||
    !runtime.manifest.permissions.metadataProvider
  ) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      `${runtime.manifest.name}未声明元数据适配器能力。`
    );
  }
  const capability = capabilities.find(
    (item) =>
      item.id === source && item.descriptor.type === "metadata-provider"
  )?.descriptor;
  if (!capability || capability.type !== "metadata-provider") {
    throw new AppError(
      "PLUGIN_CAPABILITY_UNAVAILABLE",
      `${runtime.manifest.name}尚未注册元数据适配器能力。`
    );
  }
  if (!capability.capabilities[CAPABILITY_BY_METHOD[method]]) {
    throw new AppError(
      "PROVIDER_NOT_SUPPORTED",
      `${runtime.manifest.name}不支持当前元数据操作。`
    );
  }
  try {
    return await callRuntimePlugin<T>(runtime, method, params);
  } catch (error) {
    throw mapMetadataWorkerError(error);
  }
}

export function mapMetadataWorkerError(error: unknown): unknown {
  if (!isAppError(error) || error.code !== "PLUGIN_WORKER_ERROR") {
    return error;
  }
  const outer = recordValue(error.details);
  const workerData = recordValue(outer.data);
  const workerCode =
    typeof workerData.code === "string" ? workerData.code : null;
  if (!workerCode || !METADATA_WORKER_ERROR_CODES.has(workerCode)) {
    return error;
  }
  return new AppError(workerCode, error.message, {
    details: workerData
  });
}

function buildMetadataImageUrl(
  source: string,
  config: Record<string, unknown>,
  path: string | null,
  size: MetadataImageSize
): string | null {
  if (!path) {
    return null;
  }
  if (source === "tmdb") {
    return tmdbImageUrl(
      path,
      TMDB_IMAGE_SIZES[size],
      typeof config.imageBaseUrl === "string"
        ? config.imageBaseUrl
        : undefined
    );
  }
  if (source === "douban") {
    return doubanImageUrl(path);
  }
  return null;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
