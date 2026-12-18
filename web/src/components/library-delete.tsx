import { useState } from "react";
import { Trash2 } from "lucide-react";
import { deleteLibraryItem } from "@/api";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import type { MediaType } from "@/lib/media-routes";

export function LibraryDeleteDialog({
  open,
  onOpenChange,
  metadataSource,
  mediaType,
  externalId,
  title,
  onDeleted
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
  title: string;
  onDeleted?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    setPending(true);
    setError("");
    try {
      await deleteLibraryItem(metadataSource, mediaType, externalId);
      toast.success("媒体库条目已删除。");
      onOpenChange(false);
      onDeleted?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "删除失败。");
    } finally {
      setPending(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          setError("");
          onOpenChange(next);
        }
      }}
      title={`从媒体库删除《${title}》？`}
      description="只删除系统记录，不会删除网盘文件。"
      confirmLabel="删除媒体库条目"
      destructive
      pending={pending}
      error={error}
      onConfirm={() => void remove()}
    />
  );
}

export function LibraryDeleteButton({
  metadataSource,
  mediaType,
  externalId,
  title,
  hasActiveSubscription,
  onDeleted
}: {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
  title: string;
  hasActiveSubscription: boolean;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="danger"
        disabled={hasActiveSubscription}
        title={
          hasActiveSubscription
            ? "取消该作品的全部活跃订阅后才能删除媒体库条目"
            : "只删除系统记录，不会删除网盘文件"
        }
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
        {hasActiveSubscription ? "有订阅，无法删除" : "删除媒体库"}
      </Button>
      <LibraryDeleteDialog
        open={open}
        onOpenChange={setOpen}
        metadataSource={metadataSource}
        mediaType={mediaType}
        externalId={externalId}
        title={title}
        onDeleted={onDeleted}
      />
    </>
  );
}
