import {
  MetadataProviderRegistry,
  createMetadataProviderRegistry
} from "./metadata";
import { doubanMetadataProvider } from "./metadata-douban";
import { tmdbMetadataProvider } from "./metadata-tmdb";

export const BUILT_IN_METADATA_PROVIDERS = [
  tmdbMetadataProvider,
  doubanMetadataProvider
] as const;

export function createBuiltInMetadataProviderRegistry(): MetadataProviderRegistry {
  return createMetadataProviderRegistry(BUILT_IN_METADATA_PROVIDERS);
}

export const metadataProviderRegistry =
  createBuiltInMetadataProviderRegistry();
