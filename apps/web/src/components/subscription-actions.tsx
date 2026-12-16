"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  CheckCircle2,
  LoaderCircle,
  RotateCcw,
  Trash2
} from "lucide-react";
import type { MediaType } from "@drivevision/core";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";

type PendingAction = "ignore" | "restore" | "cancel" | null;

export function SubscriptionActions({
  metadataSource,
  externalId,
  mediaType,
  title,
  hasSubscriptions,
  hasActive,
  hasIgnored
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  hasSubscriptions: boolean;
  hasActive: boolean;
  hasIgnored: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<PendingAction>(null);
  const [ignoreConfirmOpen, setIgnoreConfirmOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);

  async function post(path: string, failureMessage: string) {
    setPending(path.includes("restore") ? "restore" : path.includes("cancel") ? "cancel" : "ignore");
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? failureMessage);
        return false;
      }
      router.refresh();
      return true;
    } catch {
      toast.error("网络请求失败，请稍后重试。");
      return false;
    } finally {
      setPending(null);
    }
  }

  async function ignoreRemaining() {
    if (await post("/api/subscriptions/ignore-remaining", "忽略剩余失败。")) {
      setIgnoreConfirmOpen(false);
      toast.success("已忽略剩余未入库的集，订阅已完成。");
    }
  }

  async function restoreIgnored() {
    if (await post("/api/subscriptions/restore-ignored", "撤回忽略失败。")) {
      toast.success("已撤回忽略，订阅恢复为订阅中。");
    }
  }

  async function cancelSubscriptions() {
    if (await post("/api/subscriptions/cancel", "取消订阅失败。")) {
      setCancelConfirmOpen(false);
      toast.success("订阅已取消，已入库文件与覆盖记录已保留。");
    }
  }

  if (!hasSubscriptions) {
    return null;
  }

  return (
    <>
      <div className="row wrap detail-actions">
        {hasActive ? (
          <button
            className="button-secondary"
            type="button"
            disabled={pending !== null}
            onClick={() => setIgnoreConfirmOpen(true)}
          >
            {pending === "ignore" ? (
              <LoaderCircle className="spinner" size={15} />
            ) : (
              <CheckCircle2 size={15} />
            )}
            {pending === "ignore" ? "忽略中" : "忽略剩余"}
          </button>
        ) : null}
        {hasIgnored ? (
          <button
            className="button-secondary"
            type="button"
            disabled={pending !== null}
            onClick={restoreIgnored}
          >
            {pending === "restore" ? (
              <LoaderCircle className="spinner" size={15} />
            ) : (
              <RotateCcw size={15} />
            )}
            {pending === "restore" ? "撤回中" : "撤回忽略"}
          </button>
        ) : null}
        <button
          className="button-danger"
          type="button"
          disabled={pending !== null}
          onClick={() => setCancelConfirmOpen(true)}
        >
          {pending === "cancel" ? (
            <LoaderCircle className="spinner" size={15} />
          ) : (
            <Trash2 size={15} />
          )}
          {pending === "cancel" ? "取消中" : "取消订阅"}
        </button>
      </div>
      <ConfirmDialog
        open={ignoreConfirmOpen}
        onOpenChange={setIgnoreConfirmOpen}
        title={`忽略《${title}》的剩余剧集`}
        description="将忽略当前作品全部活跃订阅中剩余未入库的集，并结束这些订阅。已入库文件保留。"
        confirmLabel="忽略剩余"
        onConfirm={ignoreRemaining}
      />
      <ConfirmDialog
        open={cancelConfirmOpen}
        onOpenChange={setCancelConfirmOpen}
        title={`取消《${title}》的订阅`}
        description="将从数据库永久删除当前作品的全部订阅记录和关联巡检任务。已入库文件与覆盖记录会保留，此操作不可撤销。"
        confirmLabel="取消订阅"
        destructive
        onConfirm={cancelSubscriptions}
      />
    </>
  );
}
