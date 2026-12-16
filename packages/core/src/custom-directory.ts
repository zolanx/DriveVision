import { parseDocument } from "yaml";
import { CUSTOM_DIRECTORY_PRESETS } from "./custom-directory-presets";
import { AppError } from "./errors";
import { validatePathSegment } from "./paths";
import type { MediaType } from "./types";

export const CUSTOM_DIRECTORY_FILTER_KEYS = [
  "media_type",
  "restricted",
  "genre_ids",
  "original_language",
  "country",
  "release_year"
] as const;

export type CustomDirectoryFilterKey = (typeof CUSTOM_DIRECTORY_FILTER_KEYS)[number];

const UNSUPPORTED_LEGACY_FILTER_KEYS = new Set([
  "origin_country",
  "production_countries",
  "certification",
  "release_dates",
  "content_ratings"
]);

const FILTER_KEY_SET = new Set<string>(CUSTOM_DIRECTORY_FILTER_KEYS);
const MAX_RULE_DEPTH = 12;
const MAX_RULE_NODES = 500;

export const DEFAULT_CUSTOM_DIRECTORY_RULES = CUSTOM_DIRECTORY_PRESETS[0].rules;

export interface CustomDirectoryFacts {
  mediaType: MediaType;
  genreIds: number[];
  originalLanguage: string | null;
  countries: string[];
  releaseYear: number | null;
  restricted: boolean;
}

interface ParsedYearRange {
  start: number;
  end: number;
}

interface CustomDirectoryFilters {
  mediaTypes?: MediaType[];
  restricted?: boolean;
  genreIds?: number[];
  originalLanguages?: string[];
  countries?: string[];
  releaseYears?: ParsedYearRange[];
}

export interface CustomDirectoryRuleNode {
  name: string;
  path: readonly string[];
  filters: Readonly<CustomDirectoryFilters>;
  children: readonly CustomDirectoryRuleNode[];
}

export interface CustomDirectoryMatch {
  path: string;
  segments: readonly string[];
}

export function parseCustomDirectoryRules(source: string): CustomDirectoryRuleNode[] {
  const normalized = source.trim();
  if (!normalized) {
    throw new AppError("VALIDATION_ERROR", "自定义目录规则不能为空。");
  }
  if (normalized.length > 50_000) {
    throw new AppError("VALIDATION_ERROR", "自定义目录规则不能超过 50000 个字符。");
  }

  const document = parseDocument(normalized, {
    uniqueKeys: true,
    strict: true
  });
  if (document.errors.length > 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      `自定义目录 YAML 语法错误：${document.errors[0]?.message ?? "无法解析。"}`
    );
  }

  const root = document.toJS({ mapAsMap: true }) as unknown;
  if (!(root instanceof Map) || root.size === 0) {
    throw new AppError("VALIDATION_ERROR", "自定义目录规则必须是非空 YAML 映射。");
  }

  let nodeCount = 0;
  const roots: CustomDirectoryRuleNode[] = [];
  for (const [rawName, rawValue] of root) {
    if (typeof rawName !== "string") {
      throw new AppError("VALIDATION_ERROR", "自定义目录名称必须是文本。");
    }
    if (FILTER_KEY_SET.has(rawName)) {
      throw new AppError(
        "VALIDATION_ERROR",
        `顶层必须使用目录名称，不能直接使用过滤字段 ${rawName}。`
      );
    }
    roots.push(parseRuleNode(rawName, rawValue, [], 1, () => {
      nodeCount += 1;
      if (nodeCount > MAX_RULE_NODES) {
        throw new AppError(
          "VALIDATION_ERROR",
          `自定义目录规则最多包含 ${MAX_RULE_NODES} 个目录节点。`
        );
      }
    }));
  }

  if (!hasLeaf(roots)) {
    throw new AppError("VALIDATION_ERROR", "自定义目录规则至少需要一个可匹配的末级目录。");
  }
  return roots;
}

export function resolveCustomDirectory(
  rules: readonly CustomDirectoryRuleNode[],
  facts: CustomDirectoryFacts
): CustomDirectoryMatch {
  const matched = matchNodes(rules, facts);
  if (!matched) {
    throw new AppError(
      "CATEGORY_UNRESOLVED",
      "没有匹配的自定义目录规则，请在设置中补充兜底目录。"
    );
  }
  return {
    path: matched.path.join("/"),
    segments: matched.path
  };
}

export function customDirectoryName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? "未分类";
}

