import { useState } from "react";
import {
  CheckCircle2,
  LoaderCircle,
  RotateCcw,
  Trash2
} from "lucide-react";
import {
  cancelSubscriptions,
  ignoreRemaining,
  restoreIgnored
} from "@/api";
import type { MediaType } from "@/lib/media-routes";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  SubscriptionCancelDialog,
  type CancelableSeason
} from "@/components/subscription-cancel-dialog";
import { useToast } from "@/components/ui/toast";

type PendingAction = "ignore" | "restore" | "cancel" | null;

export function SubscriptionActions({
  metadataSource,
  externalId,
  mediaType,
  title,
  hasSubscriptions,
  hasActive,
  hasIgnored,
  seasons,
  onChanged
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  hasSubscriptions: boolean;
  hasActive: boolean;
  hasIgnored: boolean;
  seasons: CancelableSeason[];
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState<PendingAction>(null);
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  async function ignore() {
    setPending("ignore");
    try {
      await ignoreRemaining({ metadataSource, externalId, mediaType });
      setIgnoreOpen(false);
      toast.success("已忽略剩余未入库的集，订阅已完成。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "忽略剩余失败。");
    } finally {
      setPending(null);
    }
  }

  async function restore() {
    setPending("restore");
    try {
      await restoreIgnored({ metadataSource, externalId, mediaType });
      toast.success("已撤回忽略，订阅恢复为订阅中。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "撤回忽略失败。");
    } finally {
      setPending(null);
    }
  }

  async function cancel(seasonNumbers: number[], cancelOffline: boolean) {
    setPending("cancel");
    try {
      await cancelSubscriptions({
        metadataSource,
        externalId,
        mediaType,
        seasonNumbers,
        cancelOffline
      });
      setCancelOpen(false);
      toast.success(
        seasonNumbers.length < seasons.length
          ? `已取消 ${seasonNumbers.length} 季订阅，已入库文件与覆盖记录已保留。`
          : "订阅已取消，已入库文件与覆盖记录已保留。"
      );
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "取消订阅失败。");
    } finally {
      setPending(null);
    }
  }

  if (!hasSubscriptions) return null;

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {hasActive ? (
          <Button
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => setIgnoreOpen(true)}
          >
            {pending === "ignore" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <CheckCircle2 className="size-4" />
            )}
            {pending === "ignore" ? "忽略中" : "忽略剩余"}
          </Button>
        ) : null}
        {hasIgnored ? (
          <Button
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => void restore()}
          >
            {pending === "restore" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <RotateCcw className="size-4" />
            )}
            {pending === "restore" ? "撤回中" : "撤回忽略"}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={pending !== null}
          onClick={() => setCancelOpen(true)}
        >
          {pending === "cancel" ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Trash2 className="size-4" />
          )}
          {pending === "cancel" ? "取消中" : "取消订阅"}
        </Button>
      </div>
      <ConfirmDialog
        open={ignoreOpen}
        onOpenChange={(next) => {
          if (pending === null) setIgnoreOpen(next);
        }}
        title={`忽略《${title}》的剩余剧集`}
        description="将忽略当前作品全部活跃订阅中剩余未入库的集，并结束这些订阅。已入库文件保留。"
        confirmLabel="忽略剩余"
        pending={pending === "ignore"}
        onConfirm={() => void ignore()}
      />
      <SubscriptionCancelDialog
        open={cancelOpen}
        onOpenChange={(next) => {
          if (pending === null) setCancelOpen(next);
        }}
        title={`取消《${title}》的订阅`}
        mediaType={mediaType}
        seasons={seasons}
        pending={pending === "cancel"}
        onConfirm={(seasonNumbers, cancelOffline) => void cancel(seasonNumbers, cancelOffline)}
      />
    </>
  );
}
