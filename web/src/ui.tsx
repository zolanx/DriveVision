export { ErrorBox, Empty, Loading, Progress, MediaCard, formatBytes, formatDate, statusLabel } from "./components";
export { imageUrl } from "./api";

export function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "succeeded" || status === "completed" || status === "active" || status === "generated"
      ? "ok"
      : status === "failed" || status === "error"
        ? "danger"
        : status === "running"
          ? "running"
          : "";
  return <span className={`badge ${tone}`}>{label(status)}</span>;
}

function label(status: string) {
  const labels: Record<string, string> = {
    running: "运行中",
    queued: "排队中",
    succeeded: "已完成",
    partial: "部分完成",
    failed: "失败",
    retry_wait: "等待重试",
    cancelled: "已取消",
    completed: "已完成",
    active: "生效中",
    ignored: "已忽略",
    pending: "等待中",
    generated: "已生成",
    present: "可用",
    missing: "缺失"
  };
  return labels[status] ?? status;
}
