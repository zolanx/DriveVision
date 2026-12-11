import { PluginSdkError, createWorkerServer } from "@drivevision/plugin-sdk";

let runtimeConfig: Record<string, unknown> = {};

const CAPABILITY = {
  id: "wecom_robot",
  type: "notification-channel",
  label: "企业微信群机器人",
  description: "通过企业微信群机器人 Webhook 发送 Markdown 通知。",
  configFields: [
    {
      key: "webhookUrl",
      label: "Webhook 地址",
      type: "password",
      required: true,
      secret: true,
      placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
      help: "只允许企业微信官方机器人地址，Webhook 会加密保存且不会回传浏览器。"
    }
  ],
  defaultEvents: [
    "inspection.partial_failed",
    "inspection.failed",
    "account.auth_expired",
    "system.scheduler_failed"
  ],
  testable: true
};

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params, request, context) => {
      runtimeConfig = params?.config ?? {};
      await context.host.call("capabilities.replaceAll", {
        capabilities: [CAPABILITY]
      });
      return {
        pluginId: "wecom_robot",
        manifest: params?.manifest ?? null,
        config: params?.config ?? {}
      };
    },
    "notificationChannel.send": async (params, request, context) => {
      const config = readChannelConfig(params);
      const payload = recordValue(params?.payload);
      const message = buildWeComMarkdown(
        {
          title: String(payload.title ?? ""),
          body: String(payload.body ?? ""),
          severity: String(payload.severity ?? "info"),
          occurredAt: String(payload.occurredAt ?? new Date().toISOString()),
          linkPath:
            typeof payload.linkPath === "string" ? payload.linkPath : null
        },
        readBaseUrl(params)
      );
      await postWeComMarkdown(context, config.webhookUrl, message);
      return { sent: true };
    },
    "notificationChannel.test": async (params, request, context) => {
      const config = readChannelConfig(params);
      const message = buildWeComMarkdown(
        {
          title: "通知测试",
          body: "企业微信通知渠道配置成功，后续通知会发送到这里。",
          severity: "info",
          occurredAt: new Date().toISOString(),
          linkPath: null
        },
        readBaseUrl(params)
      );
      await postWeComMarkdown(context, config.webhookUrl, message);
      return { tested: true };
    },
    "plugin.dataView": async (params, request, context) => {
      const [channelResult, deliveryResult] = await Promise.all([
        context.host.call("notificationChannels.list", {}),
        context.host.call("notificationDeliveries.list", { limit: 50 })
      ]);
      const channels = Array.isArray(channelResult?.channels)
        ? channelResult.channels
        : [];
      const deliveries = Array.isArray(deliveryResult?.deliveries)
        ? deliveryResult.deliveries
        : [];
      return {
        data: {
          title: "企业微信通知",
          generatedAt: new Date().toISOString(),
          summary: [
            { label: "关联实例", value: channels.length },
            { label: "最近投递", value: deliveries.length }
          ],
          sections: [
            {
              title: "关联实例",
              description: "通知实例在系统设置「通知」中添加和编辑。",
              columns: [
                { key: "name", label: "实例" },
                { key: "status", label: "状态" },
                { key: "events", label: "订阅事件" },
                { key: "updatedAt", label: "更新时间" }
              ],
              rows: channels.map((channel) => ({
                name: channel.name,
                status: channel.enabled ? "已启用" : "已禁用",
                events: Array.isArray(channel.eventCodes)
                  ? channel.eventCodes.join("、")
                  : "—",
                updatedAt: channel.updatedAt
                  ? new Date(channel.updatedAt).toLocaleString("zh-CN")
                  : "—"
              })),
              emptyText: "还没有关联的企业微信通知实例。"
            },
            {
              title: "最近投递",
              description: "最近 50 条企业微信通知发送记录。",
              columns: [
                { key: "title", label: "通知" },
                { key: "channel", label: "实例" },
                { key: "status", label: "状态" },
                { key: "attempts", label: "尝试" },
                { key: "time", label: "时间" },
                { key: "error", label: "错误" }
              ],
              rows: deliveries.map((delivery) => ({
                title: delivery.notificationTitle,
                channel: delivery.channelName,
                status: deliveryStatusLabel(delivery.status),
                attempts: delivery.attempts,
                time: new Date(
                  delivery.sentAt ?? delivery.createdAt
                ).toLocaleString("zh-CN"),
                error: delivery.errorMessage ?? "—"
              })),
              emptyText: "还没有企业微信通知投递记录。"
            }
          ]
        },
        actions: [
          {
            id: "clear-old-deliveries",
            label: "清理旧投递",
            description: "只清理超过保留天数的企业微信投递记录。",
            danger: true,
            confirmText: "确认清理旧的企业微信投递记录？"
          }
        ]
      };
    },
    "plugin.dataAction": async (params, request, context) => {
      if (params?.actionId !== "clear-old-deliveries") {
        throw new Error("不支持的数据动作。");
      }
      const configured =
        typeof runtimeConfig?.notificationRetentionDays === "number" &&
        Number.isFinite(runtimeConfig.notificationRetentionDays)
          ? Math.trunc(runtimeConfig.notificationRetentionDays)
          : 30;
      const days = Math.max(1, Math.min(365, configured));
      const before = new Date(Date.now() - days * 86_400_000).toISOString();
      return context.host.call("notificationDeliveries.deleteBefore", {
        capabilityId: "wecom_robot",
        before
      });
    }
  }
});

