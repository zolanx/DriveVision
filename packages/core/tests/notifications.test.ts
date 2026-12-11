import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_EVENT_CODES,
  NotificationChannelRegistry,
  buildWeComRobotMarkdown,
  getNotificationChannelAdapter,
  isNotificationEventCode,
  isValidWeComRobotWebhook,
  wecomRobotAdapter,
  wecomRobotConfigSchema
} from "../src/notifications";

describe("notification event catalog", () => {
  it("contains the implemented business events without delivery-failure events", () => {
    expect(NOTIFICATION_EVENT_CODES).toContain("inspection.partial_failed");
    expect(NOTIFICATION_EVENT_CODES).toContain("account.auth_expired");
    expect(NOTIFICATION_EVENT_CODES).toContain("organize.finished");
    expect(NOTIFICATION_EVENT_CODES).toContain("reconcile.finished");
    expect(NOTIFICATION_EVENT_CODES).not.toContain(
      "system.notification_delivery_failed"
    );
    expect(isNotificationEventCode("inspection.failed")).toBe(true);
    expect(isNotificationEventCode("unknown.event")).toBe(false);
  });

  it("defaults enterprise WeChat to failure and account events", () => {
    expect(wecomRobotAdapter.defaultEventCodes).toContain(
      "inspection.partial_failed"
    );
    expect(wecomRobotAdapter.defaultEventCodes).toContain(
      "inspection.failed"
    );
    expect(wecomRobotAdapter.defaultEventCodes).toContain(
      "account.auth_expired"
    );
    expect(wecomRobotAdapter.defaultEventCodes).not.toContain(
      "inspection.succeeded"
    );
  });
});

describe("notification channel registry", () => {
  it("registers the built-in WeCom adapter and rejects duplicates", () => {
    expect(getNotificationChannelAdapter("wecom_robot")).toBe(
      wecomRobotAdapter
    );

    const registry = new NotificationChannelRegistry([wecomRobotAdapter]);
    expect(() => registry.register(wecomRobotAdapter)).toThrow(
      "already registered: wecom_robot"
    );
    expect(registry.list().map((adapter) => adapter.kind)).toEqual([
      "wecom_robot"
    ]);
  });
});

describe("WeCom robot adapter", () => {
  const webhookUrl =
    "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key";

  it("accepts only official enterprise WeChat robot webhooks", () => {
    expect(isValidWeComRobotWebhook(webhookUrl)).toBe(true);
    expect(
      isValidWeComRobotWebhook(
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key="
      )
    ).toBe(false);
    expect(
      isValidWeComRobotWebhook(
        "https://example.com/cgi-bin/webhook/send?key=test-key"
      )
    ).toBe(false);
    expect(
      wecomRobotConfigSchema.safeParse({ webhookUrl }).success
    ).toBe(true);
  });

  it("builds markdown with a task link and escapes user text", () => {
    const markdown = buildWeComRobotMarkdown(
      {
        code: "inspection.failed",
        severity: "error",
        title: "巡检失败 #12",
        body: "《测试 [作品]》失败。",
        linkPath: "/tasks/inspection/12",
        occurredAt: "2026-12-03T07:30:00.000Z"
      },
      "http://localhost:3000/"
    );
    expect(markdown).toContain("盘影 · 巡检失败 \\#12");
    expect(markdown).toContain("\\[作品\\]");
    expect(markdown).toContain(
      "[查看详情](http://localhost:3000/tasks/inspection/12)"
    );
  });
});
