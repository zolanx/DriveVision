import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

const CAPABILITY = {
  id: "pan115",
  type: "cloud-client",
  label: "115",
  description: "115 网盘客户端。",
  loginMethods: ["qr"],
  credentialTypes: ["cookie"],
  shareHosts: ["115.com", "115cdn.com", "anxia.com"],
  capabilities: {
    shareLink: true,
    magnet: true,
    ed2k: false,
    subtitleOffline: true,
    strm: false
  },
  mark: "115",
  accent: "#2f9cf4"
};

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params, request, context) => {
      await context.host.call("capabilities.replaceAll", {
        capabilities: [CAPABILITY]
      });
      return {
        pluginId: "pan115",
        manifest: params?.manifest ?? null
      };
    },
    "plugin.dataView": async (params, request, context) => {
      const [accountResult, fileResult] = await Promise.all([
        context.host.call("cloudAccounts.list", {}),
        context.host.call("cloudFiles.list", { limit: 50 })
      ]);
      const accounts = Array.isArray(accountResult?.accounts)
        ? accountResult.accounts
        : [];
      const files = Array.isArray(fileResult?.files) ? fileResult.files : [];
      return {
        data: {
          title: "115 网盘",
          generatedAt: new Date().toISOString(),
          summary: [
            { label: "账号", value: accounts.length },
            { label: "关联文件", value: files.length }
          ],
          sections: [
            {
              title: "网盘账号",
              description: "账号管理请在网盘菜单中进行。",
              columns: [
                { key: "name", label: "账号" },
                { key: "status", label: "状态" },
                { key: "quota", label: "容量" },
                { key: "checked", label: "最近检查" }
              ],
              rows: accounts.map((account) => ({
                name: account.displayName,
                status: account.status === "connected" ? "可用" : "不可用",
                quota:
                  formatBytes(account.quotaUsed) +
                  " / " +
                  formatBytes(account.quotaTotal),
                checked: account.lastCheckedAt
                  ? new Date(account.lastCheckedAt).toLocaleString("zh-CN")
                  : "—"
              })),
              emptyText: "还没有 115 网盘账号。"
            },
            {
              title: "关联媒体文件",
              description: "最近更新的 50 条文件。",
              columns: [
                { key: "title", label: "媒体" },
                { key: "path", label: "文件" },
                { key: "episode", label: "季 / 集" },
                { key: "size", label: "大小" },
                { key: "state", label: "状态" }
              ],
              rows: files.map((file) => ({
                title: file.mediaTitle,
                path: file.remotePath,
                episode:
                  file.seasonNumber > 0 || file.episodeNumber > 0
                    ? `S${file.seasonNumber} E${file.episodeNumber}`
                    : "电影",
                size: formatBytes(file.size),
                state: file.state === "present" ? "存在" : "缺失"
              })),
              emptyText: "还没有关联的媒体库文件。"
            }
          ]
        },
        actions: []
      };
    },
    "cloudClient.request": async () => {
      throw new PluginSdkError(-32000, "115 worker 尚未接入网盘协议。");
    }
  }
});

server.start();

function formatBytes(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    return "—";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = number;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
