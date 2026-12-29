import type { ExploreFilter, ExploreFilters, ExploreOptions } from "@/api";

const STORAGE_KEY = "drivevision.explore.session";

export interface ExploreSessionState {
  version: 1;
  activeSource: string;
  filtersBySource: Record<string, ExploreFilters>;
}

function sanitizeFilters(value: unknown): ExploreFilters {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const filters: ExploreFilters = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(raw)) continue;
    const values = raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    if (values.length) filters[key] = [...new Set(values)];
  }
  return filters;
}

export function loadExploreSession(): ExploreSessionState {
  const empty: ExploreSessionState = {
    version: 1,
    activeSource: "",
    filtersBySource: {}
  };
  if (typeof window === "undefined") return empty;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== 1) return empty;
    const filtersBySource: Record<string, ExploreFilters> = {};
    if (parsed.filtersBySource && typeof parsed.filtersBySource === "object") {
      for (const [source, filters] of Object.entries(
        parsed.filtersBySource as Record<string, unknown>
      )) {
        filtersBySource[source] = sanitizeFilters(filters);
      }
    }
    return {
      version: 1,
      activeSource:
        typeof parsed.activeSource === "string" ? parsed.activeSource : "",
      filtersBySource
    };
  } catch {
    return empty;
  }
}

export function saveExploreSession(state: ExploreSessionState) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Filtering still works when browser storage is unavailable.
  }
}

export function clearExploreSession() {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing else to clear when browser storage is unavailable.
  }
}

export function parseExploreFilters(params: URLSearchParams): ExploreFilters {
  const filters: ExploreFilters = {};
  for (const [key, raw] of params.entries()) {
    if (key === "source" || key === "page") continue;
    const values = [
      ...new Set(
        raw
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean)
      )
    ];
    if (values.length) filters[key] = values;
  }
  return filters;
}

function sameValues(left: string[] = [], right: string[] = []) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

export function sameExploreFilters(left: ExploreFilters, right: ExploreFilters) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameValues(left[key] ?? [], right[key] ?? [])) return false;
  }
  return true;
}

function normalizeNumber(group: ExploreFilter, raw: string | undefined, fallback: string | undefined) {
  const parsedFallback = Number(fallback);
  const parsed = raw === undefined ? parsedFallback : Number(raw);
  let value = Number.isFinite(parsed)
    ? parsed
    : Number.isFinite(parsedFallback)
      ? parsedFallback
      : group.min ?? 0;
  if (group.min !== undefined) value = Math.max(group.min, value);
  if (group.max !== undefined) value = Math.min(group.max, value);
  const step = group.step && group.step > 0 ? group.step : 0;
  if (step > 0) {
    const origin = group.min ?? 0;
    value = origin + Math.round((value - origin) / step) * step;
  }
  return String(Number(value.toFixed(6)));
}

export function normalizeExploreFilters(
  options: ExploreOptions,
  filters: ExploreFilters
): ExploreFilters {
  const normalized: ExploreFilters = {};
  for (const group of options.filters) {
    const defaults = options.defaults[group.key] ?? [];
    const hasRaw = Object.prototype.hasOwnProperty.call(filters, group.key);
    const raw = hasRaw ? filters[group.key] ?? [] : defaults;
    if (group.type === "number" || group.type === "range") {
      normalized[group.key] = [
        normalizeNumber(group, raw[0], defaults[0])
      ];
      continue;
    }
    const choices = group.options ?? [];
    const allowed = new Set(choices.map((option) => option.value));
    const order = new Map(
      choices.map((option, index) => [option.value, index])
    );
    let values = [...new Set(raw.filter((value) => allowed.has(value)))];
    if (group.type === "single") {
      if (group.required && values.length === 0) {
        values = defaults.filter((value) => allowed.has(value));
        if (values.length === 0 && choices.length > 0) {
          values = [choices[0].value];
        }
      }
      normalized[group.key] = values.slice(0, 1);
      continue;
    }
    values.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    normalized[group.key] = values;
  }
  return normalized;
}

export function buildExploreParams(
  source: string,
  filters: ExploreFilters,
  options: ExploreOptions | undefined,
  defaultSource: string,
  includeSource = false
) {
  const params = new URLSearchParams();
  if (includeSource || source !== defaultSource) params.set("source", source);
  if (options) {
    for (const group of options.filters) {
      const values = filters[group.key] ?? options.defaults[group.key] ?? [];
      const defaults = options.defaults[group.key] ?? [];
      if (values.length && !sameValues(values, defaults)) {
        params.set(group.key, values.join(","));
      }
    }
    return params;
  }
  for (const [key, values] of Object.entries(filters)) {
    if (key === "source" || key === "page" || values.length === 0) continue;
    params.set(key, values.join(","));
  }
  return params;
}

export function exploreFiltersKey(filters: ExploreFilters) {
  return Object.keys(filters)
    .sort()
    .map((key) => `${key}:${(filters[key] ?? []).join(",")}`)
    .join("|");
}
