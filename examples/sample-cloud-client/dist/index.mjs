import { readFile } from "node:fs/promises";
import { createWorkerServer, PluginSdkError } from "@drivevision/plugin-sdk";

export const manifest = {
  id: "sample-cloud-client",
  name: "示例网盘"
};

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params) => ({
      pluginId: manifest.id,
      manifest: params?.manifest ?? null
    }),
    "cloudClient.describe": async () => ({
      id: manifest.id,
      name: manifest.name,
      capabilities: {
        listFiles: true,
        getQuota: true,
        getShareInfo: true,
        saveShare: true
      }
    }),
    "cloudClient.accounts": async (params, request, context) =>
      context.host.call("cloudAccounts.list", params ?? {}),
    "cloudClient.login.start": async (params, request, context) =>
      context.host.call("cloudAccounts.login.start", params ?? {}),
    "cloudClient.login.request": async (params, request, context) =>
      context.host.call("cloudAccounts.login.request", params ?? {}),
    "cloudClient.login.complete": async (params, request, context) =>
      context.host.call("cloudAccounts.login.complete", params ?? {}),
    "cloudClient.listFiles": async (params, request, context) => {
      if (!params?.accountId) {
        return { files: [] };
      }
      return cloudRequest(context, params, "/api/files", {
        parentId: params?.parentId ?? "0"
      });
    },
    "cloudClient.getShareInfo": async (params, request, context) =>
      cloudRequest(context, params, "/api/share", {
        shareUrl: params?.shareUrl ?? null,
        password: params?.password ?? null
      }),
    "cloudClient.saveShare": async (params, request, context) =>
      cloudRequest(context, params, "/api/share/save", {
        shareUrl: params?.shareUrl ?? null,
        password: params?.password ?? null,
        targetId: params?.targetId ?? "0"
      }),
    "cloudClient.getQuota": async () => ({
      total: null,
      used: null
    }),
    "demo.hostCall": async (params, request, context) =>
      context.host.call(String(params?.method ?? ""), params?.params ?? {}),
    "demo.echo": async (params) => ({
      value: params?.value ?? null
    }),
    "demo.sleep": async (params) => {
      const ms = Number(params?.ms ?? 0);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { slept: ms };
    },
    "demo.crash": async () => {
      process.exit(23);
    },
    "demo.readFile": async (params) => {
      try {
        const content = await readFile(String(params?.path ?? ""), "utf8");
        return { content };
      } catch (error) {
        throw new PluginSdkError(
          -32010,
          "插件读取文件失败。",
          { code: error?.code ?? null }
        );
      }
    }
  }
});

function cloudRequest(context, params, path, body) {
  const accountId = Number(params?.accountId);
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new PluginSdkError(-32602, "缺少有效的 accountId。");
  }
  return context.host.call("cloudAccounts.request", {
    accountId,
    url: `https://api.example.com${path}`,
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json"
    },
    body: JSON.stringify(body),
    auth: { mode: "cookie" }
  });
}

server.start();
