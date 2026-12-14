"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Square } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import type { TaskKind } from "@/lib/task-format";

export function TaskStopButton({ kind, id }: { kind: TaskKind; id: number }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [stopError, setStopError] = useState("");

  async function stopTask() {
    setPending(true);
    setStopError("");
    try {
      const response = await fetch(`/api/tasks/${kind}/${id}/stop`, {
        method: "POST"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setStopError(payload.error?.message ?? "停止任务失败。");
        return;
      }
      setOpen(false);
      toast.success("任务已停止。正在执行的网盘操作会结束后退出。");
      router.refresh();
    } catch {
      setStopError("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="task-stop">
      <button
        className="button-danger"
        type="button"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        {pending ? <LoaderCircle className="spinner" size={15} /> : <Square size={15} />}
        {pending ? "停止中" : "停止任务"}
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="停止任务？"
        description={stopDescription(kind)}
        confirmLabel="停止任务"
        destructive
        closeOnConfirm={false}
        confirmDisabled={pending}
        error={stopError}
        onConfirm={() => void stopTask()}
      />
    </div>
  );
}

function stopDescription(kind: TaskKind): string {
  if (kind === "reconcile") {
    return "状态会立即标记为已停止，不会回滚已完成的核对结果。正在进行的网盘操作会先结束，随后退出。";
  }
  if (kind === "dedupe") {
    return "文件去重会直接删除网盘文件。停止后已经删除的文件无法恢复，未开始的删除会取消。";
  }
  if (kind === "work") {
    return "当前步骤会被停止，剩余步骤取消；已完成步骤的结果保留。正在进行的网盘操作会先结束。";
  }
  if (kind === "scan" || kind === "cleanup" || kind === "rename") {
    return "状态会立即标记为已停止。已完成的扫描、清理或改名结果会保留，正在进行的网盘操作会先结束。";
  }
  return "状态会立即标记为已停止，不会回滚已经完成的文件。正在进行的网盘操作会先结束，随后退出并清理临时目录。";
}
