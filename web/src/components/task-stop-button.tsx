import { useState } from "react";
import { LoaderCircle, Square } from "lucide-react";
import { stopTask } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/toast";

export function TaskStopButton({
  kind,
  id,
  onStopped
}: {
  kind: string;
  id: number;
  onStopped?: () => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [cancelOffline, setCancelOffline] = useState(false);

  const stop = async () => {
    setPending(true);
    setError("");
    try {
      await stopTask(kind, id, kind === "inspection" && cancelOffline);
      setOpen(false);
      toast.success(
        kind === "inspection" && cancelOffline
          ? "巡检已停止，关联的离线下载已请求取消。"
          : "任务已停止。正在执行的网盘操作会结束后退出。"
      );
      onStopped?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "停止任务失败。");
    } finally {
      setPending(false);
    }
  };

  return (
    <div>
      <Button
        type="button"
        variant="danger"
        size="sm"
        disabled={pending}
        onClick={() => {
          setCancelOffline(false);
          setOpen(true);
        }}
      >
        {pending ? <LoaderCircle className="size-4 animate-spin" /> : <Square className="size-4" />}
        {pending ? "停止中" : "停止任务"}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) {
            setOpen(next);
            if (!next) setError("");
          }
        }}
        title="停止任务？"
        description={stopDescription(kind)}
        confirmLabel="停止任务"
        destructive
        pending={pending}
        error={error}
        onConfirm={() => void stop()}
      >
        {kind === "inspection" ? (
          <label className="flex cursor-pointer items-start gap-2 rounded-control border border-line bg-surface-inset p-3 text-[13px]">
            <Checkbox
              checked={cancelOffline}
              onCheckedChange={(checked) => setCancelOffline(checked === true)}
            />
            <span>
              <span className="block font-medium">同时取消关联的离线下载</span>
              <span className="mt-0.5 block text-xs text-ink-muted">
                不勾选时，已提交的离线下载会继续执行。
              </span>
            </span>
          </label>
        ) : undefined}
      </ConfirmDialog>
    </div>
  );
}

function stopDescription(kind: string): string {
  if (kind === "reconcile") {
    return "状态会立即标记为已停止，不会回滚已完成的核对结果。正在进行的网盘操作会先结束，随后退出。";
  }
  if (kind === "dedupe") {
    return "文件去重会直接删除网盘文件。停止后已经删除的文件无法恢复，未开始的删除会取消。";
  }
  if (kind === "work") {
    return "当前步骤会被停止，剩余步骤取消；已完成步骤的结果保留。正在进行的网盘操作会先结束。";
  }
  if (kind === "import") {
    return "停止后等待当前网盘操作结束再退出；已完成的迁移、重命名和入库结果会保留，可稍后重试。";
  }
  if (kind === "scan" || kind === "cleanup" || kind === "rename") {
    return "状态会立即标记为已停止。已完成的扫描、清理或改名结果会保留，正在进行的网盘操作会先结束。";
  }
  return "状态会立即标记为已停止，不会回滚已经完成的文件。正在进行的网盘操作会先结束，随后退出并清理临时目录。";
}
