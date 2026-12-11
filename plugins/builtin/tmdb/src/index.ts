import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "tmdb",
  type: "metadata-provider",
  label: "TMDB",
  description: "The Movie Database 元数据源。",
  capabilities: {
    discover: true,
    discoverAll: false,
    search: true,
    detail: true,
    season: true,
    healthCheck: false
  },
  imageUrlTemplate: "https://image.tmdb.org/t/p/{size}{path}",
  cacheTtlHours: 24
};

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params, request, context) => {
      await context.host.call("capabilities.replaceAll", {
        capabilities: [CAPABILITY]
      });
      return {
        pluginId: "tmdb",
        manifest: params?.manifest ?? null,
        config: params?.config ?? {}
      };
    },
    "metadataProvider.search": async () => {
      throw new PluginSdkError(-32000, "TMDB worker 尚未接入元数据协议。");
    },
    "metadataProvider.detail": async () => {
      throw new PluginSdkError(-32000, "TMDB worker 尚未接入元数据协议。");
    },
    "metadataProvider.season": async () => {
      throw new PluginSdkError(-32000, "TMDB worker 尚未接入元数据协议。");
    },
    "metadataProvider.discover": async () => {
      throw new PluginSdkError(-32000, "TMDB worker 尚未接入元数据协议。");
    }
  }
});

server.start();
