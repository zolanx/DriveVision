import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Circle, X } from "lucide-react";
import {
  dismissDesktopChecklist,
  getDesktopInfo,
  getNotificationSettings,
  getSettings,
  listCloudAccounts
} from "../api";
import { useAuth } from "../app";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

interface ChecklistItem {
  key: string;
  label: string;
  to: string;
  done: boolean;
}

export function DesktopChecklist() {
  const { session } = useAuth();
  const toast = useToast();
  const desktop = Boolean(session.desktop);
  const [visible, setVisible] = useState(false);
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [dismissing, setDismissing] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    Promise.all([getDesktopInfo(), getSettings(), listCloudAccounts(), getNotificationSettings()])
      .then(([info, settings, accounts, notifications]) => {
        if (!active) return;
        setVisible(!info.checklistDismissed);
        setItems([
          {
            key: "strm",
            label: "配置 STRM 根目录",
            to: "/settings?tab=strm",
            done: settings.strmRoot.trim() !== ""
          },
          {
            key: "accounts",
            label: "添加网盘账号",
            to: "/accounts",
            done: accounts.some((account) => account.effectiveStatus === "connected" || account.status === "connected")
          },
          {
            key: "notifications",
            label: "配置通知",
            to: "/settings?tab=notifications",
            done: notifications.channels.some((channel) => channel.enabled && channel.configured)
          }
        ]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [desktop]);

  if (!desktop || !visible) return null;

  const dismiss = async () => {
    setDismissing(true);
    try {
      await dismissDesktopChecklist();
      setVisible(false);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "关闭首次设置清单失败。");
    } finally {
      setDismissing(false);
    }
  };

  return (
    <section aria-label="首次设置清单" className="mb-5 rounded-panel border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="m-0 text-[15px] font-semibold">首次设置</h2>
          <p className="mb-0 mt-1 text-xs text-ink-muted">按需完成下面的配置，不要求顺序，可随时关闭。</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void dismiss()}
          disabled={dismissing}
          aria-label="关闭首次设置清单"
        >
          <X />
          关闭
        </Button>
      </div>
      <ul className="m-0 mt-3 grid list-none gap-2 p-0 sm:grid-cols-3">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              to={item.to}
              className="flex items-center justify-between gap-2 rounded-panel border border-line bg-surface-inset px-3 py-2.5 text-[13px] hover:border-line-strong"
            >
              <span className="min-w-0 truncate">{item.label}</span>
              {item.done ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-success">
                  <Check className="size-3.5" />
                  已完成
                </span>
              ) : (
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-muted">
                  <Circle className="size-3.5" />
                  去配置
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
