import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ACCENTS,
  DEFAULT_ACCENT,
  DEFAULT_THEME,
  normalizeAccent,
  THEMES,
  type ThemeName
} from "@/lib/theme";
import { applyTheme, persistTheme, restoreTheme } from "@/lib/theme-runtime";

interface ThemeContextValue {
  theme: ThemeName;
  accent: string;
  setTheme: (theme: ThemeName) => void;
  setAccent: (accent: string) => void;
  resetTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ theme: ThemeName; accent: string }>({
    theme: DEFAULT_THEME,
    accent: DEFAULT_ACCENT
  });
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const restored = restoreTheme();
    setState(restored);
  }, []);

  const update = (next: { theme: ThemeName; accent: string }) => {
    setState(next);
    applyTheme(next.theme, next.accent);
    persistTheme(next.theme, next.accent);
  };

  const value: ThemeContextValue = {
    theme: state.theme,
    accent: state.accent,
    setTheme: (theme) => update({ theme, accent: state.accent }),
    setAccent: (accent) => update({ theme: state.theme, accent: normalizeAccent(accent) }),
    resetTheme: () => update({ theme: DEFAULT_THEME, accent: DEFAULT_ACCENT })
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used inside ThemeProvider");
  return context;
}

export function themeLabel(theme: string) {
  return THEMES.find((item) => item.name === theme)?.label ?? theme;
}

export { ACCENTS, THEMES };
export type { ThemeName };
