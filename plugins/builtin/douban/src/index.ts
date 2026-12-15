import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "douban",
  type: "metadata-provider",
  label: "豆瓣",
  description: "豆瓣电影与剧集元数据源，支持豆瓣身份订阅解析。",
  capabilities: {
    discover: true,
    discoverAll: false,
    search: true,
    detail: true,
    season: true,
    healthCheck: false
  }
};

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params, request, context) => {
      await context.host.call("capabilities.replaceAll", {
        capabilities: [CAPABILITY]
      });
      return {
        pluginId: "douban",
        manifest: params?.manifest ?? null,
        config: params?.config ?? {}
      };
    },
    "metadataProvider.search": async () => {
      throw new PluginSdkError(-32000, "豆瓣 worker 尚未接入元数据协议。");
    },
    "metadataProvider.detail": async () => {
      throw new PluginSdkError(-32000, "豆瓣 worker 尚未接入元数据协议。");
    },
    "metadataProvider.discover": async () => {
      throw new PluginSdkError(-32000, "豆瓣 worker 尚未接入元数据协议。");
    }
  }
});

server.start();
