"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Menu, Search } from "lucide-react";
import { AccountMenu } from "@/components/account-menu";
import { BrandMark } from "@/components/brand-mark";
import { CommandPalette } from "@/components/command-palette";
import {
  isNavigationActive,
  primaryNavigation,
  secondaryNavigation
} from "@/components/navigation";
import { NotificationBell } from "@/components/notification-bell";
import { ThemeToggle } from "@/components/theme-toggle";

const navGroups = [
  { title: "发现", items: primaryNavigation.filter((item) => item.group === "发现") },
  { title: "订阅", items: primaryNavigation.filter((item) => item.group === "订阅") },
  { title: "存储", items: primaryNavigation.filter((item) => item.group === "存储") }
];

export function Shell({
  children,
  username
}: {
  children: React.ReactNode;
  username: string;
}) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (pathname === "/search") {
      const params = new URLSearchParams(window.location.search);
      setKeyword(params.get("q") ?? "");
      return;
    }
    setKeyword("");
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = keyword.trim();
    if (!query) {
      router.push("/search");
      return;
    }
    router.push(`/search?q=${encodeURIComponent(query)}`);
  }

  return (
    <div className="shell">
      <aside
        id="app-sidebar"
        className={`sidebar${menuOpen ? " is-open" : ""}`}
        aria-label="主导航"
      >
        <div className="brand">
          <div className="brand-mark">
            <BrandMark />
          </div>
          <div>
            <div className="brand-name">盘影</div>
            <div className="brand-sub">DriveVision</div>
          </div>
        </div>
        <nav className="nav" aria-label="主导航">
          {navGroups.map((group) => (
            <div className="nav-group" key={group.title}>
              <span className="nav-group-title">{group.title}</span>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isNavigationActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`nav-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setMenuOpen(false)}
                  >
                    <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="nav-group">
            {secondaryNavigation.map((item) => {
              const Icon = item.icon;
              const active = isNavigationActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-item${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </aside>
      {menuOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="关闭主导航"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-button menu-button"
              aria-label={menuOpen ? "关闭主导航" : "打开主导航"}
              aria-controls="app-sidebar"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((current) => !current)}
            >
              <Menu size={18} />
            </button>
            <form
              className="topbar-search"
              role="search"
              onSubmit={submitSearch}
            >
              <Search size={16} aria-hidden="true" />
              <input
                name="q"
                value={keyword}
                placeholder="搜索电影、剧集"
                aria-label="搜索影视作品"
                enterKeyHint="search"
                autoComplete="off"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </form>
          </div>
          <div className="topbar-actions">
            <CommandPalette />
            <NotificationBell />
            <ThemeToggle />
            <AccountMenu username={username} />
          </div>
        </header>
        <main className="main" id="main-content">
          {children}
        </main>
      </div>
    </div>
  );
}
