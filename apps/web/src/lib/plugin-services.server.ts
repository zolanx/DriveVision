import "server-only";
import {
  AppError,
  type PluginMetadataService,
  type PluginSubscriptionIdentity,
  type PluginSubscriptionFromMetadataInput,
  type PluginSubscriptionResult,
  type PluginSubscriptionService,
  type PluginSubscriptionFromMetadataResult
} from "@drivevision/core";
import {
  getCachedMetadataDetail,
  getCachedMetadataSeason
} from "./metadata-cache.server";
import { createMetadataRuntime, resolveMetadataIdentity } from "./metadata.server";
import { getSettings, type AppSettings } from "./settings.server";
import {
  ensureSubscriptionFromMetadata,
  findPluginSubscription
} from "./subscription-write.server";

export function createPluginMetadataService(
  settings: AppSettings
): PluginMetadataService {
  return {
    async search(source, query, page = 1) {
      const runtime = createMetadataRuntime(settings, source);
      if (!runtime.client.search) {
        throw new AppError(
          "PROVIDER_NOT_SUPPORTED",
          `${runtime.manifest.name}暂不支持搜索。`
        );
      }
      return runtime.client.search(query, page);
    },
    async detail(source, mediaType, externalId) {
      return (
        await getCachedMetadataDetail(settings, mediaType, externalId, {
          source
        })
      ).data;
    },
    async season(source, externalId, seasonNumber) {
      return (
        await getCachedMetadataSeason(settings, externalId, seasonNumber, {
          source
        })
      ).data;
    }
  };
}

export function createPluginSubscriptionService(): PluginSubscriptionService {
  return {
    find: findExistingSubscription,
    async ensureMovie(input) {
      const result = await ensureFromMetadata({
        metadataSource: input.metadataSource,
        externalId: input.externalId,
        mediaType: "movie",
        subscriber: input.subscriber
      });
      return toPluginSubscriptionResult(result);
    },
    async ensureTv(input) {
      const result = await ensureFromMetadata({
        metadataSource: input.metadataSource,
        externalId: input.externalId,
        mediaType: "tv",
        subscriber: input.subscriber,
        seasonNumbers: [input.seasonNumber]
      });
      return toPluginSubscriptionResult(result);
    },
    async ensureFromMetadata(input) {
      return ensureFromMetadata(input);
    }
  };
}

async function findExistingSubscription(
  input: PluginSubscriptionIdentity
): Promise<number | null> {
  const settings = await getSettings();
  const identity = resolvePluginIdentity(settings, input);
  return findPluginSubscription({
    settings,
    identity: {
      metadataSource: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType
    },
    seasonNumber: input.seasonNumber
  });
}

async function ensureFromMetadata(
  input: PluginSubscriptionFromMetadataInput & {
    seasonNumbers?: readonly number[];
  }
): Promise<PluginSubscriptionFromMetadataResult> {
  const settings = await getSettings();
  const identity = resolvePluginIdentity(settings, input);
  return ensureSubscriptionFromMetadata({
    settings,
    identity: {
      source: identity.source,
      externalId: identity.externalId,
      mediaType: input.mediaType
    },
    subscriberSource: input.subscriber.source,
    subscriberName: input.subscriber.name,
    seasonNumbers: input.seasonNumbers
  });
}

function resolvePluginIdentity(
  settings: AppSettings,
  input: Pick<
    PluginSubscriptionIdentity,
    "metadataSource" | "externalId" | "mediaType"
  >
) {
  return resolveMetadataIdentity(settings, {
    mediaType: input.mediaType,
    metadataSource: input.metadataSource,
    externalId: input.externalId
  });
}

function toPluginSubscriptionResult(
  result: PluginSubscriptionFromMetadataResult
): PluginSubscriptionResult {
  return {
    status: result.status,
    subscriptionId: result.subscriptionId
  };
}
