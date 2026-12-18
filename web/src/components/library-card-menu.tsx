import { useState } from "react";
import { MoreVertical, Trash2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { LibraryDeleteDialog } from "@/components/library-delete";
import type { MediaType } from "@/lib/media-routes";

export function LibraryCardMenu({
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="grid size-7 place-items-center rounded-chip text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 data-[state=open]:bg-surface-hover data-[state=open]:text-ink"
            aria-label={`${title} 更多操作`}
          >
            <MoreVertical className="size-[18px]" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            disabled={hasActiveSubscription}
            className="items-start gap-2 py-2"
            onSelect={() => setConfirmOpen(true)}
            title={
              hasActiveSubscription
                ? "取消该作品的全部活跃订阅后才能删除"
                : undefined
            }
          >
            <Trash2 className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <strong className="text-body font-medium">
                {hasActiveSubscription ? "有订阅，无法删除" : "从媒体库删除"}
              </strong>
              {!hasActiveSubscription ? (
                <small className="text-meta font-normal text-ink-muted">
                  只删除系统记录，不删除网盘文件
                </small>
              ) : null}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <LibraryDeleteDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        metadataSource={metadataSource}
        mediaType={mediaType}
        externalId={externalId}
        title={title}
        onDeleted={onDeleted}
      />
    </>
  );
}
