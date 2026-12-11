"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import type { MediaType } from "@drivevision/core";
import { LoaderCircle, MoreVertical, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";

export function LibraryCardMenu({
  metadataSource,
  externalId,
  mediaType,
  title,
  hasActiveSubscription
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  hasActiveSubscription: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
  }

  async function remove() {
    setPending(true);
    setDeleteError("");
    try {
      const response = await fetch(
        `/api/library/${mediaType}/${encodeURIComponent(
          externalId
        )}?source=${encodeURIComponent(metadataSource)}`,
        { method: "DELETE" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setDeleteError(payload.error?.message ?? "删除失败。");
        return;
      }
      setOpen(false);
      setRemoveConfirmOpen(false);
      toast.success("媒体库条目已删除。");
      router.refresh();
    } catch {
      setDeleteError("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
        <PopoverPrimitive.Trigger asChild>
          <button
            className="subscription-card-menu-trigger"
            type="button"
            aria-label={`${title} 更多操作`}
          >
            <MoreVertical size={18} strokeWidth={2.2} />
          </button>
        </PopoverPrimitive.Trigger>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            className="subscription-menu-content"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label={`${title} 媒体库操作`}
          >
            <button
              className="subscription-menu-item"
              type="button"
              onClick={() => {
                setOpen(false);
                setRemoveConfirmOpen(true);
              }}
              disabled={pending || hasActiveSubscription}
              title={
                hasActiveSubscription
                  ? "取消该作品的全部活跃订阅后才能删除"
                  : undefined
              }
            >
              {pending ? (
                <LoaderCircle className="spinner" size={17} />
              ) : (
                <Trash2 size={17} />
              )}
              <span>
                <strong>
                  {hasActiveSubscription
                    ? "有订阅，无法删除"
                    : pending
                      ? "正在删除"
                      : "从媒体库删除"}
                </strong>
                {!hasActiveSubscription ? (
                  <small className="tertiary">只删除系统记录，不删除网盘文件</small>
                ) : null}
              </span>
            </button>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      <ConfirmDialog
        open={removeConfirmOpen}
        onOpenChange={setRemoveConfirmOpen}
        title={`从媒体库删除《${title}》？`}
        description="只删除系统记录，不会删除网盘文件。"
        confirmLabel="删除媒体库条目"
        destructive
        closeOnConfirm={false}
        confirmDisabled={pending}
        error={deleteError}
        onConfirm={remove}
      />
    </>
  );
}