const RESTRICTED_CERTIFICATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  US: new Set(["R", "NC-17", "TV-MA"]),
  GB: new Set(["18", "R18", "R18+"]),
  UK: new Set(["18", "R18", "R18+"]),
  DE: new Set(["18", "FSK 18"]),
  FR: new Set(["18", "18+"]),
  JP: new Set(["R18", "R18+"]),
  KR: new Set(["18", "19"]),
  HK: new Set(["III"]),
  TW: new Set(["18", "18+"]),
  AU: new Set(["R18+", "X18+"]),
  CA: new Set(["R", "18+"]),
  NZ: new Set(["R18", "R18+"]),
  BR: new Set(["18"]),
  ES: new Set(["18"]),
  IT: new Set(["18"]),
  NL: new Set(["18"]),
  SE: new Set(["18"]),
  DK: new Set(["18"]),
  NO: new Set(["18"]),
  FI: new Set(["18"]),
  PL: new Set(["18"]),
  RU: new Set(["18+"]),
  IN: new Set(["A"]),
  SG: new Set(["R21", "M18"]),
  MY: new Set(["18"]),
  TH: new Set(["18", "20"]),
  ID: new Set(["21+"]),
  PH: new Set(["R-18"]),
  MX: new Set(["C"]),
  AR: new Set(["18"]),
  PT: new Set(["18"]),
  IE: new Set(["18"]),
  ZA: new Set(["18"]),
  CN: new Set(["18", "18+", "III"])
};

export const RESTRICTED_RATING_SCOPES = ["source", "all"] as const;

export type RestrictedRatingScope = (typeof RESTRICTED_RATING_SCOPES)[number];

export interface RestrictedRatingFacts {
  certifications: ReadonlyArray<{ country: string; rating: string }>;
  countries: readonly string[];
  scope: RestrictedRatingScope;
  fallback?: boolean;
}

export function isRestrictedCertification(country: string, rating: string): boolean {
  const normalizedCountry = country.trim().toUpperCase();
  const normalizedRating = normalizeCertification(rating);
  if (!normalizedCountry || !normalizedRating) {
    return false;
  }
  return RESTRICTED_CERTIFICATIONS[normalizedCountry]?.has(normalizedRating) ?? false;
}

export function hasRestrictedCertification(
  certifications: ReadonlyArray<{ country: string; rating: string }>
): boolean {
  return certifications.some((item) => isRestrictedCertification(item.country, item.rating));
}

export function resolveRestrictedStatus({
  certifications,
  countries,
  scope,
  fallback = false
}: RestrictedRatingFacts): boolean {
  if (scope === "all") {
    return certifications.length > 0
      ? hasRestrictedCertification(certifications)
      : fallback;
  }
  const sourceCountries = new Set(
    countries
      .map((country) => country.trim().toUpperCase())
      .filter(Boolean)
  );
  if (sourceCountries.size === 0) {
    return false;
  }
  return hasRestrictedCertification(
    certifications.filter((item) =>
      sourceCountries.has(item.country.trim().toUpperCase())
    )
  );
}

function parseRuleNode(
  name: string,
  value: unknown,
  parentPath: readonly string[],
  depth: number,
  countNode: () => void
): CustomDirectoryRuleNode {
  if (depth > MAX_RULE_DEPTH) {
    throw new AppError(
      "VALIDATION_ERROR",
      `自定义目录层级不能超过 ${MAX_RULE_DEPTH} 层。`
    );
  }
  let safeName: string;
  try {
    safeName = validatePathSegment(name.trim());
  } catch {
    throw new AppError(
      "VALIDATION_ERROR",
      `目录名 ${JSON.stringify(name)} 不合法，不能包含 /、\\、.. 或空字符。`
    );
  }
  const path = [...parentPath, safeName];
  countNode();

  if (value === null || value === undefined) {
    return { name: safeName, path, filters: {}, children: [] };
  }
  if (!(value instanceof Map)) {
    throw new AppError(
      "VALIDATION_ERROR",
      `目录 ${path.join("/")} 的值必须是子目录或过滤条件的 YAML 映射。`
    );
  }
  if (value.size === 0) {
    return { name: safeName, path, filters: {}, children: [] };
  }

  const filters: CustomDirectoryFilters = {};
  const childEntries: Array<[string, unknown]> = [];
  for (const [rawKey, rawChild] of value) {
    if (typeof rawKey !== "string") {
      throw new AppError(
        "VALIDATION_ERROR",
        `目录 ${path.join("/")} 下的键必须是文本。`
      );
    }
    const key = rawKey.trim();
    if (FILTER_KEY_SET.has(key)) {
      applyFilter(filters, key as CustomDirectoryFilterKey, rawChild, path);
    } else if (UNSUPPORTED_LEGACY_FILTER_KEYS.has(key)) {
      throw new AppError(
        "VALIDATION_ERROR",
        `目录 ${path.join("/")} 使用了不支持的过滤字段 ${key}；国家请统一使用 country。`
      );
    } else {
      childEntries.push([rawKey, rawChild]);
    }
  }

  const children = childEntries.map(([childName, childValue]) =>
    parseRuleNode(childName, childValue, path, depth + 1, countNode)
  );
  return { name: safeName, path, filters, children };
}

