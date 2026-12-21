import type { NotificationSeverity } from "@/api";

export const notificationSeverityLabels: Record<NotificationSeverity, string> = {
  info: "信息",
  warning: "警告",
  error: "错误"
};

export const notificationSeverityBadgeVariant = {
  info: "info",
  warning: "warning",
  error: "danger"
} as const;

export function notificationSeverityDotClass(severity: NotificationSeverity) {
  if (severity === "error") return "bg-danger";
  if (severity === "warning") return "bg-warning";
  return "bg-info";
}
