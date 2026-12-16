import "server-only";
import {
  AppError,
  isAppError,
  MediaIdentityResolver,
  metadataProviderRegistry,
  normalizeMetadataExternalId,
  TMDB_NOT_CONFIGURED,
  type MediaIdentityResolverOptions,
  type MetadataClient,
  type MetadataImageSize,
  type MetadataProviderManifest
} from "@drivevision/core";
import { getSettings } from "./settings.server";
import type { AppSettings } from "./settings.server";
import { createWorkerMetadataClient } from "./metadata-worker.server";

export interface MetadataRuntime {
  source: string;
  manifest: MetadataProviderManifest;
  client: MetadataClient;
}

export interface MetadataIdentityInput {
  mediaType: "movie" | "tv";
  metadataSource?: string;
  externalId?: string;
}

export interface ResolvedMetadataIdentity {
  source: string;
  mediaType: "movie" | "tv";
  externalId: string;
}

export function resolveMetadataSource(
  settings: AppSettings,
  requestedSource?: string
): string {
  const source = requestedSource?.trim() || settings.defaultMetadataSource;
  if (!settings.metadataProviderIds.includes(source)) {
    throw new AppError("VALIDATION_ERROR", `未知的元数据源：${source}。`);
  }
  return source;
}

export function isMetadataProviderNotConfigured(error: unknown): boolean {
  return error instanceof AppError && error.code === TMDB_NOT_CONFIGURED;
}

export function resolveSearchMetadataSources(
  settings: AppSettings
): string[] {
  const sources = settings.searchMetadataSources.filter((source) =>
    settings.metadataProviderIds.includes(source)
  );
  return sources.length > 0 ? sources : [settings.defaultMetadataSource];
}

export function resolveMetadataIdentity(
  settings: AppSettings,
  input: MetadataIdentityInput
): ResolvedMetadataIdentity {
  const source = input.metadataSource?.trim();
  if (!source) {
    throw new AppError("VALIDATION_ERROR", "缺少元数据来源。");
  }
  if (!settings.metadataProviderIds.includes(source)) {
    throw new AppError("VALIDATION_ERROR", `未知的元数据源：${source}。`);
  }
  const externalId = normalizeMetadataExternalId(input.externalId ?? "");
  return {
    source,
    mediaType: input.mediaType,
    externalId
  };
}

export async function resolveMetadataRequestIdentity(
  input: MetadataIdentityInput
): Promise<ResolvedMetadataIdentity> {
  return resolveMetadataIdentity(await getSettings(), input);
}

export function resolveMetadataProviderConfig(
  settings: AppSettings,
  source: string
): Record<string, unknown> {
  if (!settings.metadataProviderIds.includes(source)) {
    throw new AppError("VALIDATION_ERROR", `未知的元数据源：${source}。`);
  }
  const provider = metadataProviderRegistry.require(source);
  const rawConfig = {
    ...(settings.metadataProviderConfigs[source] ?? {}),
    ...(settings.metadataProviderSecrets[source] ?? {})
  };
  const parsed = provider.manifest.configSchema.safeParse(rawConfig);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      `${provider.manifest.name}配置不合法：${
        parsed.error.issues[0]?.message ?? "请检查设置。"
      }`,
      { details: parsed.error.flatten() }
    );
  }
  return parsed.data as Record<string, unknown>;
}

export function metadataAdapterImplementation(): "worker" | "host" {
  return process.env.METADATA_ADAPTER_IMPLEMENTATION?.trim().toLowerCase() ===
    "host"
    ? "host"
    : "worker";
}

export function createMetadataRuntime(
  settings: AppSettings,
  requestedSource?: string
): MetadataRuntime {
  const source = resolveMetadataSource(settings, requestedSource);
  const provider = metadataProviderRegistry.require(source);
  const config = resolveMetadataProviderConfig(settings, source);
  try {
    if (metadataAdapterImplementation() === "worker") {
      return {
        source,
        manifest: provider.manifest,
        client: createWorkerMetadataClient({
          manifest: provider.manifest,
          config: publicMetadataConfig(provider.manifest, config)
        })
      };
    }
    return {
      source,
      manifest: provider.manifest,
      client: provider.createClient(config, {
        resolveMetadataClient: (targetSource) =>
          createMetadataRuntime(settings, targetSource).client
      })
    };
  } catch (error) {
    if (isAppError(error)) {
      throw error;
    }
    throw new AppError(
      "INTERNAL_ERROR",
      `${provider.manifest.name}初始化失败。`,
      { cause: error }
    );
  }
}

export function createMediaIdentityResolver(
  settings: AppSettings,
  options: MediaIdentityResolverOptions = {}
): MediaIdentityResolver {
  return new MediaIdentityResolver(
    (source) => {
      try {
        return createMetadataRuntime(settings, source).client;
      } catch (error) {
        if (isAppError(error) && error.code === "VALIDATION_ERROR") {
          return null;
        }
        throw error;
      }
    },
    undefined,
    options
  );
}

export function metadataImageUrl(
  runtime: MetadataRuntime,
  path: string | null,
  size: MetadataImageSize = "medium"
): string | null {
  return runtime.client.imageUrl?.(path, size) ?? null;
}

export function metadataImageUrlForSource(
  settings: AppSettings,
  source: string,
  path: string | null,
  size: MetadataImageSize = "medium"
): string | null {
  try {
    return metadataImageUrl(
      createMetadataRuntime(settings, source),
      path,
      size
    );
  } catch {
    return null;
  }
}

export function metadataSourceLabel(runtime: MetadataRuntime): string {
  return runtime.manifest.name;
}

function publicMetadataConfig(
  manifest: MetadataProviderManifest,
  config: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...config };
  for (const field of manifest.configFields) {
    if (field.secret) {
      delete result[field.key];
    }
  }
  return result;
}
