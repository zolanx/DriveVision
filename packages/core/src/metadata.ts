import { z } from "zod";
import { AppError } from "./errors";
import type { CategoryKey, MediaType } from "./types";

export const METADATA_PROVIDER_CONTRACT_VERSION = 1;

const METADATA_PROVIDER_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

export type MetadataImageSize = "small" | "medium" | "large" | "original";

export interface MetadataSourceRef {
  source: string;
  mediaType: MediaType;
  externalId: string;
}

export function normalizeMetadataExternalId(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new AppError("VALIDATION_ERROR", "元数据外部 ID 不能为空。");
  }
  if (normalized.length > 200) {
    throw new AppError("VALIDATION_ERROR", "元数据外部 ID 不能超过 200 个字符。");
  }
  return normalized;
}

export function metadataIdentityKey(
  input: Pick<MetadataSourceRef, "source" | "mediaType" | "externalId">
): string {
  return `${input.source}:${input.mediaType}:${input.externalId}`;
}

export interface MetadataMediaSummary extends MetadataSourceRef {
  title: string;
  originalTitle: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  genreIds: number[];
  popularity: number;
  voteAverage: number;
}

export interface MetadataSeason {
  seasonNumber: number;
  title: string;
  overview: string;
  airDate: string | null;
  episodeCount: number;
  posterPath: string | null;
}

export interface MetadataEpisode {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  overview: string;
  airDate: string | null;
  runtime: number | null;
  stillPath: string | null;
}

export interface MetadataEpisodeAir {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate: string | null;
}

export interface MetadataCertification {
  country: string;
  rating: string;
  language: string | null;
  releaseType: number | null;
  source: string;
}

export interface MetadataCreditPerson {
  id: string | null;
  name: string;
  role: string | null;
  avatarPath: string | null;
}

export interface MetadataMediaCredits {
  directors: MetadataCreditPerson[];
  writers: MetadataCreditPerson[];
  cast: MetadataCreditPerson[];
}

export interface MetadataExternalIds {
  tmdb?: string;
}

export interface MetadataMediaDetail extends MetadataMediaSummary {
  genres: Array<{ id: number; name: string }>;
  status: string;
  releaseDate: string | null;
  runtime: number | null;
  numberOfSeasons: number;
  seasons: MetadataSeason[];
  sourceSeasonNumber?: number | null;
  externalIds?: MetadataExternalIds;
  originalLanguage: string | null;
  countries: string[];
  certifications: MetadataCertification[];
  restricted: boolean;
  nextEpisodeToAir: MetadataEpisodeAir | null;
  lastEpisodeToAir: MetadataEpisodeAir | null;
  ratingCount?: number;
  credits?: MetadataMediaCredits;
}

export interface MetadataDiscoverGroup {
  key: CategoryKey;
  title: string;
  items: MetadataMediaSummary[];
}

export interface MetadataProviderCapabilities {
  discover: boolean;
  discoverAll?: boolean;
  search: boolean;
  detail: boolean;
  season: boolean;
  imageUrl: boolean;
  healthCheck: boolean;
}

export interface MetadataConfigOption {
  value: string;
  label: string;
}

export interface MetadataConfigField {
  key: string;
  label: string;
  type: "text" | "password" | "url" | "select" | "number";
  required: boolean;
  secret?: boolean;
  placeholder?: string;
  help?: string;
  options?: readonly MetadataConfigOption[];
  min?: number;
  max?: number;
}

export interface MetadataClientContext {
  fetchImpl?: typeof fetch;
  resolveMetadataClient?: (source: string) => MetadataClient;
}

export interface MetadataSubscriptionResolutionInput {
  mediaType: MediaType;
  externalId: string;
  seasonNumbers?: readonly number[];
}

export interface MetadataSubscriptionSeason {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  airDate: string | null;
  episodes: MetadataEpisode[];
}

export interface MetadataSubscriptionResolution {
  mediaType: MediaType;
  externalId: string;
  title: string;
  year: number | null;
  seasons: MetadataSubscriptionSeason[];
}

export interface MetadataSeasonMapping {
  sourceSeasonNumber: number;
  canonicalSeasonNumbers: number[];
}

