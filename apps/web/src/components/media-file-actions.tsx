"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  FileVideo,
  LoaderCircle,
  MoreVertical,
  RefreshCw,
  Trash2
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";

interface OrganizeResult {
  taskId: number;
  renamed: boolean;
  renamedVideos: number;
}

interface StrmResult {
  generated: number;
  failed: number;
  unsupported: number;
  skipped: number;
}

type PendingAction = "organize" | "strm" | "delete" | null;

export function MediaFileActions({
  fileId,
  title,
  canOrganize,
  canGenerateStrm
}: {
  fileId: number;
  title: string;
  canOrganize: boolean;
  canGenerateStrm: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction>(null);
  const [deleteError, setDeleteError] = useState("");

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
  }

  async function organize() {
    setPending("organize");
    try {
      const response = await fetch(`/api/media-organize/${fileId}/organize`, {
        method: "POST"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: OrganizeResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "重新整理失败。");
        return;
      }
      toast.success(
        payload.data.renamed
          ? "已重新整理这个文件。"
          : "文件名已符合当前命名规则。"
      );
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  async function regenerateStrm() {
    setPending("strm");
    try {
      const response = await fetch(`/api/media-organize/${fileId}/strm`, {
        method: "POST"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: StrmResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "重新生成 STRM 失败。");
        return;
      }
      if (payload.data.generated > 0) {
        toast.success("STRM 已重新生成。");
      } else if (payload.data.unsupported > 0) {
        toast.error("当前网盘不支持 STRM 播放。");
      } else if (payload.data.failed > 0) {
        toast.error("STRM 生成失败，请查看该文件的状态。");
      } else {
        toast.error("没有生成 STRM，请检查文件状态与设置。");
      }
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending("delete");
    setDeleteError("");
    try {
      const response = await fetch(`/api/media-organize/${fileId}`, {
        method: "DELETE"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setDeleteError(payload.error?.message ?? "删除失败。");
        return;
      }
      setConfirmOpen(false);
      toast.success("整理记录已删除。");
      router.refresh();
    } catch {
      setDeleteError("网络请求失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
        <PopoverPrimitive.Trigger asChild>
          <button
            className="media-file-actions-trigger"
            type="button"
            aria-label={`${title} 更多操作`}
          >
            {pending ? (
              <LoaderCircle className="spinner" size={17} />
            ) : (
              <MoreVertical size={18} strokeWidth={2.2} />
            )}
          </button>
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            className="subscription-menu-content media-file-actions-content"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label={`${title} 媒体整理操作`}
          >
            <button
              className="subscription-menu-item"
              type="button"
              onClick={organize}
              disabled={pending !== null || !canOrganize}
              title={canOrganize ? undefined : "文件当前不可用，无法整理"}
            >
              {pending === "organize" ? (
                <LoaderCircle className="spinner" size={17} />
              ) : (
                <RefreshCw size={17} />
              )}
              <span>
                <strong>重新整理</strong>
                <small className="tertiary">只整理这一个文件</small>
              </span>
            </button>
            <button
              className="subscription-menu-item"
              type="button"
              onClick={regenerateStrm}
              disabled={pending !== null || !canGenerateStrm}
              title={
                canGenerateStrm
                  ? undefined
                  : "文件不可用、STRM 未启用或当前网盘不支持"
              }
            >
              {pending === "strm" ? (
                <LoaderCircle className="spinner" size={17} />
              ) : (
                <FileVideo size={17} />
              )}
              <span>
                <strong>重新生成 STRM</strong>
                <small className="tertiary">刷新这个文件的本地 .strm</small>
              </span>
            </button>
            <button
              className="subscription-menu-item media-file-action-danger"
              type="button"
              onClick={() => {
                setOpen(false);
                setConfirmOpen(true);
              }}
              disabled={pending !== null}
            >
              <Trash2 size={17} />
              <span>
                <strong>删除</strong>
                <small className="tertiary">只删系统记录，不删网盘文件</small>
              </span>
            </button>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`删除《${title}》的整理记录？`}
        description="只删除这一条系统整理记录和本地 STRM，不会删除网盘文件。"
        confirmLabel="删除整理记录"
        destructive
        closeOnConfirm={false}
        confirmDisabled={pending === "delete"}
        error={deleteError}
        onConfirm={remove}
      />
    </>
  );
}
