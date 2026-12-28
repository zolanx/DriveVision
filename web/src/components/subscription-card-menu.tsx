import { useState } from "react";
import { Link } from "react-router-dom";
import {
  BookOpen,
  CheckCircle2,
  LoaderCircle,
  MoreVertical,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2
} from "lucide-react";
import {
  cancelSubscriptions,
  ignoreRemaining,
  restoreIgnored,
  triggerInspection
} from "@/api";
import {
  libraryDetailHref,
  subscriptionDetailHref,
  type MediaIdentity,
  type MediaType
} from "@/lib/media-routes";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  SubscriptionCancelDialog,
  type CancelableSeason
} from "@/components/subscription-cancel-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/ui/toast";

export function SubscriptionCardMenu({
  metadataSource,
  externalId,
  mediaType,
  title,
  active,
  hasIgnored,
  seasons,
  onChanged
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  active: boolean;
  hasIgnored: boolean;
  seasons: CancelableSeason[];
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [ignorePending, setIgnorePending] = useState(false);
  const [restorePending, setRestorePending] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const identity: MediaIdentity = { metadataSource, mediaType, externalId };
  const busy =
    pending || ignorePending || restorePending || cancelPending;

  async function inspect() {
    if (!active || pending) return;
    setPending(true);
    try {
      const run = await triggerInspection(identity);
      toast.success(
        run.taskCount > 0
          ? `巡检《${title}》 #${run.id} 已启动，共 ${run.taskCount} 个任务。`
          : "该订阅没有可巡检的活跃订阅。"
      );
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "巡检触发失败。");
    } finally {
      setPending(false);
    }
  }

  async function cancel(seasonNumbers: number[], cancelOffline: boolean) {
    setCancelPending(true);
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
          ? `已取消 ${seasonNumbers.length} 季订阅。`
          : "订阅已取消，已入库文件与覆盖记录已保留。"
      );
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "取消订阅失败。");
    } finally {
      setCancelPending(false);
    }
  }

  async function ignore() {
    if (!active || ignorePending) return;
    setIgnorePending(true);
    try {
      await ignoreRemaining({ metadataSource, externalId, mediaType });
      setIgnoreOpen(false);
      toast.success("已忽略剩余未入库的集，订阅已完成。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "忽略剩余失败。");
    } finally {
      setIgnorePending(false);
    }
  }

  async function restore() {
    if (!hasIgnored || restorePending) return;
    setRestorePending(true);
    try {
      await restoreIgnored({ metadataSource, externalId, mediaType });
      toast.success("已撤回忽略，订阅恢复为订阅中。");
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "撤回忽略失败。");
    } finally {
      setRestorePending(false);
    }
  }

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
          <DropdownMenuItem asChild className="items-start py-2">
            <Link to={subscriptionDetailHref(identity, { from: "subscriptions" })}>
              <Settings2 className="mt-0.5 size-4 text-ink-muted" />
              <span className="grid gap-0.5">
                <strong className="text-body font-medium">订阅设置</strong>
              </span>
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild className="items-start py-2">
            <Link to={libraryDetailHref(identity)}>
              <BookOpen className="mt-0.5 size-4 text-ink-muted" />
              <span className="grid gap-0.5">
                <strong className="text-body font-medium">媒体详情</strong>
              </span>
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="items-start py-2"
            disabled={!active || busy}
            onSelect={() => void inspect()}
          >
            {pending ? (
              <LoaderCircle className="mt-0.5 size-4 animate-spin text-ink-muted" />
            ) : (
              <RefreshCw className="mt-0.5 size-4 text-ink-muted" />
            )}
            <span className="grid gap-0.5">
              <strong className="text-body font-medium">
                {pending ? "正在启动" : "立即巡检"}
              </strong>
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {active ? (
            <DropdownMenuItem
              className="items-start py-2"
              disabled={busy}
              onSelect={() => setIgnoreOpen(true)}
            >
              {ignorePending ? (
                <LoaderCircle className="mt-0.5 size-4 animate-spin text-ink-muted" />
              ) : (
                <CheckCircle2 className="mt-0.5 size-4 text-ink-muted" />
              )}
              <span className="grid gap-0.5">
                <strong className="text-body font-medium">
                  {ignorePending ? "忽略中" : "忽略剩余"}
                </strong>
              </span>
            </DropdownMenuItem>
          ) : null}
          {hasIgnored ? (
            <DropdownMenuItem
              className="items-start py-2"
              disabled={busy}
              onSelect={() => void restore()}
            >
              {restorePending ? (
                <LoaderCircle className="mt-0.5 size-4 animate-spin text-ink-muted" />
              ) : (
                <RotateCcw className="mt-0.5 size-4 text-ink-muted" />
              )}
              <span className="grid gap-0.5">
                <strong className="text-body font-medium">
                  {restorePending ? "撤回中" : "撤回忽略"}
                </strong>
              </span>
            </DropdownMenuItem>
          ) : null}
          {active || hasIgnored ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem
            className="items-start py-2 text-danger focus:bg-danger-soft focus:text-danger"
            disabled={busy}
            onSelect={() => setCancelOpen(true)}
          >
            {cancelPending ? (
              <LoaderCircle className="mt-0.5 size-4 animate-spin" />
            ) : (
              <Trash2 className="mt-0.5 size-4" />
            )}
            <span className="grid gap-0.5">
              <strong className="text-body font-medium">
                {cancelPending ? "正在取消" : "取消订阅"}
              </strong>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={ignoreOpen}
        onOpenChange={(next) => {
          if (!ignorePending) setIgnoreOpen(next);
        }}
        title={`忽略《${title}》的剩余剧集`}
        description="将忽略当前作品全部活跃订阅中剩余未入库的集，并结束这些订阅。已入库文件保留。"
        confirmLabel="忽略剩余"
        pending={ignorePending}
        onConfirm={() => void ignore()}
      />
      <SubscriptionCancelDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={`取消《${title}》的订阅`}
        mediaType={mediaType}
        seasons={seasons}
        pending={cancelPending}
        onConfirm={(seasonNumbers, cancelOffline) => void cancel(seasonNumbers, cancelOffline)}
      />
    </>
  );
}
