"use client";

import { useRouter } from "next/navigation";
import { LoaderCircle, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";

export function LibraryDelete({
  mediaType,
  metadataSource,
  externalId,
  title,
  hasActiveSubscription
}: {
  mediaType: "movie" | "tv";
  metadataSource: string;
  externalId: string;
  title: string;
  hasActiveSubscription: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [deleteError, setDeleteError] = useState("");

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
      setConfirmOpen(false);
      toast.success("媒体库条目已删除。");
      router.push("/library");
      router.refresh();
    } catch {
      setDeleteError("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="library-reorganize">
      <button
        className="button-danger"
        type="button"
        onClick={() => setConfirmOpen(true)}
        disabled={pending || hasActiveSubscription}
        title={
          hasActiveSubscription
            ? "取消该作品的全部活跃订阅后才能删除媒体库条目"
            : "只删除系统记录，不会删除网盘文件"
        }
      >
        {pending ? (
          <LoaderCircle className="spinner" size={15} />
        ) : (
          <Trash2 size={15} />
        )}
        {hasActiveSubscription ? "有订阅，无法删除" : pending ? "删除中" : "删除媒体库"}
      </button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`从媒体库删除《${title}》？`}
        description="只删除系统记录，不会删除网盘文件。"
        confirmLabel="删除媒体库条目"
        destructive
        closeOnConfirm={false}
        confirmDisabled={pending}
        error={deleteError}
        onConfirm={remove}
      />
    </div>
  );
}
