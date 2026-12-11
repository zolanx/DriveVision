"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import { LogOut, Settings, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";

export function AccountMenu({ username }: { username: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const displayName = username.trim() || "管理员";
  const avatarLabel = Array.from(displayName)[0]?.toUpperCase() ?? "管";

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
  }

  async function logout() {
    setSigningOut(true);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) {
        throw new Error("logout failed");
      }
      setOpen(false);
      toast.success("已退出登录。");
      router.replace("/login");
      router.refresh();
    } catch {
      toast.error("退出登录失败，请稍后重试。");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          className="account-menu-trigger"
          type="button"
          aria-label="打开账户菜单"
          title={displayName}
        >
          <span aria-hidden="true">{avatarLabel}</span>
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          className="account-menu-content"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="账户菜单"
        >
          <div className="account-menu-profile">
            <span className="account-menu-avatar" aria-hidden="true">
              {avatarLabel}
            </span>
            <span className="account-menu-identity">
              <strong>{displayName}</strong>
              <span>管理员</span>
            </span>
          </div>
          <div className="account-menu-divider" role="separator" />
          <Link
            href="/profile"
            className="account-menu-item"
            onClick={() => setOpen(false)}
          >
            <UserRound size={16} aria-hidden="true" />
            <span>个人信息</span>
          </Link>
          <Link
            href="/settings"
            className="account-menu-item"
            onClick={() => setOpen(false)}
          >
            <Settings size={16} aria-hidden="true" />
            <span>系统设置</span>
          </Link>
          <div className="account-menu-divider" role="separator" />
          <button
            className="account-menu-item account-menu-logout"
            type="button"
            onClick={logout}
            disabled={signingOut}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>{signingOut ? "正在退出" : "退出登录"}</span>
          </button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
