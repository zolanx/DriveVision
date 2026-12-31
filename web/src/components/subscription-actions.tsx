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

export type SubscriptionActionSeason = {
  id: number;
  seasonNumber: number;
  status: "active" | "completed";
  completionMode: "automatic" | "manual";
};

type PendingAction = {
  kind: "ignore" | "restore" | "cancel";
  subscriptionId?: number;
};

export function SubscriptionActions({
  metadataSource,
  externalId,
  mediaType,
  title,
  subscriptions,
  seasons,
  onChanged
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  subscriptions: SubscriptionActionSeason[];
  seasons: CancelableSeason[];
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [ignoreTarget, setIgnoreTarget] =
    useState<SubscriptionActionSeason | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const activeSeasons = subscriptions.filter(
    (season) => season.status === "active"
  );
  const manualSeasons = subscriptions.filter(
    (season) =>
      season.status === "completed" && season.completionMode === "manual"
  );

  function seasonLabel(season: SubscriptionActionSeason) {
    return mediaType === "movie" ? "电影" : `第 ${season.seasonNumber} 季`;
  }

  async function ignore(target: SubscriptionActionSeason) {
    setPending({ kind: "ignore", subscriptionId: target.id });
    try {
      await ignoreRemaining({ subscriptionId: target.id });
      setIgnoreTarget(null);
      toast.success(
        `已忽略《${title}》${seasonLabel(target)}的剩余剧集，该季订阅已完成。`
      );
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "忽略剩余失败。");
    } finally {
      setPending(null);
    }
  }

  async function restore(target: SubscriptionActionSeason) {
    setPending({ kind: "restore", subscriptionId: target.id });
    try {
      await restoreIgnored({ subscriptionId: target.id });
      toast.success(
        `已撤回《${title}》${seasonLabel(target)}的忽略，该季恢复为订阅中。`
      );
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "撤回忽略失败。");
    } finally {
      setPending(null);
    }
  }

  async function cancel(seasonNumbers: number[], cancelOffline: boolean) {
    setPending({ kind: "cancel" });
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

  if (subscriptions.length === 0) return null;

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {activeSeasons.map((target) => (
          <Button
            key={`ignore-${target.id}`}
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => setIgnoreTarget(target)}
          >
            {pending?.kind === "ignore" &&
            pending.subscriptionId === target.id ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <CheckCircle2 className="size-4" />
            )}
            {pending?.kind === "ignore" &&
            pending.subscriptionId === target.id
              ? "忽略中"
              : `忽略${seasonLabel(target)}剩余`}
          </Button>
        ))}
        {manualSeasons.map((target) => (
          <Button
            key={`restore-${target.id}`}
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => void restore(target)}
          >
            {pending?.kind === "restore" &&
            pending.subscriptionId === target.id ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <RotateCcw className="size-4" />
            )}
            {pending?.kind === "restore" &&
            pending.subscriptionId === target.id
              ? "撤回中"
              : `撤回${seasonLabel(target)}忽略`}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={pending !== null}
          onClick={() => setCancelOpen(true)}
        >
          {pending?.kind === "cancel" ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <Trash2 className="size-4" />
          )}
          {pending?.kind === "cancel" ? "取消中" : "取消订阅"}
        </Button>
      </div>
      <ConfirmDialog
        open={ignoreTarget !== null}
        onOpenChange={(next) => {
          if (pending === null && !next) setIgnoreTarget(null);
        }}
        title={
          ignoreTarget
            ? `忽略《${title}》${seasonLabel(ignoreTarget)}的剩余剧集`
            : `忽略《${title}》的剩余剧集`
        }
        description={
          ignoreTarget
            ? `只忽略${seasonLabel(ignoreTarget)}当前和以后剩余未入库的集，并完成该季订阅。其他季和已入库文件保持不变。`
            : ""
        }
        confirmLabel="忽略剩余"
        pending={pending?.kind === "ignore"}
        onConfirm={() => {
          if (ignoreTarget) void ignore(ignoreTarget);
        }}
      />
      <SubscriptionCancelDialog
        open={cancelOpen}
        onOpenChange={(next) => {
          if (pending === null) setCancelOpen(next);
        }}
        title={`取消《${title}》的订阅`}
        mediaType={mediaType}
        seasons={seasons}
        pending={pending?.kind === "cancel"}
        onConfirm={(seasonNumbers, cancelOffline) =>
          void cancel(seasonNumbers, cancelOffline)
        }
      />
    </>
  );
}