function applyFilter(
  filters: CustomDirectoryFilters,
  key: CustomDirectoryFilterKey,
  value: unknown,
  path: readonly string[]
): void {
  switch (key) {
    case "media_type": {
      const values = stringValues(value, path, key).map((item) => item.toLowerCase());
      if (values.some((item) => item !== "movie" && item !== "tv")) {
        throw filterError(path, key, "只支持 movie 或 tv。");
      }
      filters.mediaTypes = values as MediaType[];
      return;
    }
    case "restricted": {
      const values = stringValues(value, path, key);
      if (values.length !== 1 || !["true", "false"].includes(values[0]!.toLowerCase())) {
        throw filterError(path, key, "只支持 true 或 false。");
      }
      filters.restricted = values[0]!.toLowerCase() === "true";
      return;
    }
    case "genre_ids": {
      const values = stringValues(value, path, key);
      const ids = values.map((item) => Number(item));
      if (ids.some((item) => !Number.isInteger(item) || item <= 0)) {
        throw filterError(path, key, "必须是逗号分隔的正整数。");
      }
      filters.genreIds = ids;
      return;
    }
    case "original_language": {
      const values = stringValues(value, path, key).map((item) => item.toLowerCase());
      if (values.some((item) => !/^[a-z0-9-]{2,12}$/.test(item))) {
        throw filterError(path, key, "必须是逗号分隔的语言代码。");
      }
      filters.originalLanguages = values;
      return;
    }
    case "country": {
      const values = stringValues(value, path, key).map((item) => item.toUpperCase());
      if (values.some((item) => !/^[A-Z]{2}$/.test(item))) {
        throw filterError(path, key, "必须是逗号分隔的两位国家或地区代码。");
      }
      filters.countries = values;
      return;
    }
    case "release_year": {
      filters.releaseYears = stringValues(value, path, key).map((item) =>
        parseYearRange(item, path)
      );
      return;
    }
  }
}

function stringValues(
  value: unknown,
  path: readonly string[],
  key: CustomDirectoryFilterKey
): string[] {
  if (
    (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
    String(value).trim() === ""
  ) {
    throw filterError(path, key, "值必须是文本、数字或布尔值。");
  }
  const values = String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (values.length === 0) {
    throw filterError(path, key, "值不能为空。");
  }
  return values;
}

function parseYearRange(value: string, path: readonly string[]): ParsedYearRange {
  const match = value.match(/^(\d{4})(?:-(\d{4}))?$/);
  if (!match?.[1]) {
    throw filterError(path, "release_year", "格式必须是 YYYY 或 YYYY-YYYY。");
  }
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  if (start < 1800 || end > 3000 || start > end) {
    throw filterError(path, "release_year", "年份范围不合法。");
  }
  return { start, end };
}

function filterError(
  path: readonly string[],
  key: CustomDirectoryFilterKey,
  message: string
): AppError {
  return new AppError(
    "VALIDATION_ERROR",
    `目录 ${path.join("/")} 的 ${key} ${message}`
  );
}

function hasLeaf(nodes: readonly CustomDirectoryRuleNode[]): boolean {
  return nodes.some(
    (node) => node.children.length === 0 || hasLeaf(node.children)
  );
}

function matchNodes(
  nodes: readonly CustomDirectoryRuleNode[],
  facts: CustomDirectoryFacts
): CustomDirectoryRuleNode | null {
  for (const node of nodes) {
    if (!matchesFilters(node.filters, facts)) {
      continue;
    }
    if (node.children.length === 0) {
      return node;
    }
    const matched = matchNodes(node.children, facts);
    if (matched) {
      return matched;
    }
  }
  return null;
}

function matchesFilters(
  filters: Readonly<CustomDirectoryFilters>,
  facts: CustomDirectoryFacts
): boolean {
  if (filters.mediaTypes && !filters.mediaTypes.includes(facts.mediaType)) {
    return false;
  }
  if (filters.restricted !== undefined && filters.restricted !== facts.restricted) {
    return false;
  }
  if (
    filters.genreIds &&
    !filters.genreIds.some((genreId) => facts.genreIds.includes(genreId))
  ) {
    return false;
  }
  if (
    filters.originalLanguages &&
    (!facts.originalLanguage ||
      !filters.originalLanguages.includes(facts.originalLanguage.toLowerCase()))
  ) {
    return false;
  }
  if (filters.countries) {
    const factsCountries = new Set(facts.countries.map((item) => item.toUpperCase()));
    if (!filters.countries.some((country) => factsCountries.has(country))) {
      return false;
    }
  }
  if (filters.releaseYears) {
    if (
      facts.releaseYear === null ||
      !filters.releaseYears.some(
        (range) => facts.releaseYear! >= range.start && facts.releaseYear! <= range.end
      )
    ) {
      return false;
    }
  }
  return true;
}

function normalizeCertification(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/^FSK\s*/, "");
}