export interface MetadataCanonicalResolution {
  mediaType: MediaType;
  externalId: string;
  canonicalSource: string;
  canonicalExternalId: string;
  canonicalMediaType: MediaType;
  title: string;
  year: number | null;
  seasonMappings: MetadataSeasonMapping[];
  matchMethod?: "tmdb_id" | "title_year";
}

export interface MetadataAdapter {
  readonly source: string;
  discoverAll?(): Promise<MetadataDiscoverGroup[]>;
  discover?(
    mediaType: MediaType,
    params?: Record<string, string>
  ): Promise<MetadataMediaSummary[]>;
  search?(
    query: string,
    page?: number
  ): Promise<MetadataMediaSummary[]>;
  detail?(
    mediaType: MediaType,
    externalId: string
  ): Promise<MetadataMediaDetail>;
  season?(
    externalId: string,
    seasonNumber: number
  ): Promise<MetadataEpisode[]>;
  imageUrl?(
    path: string | null,
    size?: MetadataImageSize
  ): string | null;
  healthCheck?(): Promise<void>;
}

export interface MetadataClient extends MetadataAdapter {
  resolveSubscription?(
    input: MetadataSubscriptionResolutionInput
  ): Promise<MetadataSubscriptionResolution>;
  resolveCanonical?(
    input: MetadataSubscriptionResolutionInput
  ): Promise<MetadataCanonicalResolution>;
}

export interface MetadataProviderManifest<TConfig = unknown> {
  id: string;
  name: string;
  description: string;
  version: string;
  contractVersion: number;
  required: boolean;
  canDisable: boolean;
  capabilities: MetadataProviderCapabilities;
  configFields: readonly MetadataConfigField[];
  configSchema: z.ZodType<TConfig>;
}

export interface MetadataProvider<TConfig = unknown> {
  manifest: MetadataProviderManifest<TConfig>;
  createClient(
    config: TConfig,
    context?: MetadataClientContext
  ): MetadataClient;
}

export type RegisteredMetadataProvider = MetadataProvider<unknown>;

export class MetadataProviderRegistry {
  private readonly providers = new Map<string, RegisteredMetadataProvider>();

  constructor(providers: readonly MetadataProvider<unknown>[] = []) {
    this.registerAll(providers);
  }

  register<TConfig>(provider: MetadataProvider<TConfig>): void {
    const manifest = provider.manifest;
    if (!METADATA_PROVIDER_ID_PATTERN.test(manifest.id)) {
      throw new Error(`Invalid metadata provider id: ${manifest.id}`);
    }
    if (manifest.contractVersion !== METADATA_PROVIDER_CONTRACT_VERSION) {
      throw new Error(
        `Metadata provider ${manifest.id} uses contract version ${manifest.contractVersion}, expected ${METADATA_PROVIDER_CONTRACT_VERSION}.`
      );
    }
    if (manifest.required && manifest.canDisable) {
      throw new Error(
        `Required metadata provider ${manifest.id} must set canDisable to false.`
      );
    }
    if (this.providers.has(manifest.id)) {
      throw new Error(`Metadata provider already registered: ${manifest.id}`);
    }
    this.providers.set(
      manifest.id,
      provider as unknown as RegisteredMetadataProvider
    );
  }

  registerAll(providers: readonly MetadataProvider<unknown>[]): void {
    for (const provider of providers) {
      this.register(provider);
    }
  }

  get(id: string): RegisteredMetadataProvider | null {
    return this.providers.get(id) ?? null;
  }

  require(id: string): RegisteredMetadataProvider {
    const provider = this.get(id);
    if (!provider) {
      throw new Error(`Unknown metadata provider: ${id}`);
    }
    return provider;
  }

  list(): readonly RegisteredMetadataProvider[] {
    return [...this.providers.values()];
  }

  assertCanDisable(id: string): RegisteredMetadataProvider {
    const provider = this.require(id);
    if (provider.manifest.required || !provider.manifest.canDisable) {
      throw new Error(
        `Metadata provider ${provider.manifest.id} is required and cannot be disabled or uninstalled.`
      );
    }
    return provider;
  }
}

export function createMetadataProviderRegistry(
  providers: readonly MetadataProvider<unknown>[] = []
): MetadataProviderRegistry {
  return new MetadataProviderRegistry(providers);
}
