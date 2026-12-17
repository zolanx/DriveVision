import {
  ACCENT_STORAGE_KEY,
  DEFAULT_ACCENT,
  DEFAULT_THEME,
  isThemeName,
  normalizeAccent,
  THEME_STORAGE_KEY,
  type ThemeName
} from "./theme";
import { hexToRgb, readableInk, rgba } from "./utils";

export function applyTheme(theme: ThemeName, accent: string) {
  const root = document.documentElement;
  const normalized = normalizeAccent(accent);
  root.dataset.theme = theme;
  root.style.setProperty("--accent", normalized);
  root.style.setProperty("--accent-hover", normalized);
  root.style.setProperty("--accent-soft", rgba(normalized, 0.14));
  root.style.setProperty("--accent-line", rgba(normalized, 0.34));
  root.style.setProperty("--accent-ring", rgba(normalized, 0.2));
  root.style.setProperty("--primary", normalized);
  root.style.setProperty("--primary-hover", normalized);
  root.style.setProperty("--primary-ink", readableInk(normalized));
  const { r, g, b } = hexToRgb(normalized);
  root.style.setProperty("--accent-rgb", `${r} ${g} ${b}`);
}

export function restoreTheme() {
  let theme: ThemeName = DEFAULT_THEME;
  let accent = DEFAULT_ACCENT;
  try {
    const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeName(savedTheme)) theme = savedTheme;
    accent = normalizeAccent(window.localStorage.getItem(ACCENT_STORAGE_KEY));
  } catch {
    // Storage can be unavailable in private contexts; defaults still apply.
  }
  applyTheme(theme, accent);
  return { theme, accent };
}

export function persistTheme(theme: ThemeName, accent: string) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    window.localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // Theme still applies for the current tab.
  }
}
