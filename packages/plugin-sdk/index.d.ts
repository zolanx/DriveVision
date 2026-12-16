export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export type WorkerHandler = (
  params: unknown,
  request: JsonRpcRequest,
  context: WorkerContext
) => unknown | Promise<unknown>;

export interface WorkerHost {
  call<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number }
  ): Promise<T>;
}

export interface WorkerContext {
  host: WorkerHost;
}

export interface WorkerServerOptions {
  methods: Record<string, WorkerHandler>;
}

export interface WorkerServer {
  start(): void;
  register(method: string, handler: WorkerHandler): void;
  host: WorkerHost;
}

export type MetadataMediaType = "movie" | "tv";
export type MetadataCategoryKey = "movie" | "tv" | "anime";
export type MetadataImageSize = "small" | "medium" | "large" | "original";

export interface MetadataSourceRef {
  source: string;
  mediaType: MetadataMediaType;
  externalId: string;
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
  key: MetadataCategoryKey;
  title: string;
  items: MetadataMediaSummary[];
}

export interface MetadataProviderCapabilities {
  discover: boolean;
  discoverAll: boolean;
  search: boolean;
  detail: boolean;
  season: boolean;
  healthCheck: boolean;
}

export interface MetadataProviderCapability {
  id: string;
  type: "metadata-provider";
  label: string;
  description: string;
  capabilities: MetadataProviderCapabilities;
  imageUrlTemplate?: string;
  cacheTtlHours?: number;
}

export interface MetadataProviderMethodMap {
  "metadataProvider.discoverAll": {
    params: Record<string, never>;
    result: MetadataDiscoverGroup[];
  };
  "metadataProvider.discover": {
    params: {
      mediaType: MetadataMediaType;
      params?: Record<string, string>;
    };
    result: MetadataMediaSummary[];
  };
  "metadataProvider.search": {
    params: {
      query: string;
      page?: number;
    };
    result: MetadataMediaSummary[];
  };
  "metadataProvider.detail": {
    params: {
      mediaType: MetadataMediaType;
      externalId: string;
    };
    result: MetadataMediaDetail;
  };
  "metadataProvider.season": {
    params: {
      externalId: string;
      seasonNumber: number;
    };
    result: MetadataEpisode[];
  };
  "metadataProvider.healthCheck": {
    params: Record<string, never>;
    result: null;
  };
}

export type MetadataProviderMethodName = keyof MetadataProviderMethodMap;

export type MetadataProviderHandler<
  M extends MetadataProviderMethodName
> = (
  params: MetadataProviderMethodMap[M]["params"],
  request: JsonRpcRequest,
  context: WorkerContext
) =>
  | MetadataProviderMethodMap[M]["result"]
  | Promise<MetadataProviderMethodMap[M]["result"]>;

export type MetadataProviderHandlers = {
  [M in MetadataProviderMethodName]?: MetadataProviderHandler<M>;
};

export interface SubscriptionSubscriber {
  source: string;
  name: string | null;
}

export interface SubscriptionEnsureFromMetadataInput {
  metadataSource: string;
  externalId: string;
  mediaType: MetadataMediaType;
  seasonNumbers?: number[];
  subscriber: SubscriptionSubscriber;
  idempotencyKey: string;
}

export interface SubscriptionSeasonReference {
  seasonNumber: number;
  subscriptionId: number;
}

export interface SubscriptionEnsureFromMetadataResult {
  status: "subscribed" | "existing";
  canonical: {
    source: string;
    externalId: string;
    mediaType: MetadataMediaType;
  };
  subscriptions: SubscriptionSeasonReference[];
  title: string;
  year: number | null;
}

export interface SubscriptionMethodMap {
  "subscriptions.ensureFromMetadata": {
    params: SubscriptionEnsureFromMetadataInput;
    result: SubscriptionEnsureFromMetadataResult;
  };
}

export type SubscriptionMethodName = keyof SubscriptionMethodMap;

export type SubscriptionMethodHandler<M extends SubscriptionMethodName> = (
  params: SubscriptionMethodMap[M]["params"],
  request: JsonRpcRequest,
  context: WorkerContext
) =>
  | SubscriptionMethodMap[M]["result"]
  | Promise<SubscriptionMethodMap[M]["result"]>;

export class PluginSdkError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown);
}

export function createWorkerServer(options: WorkerServerOptions): WorkerServer;
