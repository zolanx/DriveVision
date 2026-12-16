import { z } from "zod";
import { AppError } from "./errors";
import {
  DEFAULT_TMDB_API_SERVER,
  DEFAULT_TMDB_IMAGE_BASE_URL,
  TMDB_NOT_CONFIGURED,
  TMDB_API_SERVERS,
  TmdbClient,
  tmdbImageUrl,
  type TmdbApiServer
} from "./tmdb";
import type { MediaType } from "./types";
import {
  METADATA_PROVIDER_CONTRACT_VERSION,
  type MetadataClient,
  type MetadataClientContext,
  type MetadataImageSize,
  type MetadataProvider,
  type MetadataProviderManifest
} from "./metadata";

export const TMDB_METADATA_SOURCE = "tmdb";
export { TMDB_NOT_CONFIGURED };
export { tmdbImageUrl };

export interface TmdbMetadataConfig {
  apiKey: string;
  apiServer: TmdbApiServer;
  imageBaseUrl: string;
  language: string;
  cacheTtlHours: number;
}

export const tmdbMetadataConfigSchema = z.object({
  apiKey: z.string().trim().max(2_000).default(""),
  apiServer: z.enum(TMDB_API_SERVERS).default(DEFAULT_TMDB_API_SERVER),
  imageBaseUrl: z
    .string()
    .trim()
    .url("请填写有效的 TMDB 图片服务地址。")
    .default(DEFAULT_TMDB_IMAGE_BASE_URL),
  language: z.string().trim().min(2).max(16).default("zh-CN"),
  cacheTtlHours: z.number().int().min(0).max(168).default(24)
});

export const tmdbMetadataManifest = {
  id: TMDB_METADATA_SOURCE,
  name: "TMDB",
  description: "The Movie Database，内置的必需元数据源。",
  version: "1.1.1",
  contractVersion: METADATA_PROVIDER_CONTRACT_VERSION,
  required: true,
  canDisable: false,
  capabilities: {
    discover: true,
    discoverAll: true,
    search: true,
    detail: true,
    season: true,
    imageUrl: true,
    healthCheck: true
  },
  configFields: [
    {
      key: "apiKey",
      label: "TMDB API Key",
      type: "password",
      required: false,
      secret: true,
      placeholder: "填写 TMDB API Key",
      help: "未配置时不影响应用启动，但发现、搜索和详情请求不可用。"
    },
    {
      key: "apiServer",
      label: "API 服务器地址",
      type: "select",
      required: true,
      options: TMDB_API_SERVERS.map((value) => ({ value, label: value }))
    },
    {
      key: "imageBaseUrl",
      label: "图片服务地址",
      type: "url",
      required: true,
      placeholder: DEFAULT_TMDB_IMAGE_BASE_URL
    },
    {
      key: "language",
      label: "元数据语言",
      type: "select",
      required: true,
      options: [
        { value: "zh-CN", label: "简体中文" },
        { value: "zh-TW", label: "繁体中文" },
        { value: "en-US", label: "英文" }
      ],
      help: "保存后新请求生效。"
    },
    {
      key: "cacheTtlHours",
      label: "缓存时长（小时）",
      type: "number",
      required: true,
      min: 0,
      max: 168
    }
  ],
  configSchema: tmdbMetadataConfigSchema
} satisfies MetadataProviderManifest<TmdbMetadataConfig>;

const TMDB_IMAGE_SIZE_MAP: Record<MetadataImageSize, "w342" | "w500" | "w780" | "original"> = {
  small: "w342",
  medium: "w500",
  large: "w780",
  original: "original"
};

class TmdbMetadataClient implements MetadataClient {
  readonly source = TMDB_METADATA_SOURCE;
  private readonly config: TmdbMetadataConfig;
  private client: TmdbClient | null = null;
  private readonly imageBaseUrl: string;

  constructor(config: TmdbMetadataConfig, fetchImpl?: typeof fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.imageBaseUrl = config.imageBaseUrl;
  }

  private readonly fetchImpl?: typeof fetch;

  private getClient(): TmdbClient {
    if (this.client) {
      return this.client;
    }
    const apiKey = this.config.apiKey.trim();
    if (!apiKey) {
      throw new AppError(
        TMDB_NOT_CONFIGURED,
        "尚未配置 TMDB API Key，请在插件设置中填写。"
      );
    }
    this.client = new TmdbClient({
      apiKey,
      language: this.config.language,
      baseUrl: `${this.config.apiServer.replace(/\/+$/, "")}/3`,
      fetchImpl: this.fetchImpl
    });
    return this.client;
  }

  async discoverAll() {
    return this.getClient().discoverAll();
  }

  async discover(
    mediaType: MediaType,
    params: Record<string, string> = {}
  ) {
    return this.getClient().discover(mediaType, params);
  }

  async search(query: string, page = 1) {
    return this.getClient().search(query, page);
  }

  async detail(mediaType: MediaType, externalId: string) {
    return this.getClient().detail(
      mediaType,
      parseTmdbExternalId(externalId)
    );
  }

  async season(externalId: string, seasonNumber: number) {
    return this.getClient().season(
      parseTmdbExternalId(externalId),
      seasonNumber
    );
  }

  imageUrl(
    path: string | null,
    size: MetadataImageSize = "medium"
  ): string | null {
    return tmdbImageUrl(path, TMDB_IMAGE_SIZE_MAP[size], this.imageBaseUrl);
  }
}

export const tmdbMetadataProvider = {
  manifest: tmdbMetadataManifest,
  createClient(
    config: TmdbMetadataConfig,
    context?: MetadataClientContext
  ): MetadataClient {
    return new TmdbMetadataClient(config, context?.fetchImpl);
  }
} satisfies MetadataProvider<TmdbMetadataConfig>;

function parseTmdbExternalId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError("TMDB_UPSTREAM_ERROR", "TMDB ID 无效。");
  }
  return id;
}

