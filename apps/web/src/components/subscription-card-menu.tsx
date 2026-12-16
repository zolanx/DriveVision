"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import type { MediaType } from "@drivevision/core";
import {
  BookOpen,
  LoaderCircle,
  MoreVertical,
  RefreshCw,
  Settings2,
  Trash2
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  SubscriptionCancelDialog,
  type CancelableSeason
} from "@/components/subscription-cancel-dialog";
import { useToast } from "@/components/toast";
import {
  libraryDetailHref,
  subscriptionDetailHref
} from "@/lib/media-routes";

export function SubscriptionCardMenu({
  metadataSource,
  externalId,
  mediaType,
  title,
  active,
  seasons
}: {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  title: string;
  active: boolean;
  seasons: CancelableSeason[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
  }

  async function trigger() {
    if (!active) {
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/inspections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger: "manual",
          target: { metadataSource, externalId, mediaType }
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { runId: number; tasks: number; status: string };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "巡检触发失败。");
        return;
      }
      const tasks = payload.data?.tasks ?? 0;
      toast.success(
        tasks > 0
          ? `巡检 《${title}》 #${payload.data?.runId} 已启动，共 ${tasks} 个任务。`
          : "该订阅没有可巡检的活跃订阅。"
      );
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  async function cancelSubscriptions(seasonNumbers: number[]) {
    setCancelPending(true);
    try {
      const response = await fetch("/api/subscriptions/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadataSource,
          externalId,
          mediaType,
          seasonNumbers
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "取消订阅失败。");
        setOpen(true);
        return;
      }
      setCancelConfirmOpen(false);
      toast.success(
        seasonNumbers.length < seasons.length
          ? `已取消 ${seasonNumbers.length} 季订阅。`
          : "订阅已取消。"
      );
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
      setOpen(true);
    } finally {
      setCancelPending(false);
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
            aria-label={`${title} 订阅操作`}
          >
            <PopoverPrimitive.Close asChild>
              <Link
                href={subscriptionDetailHref(
                  {
                    metadataSource,
                    mediaType,
                    externalId
                  },
                  { from: "subscriptions" }
                )}
                className="subscription-menu-item"
              >
                <Settings2 size={17} />
                <span>
                  <strong>订阅设置</strong>
                </span>
              </Link>
            </PopoverPrimitive.Close>
            <PopoverPrimitive.Close asChild>
              <Link
                href={libraryDetailHref({
                  metadataSource,
                  mediaType,
                  externalId
                })}
                className="subscription-menu-item"
              >
                <BookOpen size={17} />
                <span>
                  <strong>媒体详情</strong>
                </span>
              </Link>
            </PopoverPrimitive.Close>
            <button
              className="subscription-menu-item"
              type="button"
              onClick={trigger}
              disabled={pending || !active}
            >
              {pending ? (
                <LoaderCircle className="spinner" size={17} />
              ) : (
                <RefreshCw size={17} />
              )}
              <span>
                <strong>{pending ? "正在启动" : "立即巡检"}</strong>
              </span>
            </button>
            <button
              className="subscription-menu-item is-danger"
              type="button"
              onClick={() => {
                setOpen(false);
                setCancelConfirmOpen(true);
              }}
              disabled={cancelPending}
            >
              {cancelPending ? (
                <LoaderCircle className="spinner" size={17} />
              ) : (
                <Trash2 size={17} />
              )}
              <span>
                <strong>{cancelPending ? "正在取消" : "取消订阅"}</strong>
              </span>
            </button>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
      <SubscriptionCancelDialog
        open={cancelConfirmOpen}
        onOpenChange={setCancelConfirmOpen}
        title={`取消《${title}》的订阅`}
        mediaType={mediaType}
        seasons={seasons}
        onConfirm={cancelSubscriptions}
      />
    </>
  );
}
