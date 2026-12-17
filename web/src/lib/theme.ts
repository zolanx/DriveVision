export type ThemeName = "light" | "warm" | "dark" | "ink";

export interface ThemePreset {
  name: ThemeName;
  label: string;
  hint: string;
  swatch: string;
}

export const THEME_STORAGE_KEY = "drivevision-theme";
export const ACCENT_STORAGE_KEY = "drivevision-accent";
export const DEFAULT_THEME: ThemeName = "light";
export const DEFAULT_ACCENT = "#8d51f9";

export const THEMES: ThemePreset[] = [
  { name: "light", label: "明亮", hint: "中性白与清晰层级", swatch: "#f5f5f4" },
  { name: "warm", label: "温暖", hint: "米色纸张与柔和暖白", swatch: "#f2ece2" },
  { name: "dark", label: "黑暗", hint: "暖黑与低亮表面", swatch: "#141311" },
  { name: "ink", label: "水墨", hint: "冷灰白与墨色文字", swatch: "#ecebe6" }
];

export const ACCENTS: Array<{ name: string; value: string }> = [
  { name: "紫罗兰", value: "#8d51f9" },
  { name: "靛蓝", value: "#3f51b5" },
  { name: "蓝色", value: "#1976d2" },
  { name: "青色", value: "#00bcd4" },
  { name: "青绿", value: "#009688" },
  { name: "绿色", value: "#4caf50" },
  { name: "琥珀", value: "#ffb400" },
  { name: "橙色", value: "#ff9800" },
  { name: "珊瑚", value: "#ff4c51" },
  { name: "粉色", value: "#e91e63" },
  { name: "天蓝", value: "#16b1ff" },
  { name: "石板灰", value: "#607d8b" }
];

export function isThemeName(value: string | null | undefined): value is ThemeName {
  return value === "light" || value === "warm" || value === "dark" || value === "ink";
}

export function normalizeAccent(value: string | null | undefined) {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : DEFAULT_ACCENT;
}
