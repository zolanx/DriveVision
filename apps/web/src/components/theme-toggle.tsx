"use client";

import { Moon, Sun } from "lucide-react";
import { useLayoutEffect, useState } from "react";

type Theme = "light" | "dark";

const STORAGE_KEY = "drivevision-theme";
const THEME_CHANGE_EVENT = "drivevision-theme-change";

function readTheme(): Theme {
  if (typeof document === "undefined") {
    return "dark";
  }
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useLayoutEffect(() => {
    function syncTheme() {
      setTheme(readTheme());
    }

    syncTheme();
    window.addEventListener(THEME_CHANGE_EVENT, syncTheme);
    window.addEventListener("storage", syncTheme);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, syncTheme);
      window.removeEventListener("storage", syncTheme);
    };
  }, []);

  function applyTheme(nextTheme: Theme) {
    document.documentElement.dataset.theme = nextTheme;
    try {
      window.localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch {
      // The theme still applies for the current tab when storage is unavailable.
    }
    setTheme(nextTheme);
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }

  return (
    <div className="theme-toggle" role="group" aria-label="界面主题">
      <button
        type="button"
        className={theme === "light" ? "is-active" : ""}
        aria-pressed={theme === "light"}
        aria-label="切换到明亮主题"
        title="切换到明亮主题"
        onClick={() => applyTheme("light")}
      >
        <Sun size={14} aria-hidden="true" />
        <span>明亮</span>
      </button>
      <button
        type="button"
        className={theme === "dark" ? "is-active" : ""}
        aria-pressed={theme === "dark"}
        aria-label="切换到暗黑主题"
        title="切换到暗黑主题"
        onClick={() => applyTheme("dark")}
      >
        <Moon size={14} aria-hidden="true" />
        <span>暗黑</span>
      </button>
    </div>
  );
}
