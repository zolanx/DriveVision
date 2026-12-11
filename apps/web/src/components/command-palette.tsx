"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Search, X } from "lucide-react";
import {
  primaryNavigation,
  secondaryNavigation
} from "@/components/navigation";

interface CommandItem {
  href: string;
  label: string;
  group: string;
  keywords: string;
  Icon: typeof Search;
}

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const items = useMemo<CommandItem[]>(
    () =>
      [...primaryNavigation, ...secondaryNavigation].map((item) => ({
        href: item.href,
        label: item.label,
        group: item.group,
        keywords: `${item.label} ${item.href}`,
        Icon: item.icon
      })),
    []
  );

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) {
      return items;
    }
    return items.filter((item) => item.keywords.toLowerCase().includes(query));
  }, [items, keyword]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const withModifier = event.metaKey || event.ctrlKey;
      if (withModifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
        return;
      }
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) {
      setKeyword("");
      setActiveIndex(0);
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [keyword]);

  function go(href: string) {
    setOpen(false);
    router.push(href);
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) =>
        filtered.length === 0 ? 0 : (current + 1) % filtered.length
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) =>
        filtered.length === 0
          ? 0
          : (current - 1 + filtered.length) % filtered.length
      );
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = filtered[activeIndex];
      if (target) {
        go(target.href);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        className="command-trigger"
        aria-label="打开导航面板"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Search size={15} aria-hidden="true" />
        <span>快速跳转</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open ? (
        <div className="command-layer">
          <button
            type="button"
            className="command-backdrop"
            aria-label="关闭导航面板"
            onClick={() => setOpen(false)}
          />
          <div
            className="command-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="快速跳转"
          >
            <div className="command-input-row">
              <Search size={16} className="tertiary" aria-hidden="true" />
              <input
                ref={inputRef}
                value={keyword}
                placeholder="输入页面名称"
                aria-label="输入页面名称"
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={onInputKeyDown}
              />
              <button
                type="button"
                className="icon-button command-close"
                aria-label="关闭导航面板"
                onClick={() => setOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            {filtered.length === 0 ? (
              <p className="command-empty">没有匹配的页面。</p>
            ) : (
              <ul className="command-list" role="listbox" aria-label="页面列表">
                {filtered.map((item, index) => {
                  const Icon = item.Icon;
                  const active = index === activeIndex;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className={`command-item${active ? " is-active" : ""}`}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => setOpen(false)}
                      >
                        <Icon size={16} aria-hidden="true" />
                        <span className="command-item-label">{item.label}</span>
                        <span className="command-item-group">{item.group}</span>
                        <ArrowRight size={14} className="command-item-arrow" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