function deliveryStatusLabel(value: string) {
  switch (value) {
    case "pending":
      return "等待发送";
    case "sending":
      return "发送中";
    case "sent":
      return "已发送";
    case "failed":
      return "失败";
    default:
      return value || "—";
  }
}

function readChannelConfig(params: unknown): { webhookUrl: string } {
  const config = recordValue(recordValue(params).config);
  const webhookUrl =
    typeof config.webhookUrl === "string" ? config.webhookUrl.trim() : "";
  let url: URL;
  try {
    url = new URL(webhookUrl);
  } catch {
    throw new PluginSdkError(-32000, "请填写有效的企业微信机器人 Webhook。");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "qyapi.weixin.qq.com" ||
    url.pathname !== "/cgi-bin/webhook/send" ||
    !url.searchParams.get("key")?.trim()
  ) {
    throw new PluginSdkError(-32000, "请填写有效的企业微信机器人 Webhook。");
  }
  return { webhookUrl };
}

function readBaseUrl(params: unknown): string | undefined {
  const context = recordValue(recordValue(params).context);
  return typeof context.baseUrl === "string" ? context.baseUrl : undefined;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function buildWeComMarkdown(
  payload: {
    title: string;
    body: string;
    severity: string;
    occurredAt: string;
    linkPath: string | null;
  },
  baseUrl?: string
): string {
  const severity =
    payload.severity === "error"
      ? "错误"
      : payload.severity === "warning"
        ? "警告"
        : "信息";
  const occurredAt = Number.isFinite(Date.parse(payload.occurredAt))
    ? new Date(payload.occurredAt).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false
      })
    : payload.occurredAt;
  const lines = [
    `### 盘影 · ${escapeWeComMarkdown(payload.title)}`,
    "",
    `> 级别：${severity}`,
    `> 时间：${occurredAt}`,
    "",
    escapeWeComMarkdown(payload.body).replace(/\n{3,}/g, "\n\n")
  ];
  const link = absoluteNotificationLink(baseUrl, payload.linkPath);
  if (link) {
    lines.push("", `[查看详情](${link})`);
  }
  return lines.join("\n").slice(0, 3_800);
}

function escapeWeComMarkdown(value: string): string {
  return value.replace(/[<>]/g, (character) =>
    character === "<" ? "&lt;" : "&gt;"
  );
}

function absoluteNotificationLink(
  baseUrl: string | undefined,
  linkPath: string | null
): string | null {
  if (!baseUrl || !linkPath || !linkPath.startsWith("/")) {
    return null;
  }
  try {
    const url = new URL(linkPath, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

async function postWeComMarkdown(
  context: { host: { call<T = unknown>(method: string, params?: unknown): Promise<T> } },
  webhookUrl: string,
  markdown: string
): Promise<void> {
  const response = await context.host.call<{
    status: number;
    body: string;
  }>("http.request", {
    url: webhookUrl,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      msgtype: "markdown",
      markdown: { content: markdown }
    }),
    timeoutMs: 15_000
  });
  if (response.status < 200 || response.status >= 300) {
    throw new PluginSdkError(
      -32000,
      `企业微信通知发送失败：HTTP ${response.status}。`
    );
  }
  let result: Record<string, unknown> = {};
  try {
    result = recordValue(JSON.parse(response.body));
  } catch {
    throw new PluginSdkError(-32000, "企业微信通知响应无法解析。");
  }
  if (result.errcode !== 0) {
    throw new PluginSdkError(
      -32000,
      `企业微信通知发送失败：${String(result.errmsg ?? `errcode ${result.errcode}`)}`
    );
  }
}

server.start();
