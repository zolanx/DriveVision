import { Check, GripVertical, Plus, X } from "lucide-react";
import { useState } from "react";
import type { NamingPart } from "../api";
import { Button } from "@/components/ui/button";

const allFields = [
  "titleZh", "titleEn", "year", "season", "episodeE", "episodeNumber",
  "episodeZh", "resolution", "source", "videoCodec", "audioCodec"
] as const;
const separators = [
  { value: ".", label: "句点" },
  { value: "-", label: "连字符" },
  { value: " ", label: "空格" },
  { value: "(", label: "左括号 (" },
  { value: ")", label: "右括号 )" },
  { value: "{", label: "左花括号 {" },
  { value: "}", label: "右花括号 }" }
] as const;
const fieldLabels: Record<string, string> = {
  titleZh: "中文名称", titleEn: "英文名称", year: "年份", season: "季数",
  episodeE: "E集数", episodeNumber: "数字集数", episodeZh: "中文集数",
  resolution: "分辨率", source: "来源", videoCodec: "视频编码", audioCodec: "音频编码",
  edition: "剪辑版本", externalId: "外部 ID"
};
const fieldSamples: Record<string, string> = {
  titleZh: "示例剧集", titleEn: "Sample Show", year: "2026", season: "S01",
  episodeE: "E01", episodeNumber: "01", episodeZh: "第 01 集", resolution: "1080p",
  source: "WEB-DL", videoCodec: "H264", audioCodec: "AAC", edition: "导演剪辑版",
  externalId: "tmdb-12345"
};
const paddingFields = ["episodeE", "episodeNumber", "episodeZh"] as const;

export function NamingPartsBuilder({
  values,
  episodePadding,
  episodePaddingFields,
  onChange,
  onEpisodePaddingChange,
  onEpisodePaddingFieldsChange,
  fields = allFields,
  showEpisodePadding = true,
  movie = false,
  folder = false
}: {
  values: NamingPart[];
  episodePadding: number;
  episodePaddingFields: string[];
  onChange: (parts: NamingPart[]) => void;
  onEpisodePaddingChange: (value: number) => void;
  onEpisodePaddingFieldsChange: (fields: string[]) => void;
  fields?: readonly string[];
  showEpisodePadding?: boolean;
  movie?: boolean;
  folder?: boolean;
}) {
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const added = new Set(values.filter((part) => part.type === "field").map((part) => part.value));
  const sample = (field: string) => {
    if (field === "episodeE") return `E${episodePaddingFields.includes(field) ? "0".repeat(episodePadding - 1) + "1" : "1"}`;
    if (field === "episodeNumber") return episodePaddingFields.includes(field) ? "0".repeat(episodePadding - 1) + "1" : "1";
    if (field === "episodeZh") return `第 ${episodePaddingFields.includes(field) ? "0".repeat(episodePadding - 1) + "1" : "1"} 集`;
    return fieldSamples[field] ?? "";
  };
  const preview = buildPreview(values, episodePadding, episodePaddingFields, movie, folder);

  function move(from: number, to: number) {
    if (from === to) return;
    const next = [...values];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    onChange(next);
  }

  return (
    <div className="space-y-3">
      <div className="rounded-control border border-line bg-surface-inset px-3 py-2">
        <code className="text-xs text-ink">
          {folder ? (preview || "未命名") : (preview ? `${preview}.mkv` : "至少添加一个有值的元数据后显示")}
        </code>
      </div>
      <div className="flex flex-wrap gap-1.5" role="list" aria-label={folder ? "文件夹片段顺序" : "文件名片段顺序"}>
        {values.map((part, index) => {
          const label = part.type === "separator"
            ? separators.find((item) => item.value === part.value)?.label ?? part.value
            : fieldLabels[part.value] ?? part.value;
          return (
            <div
              key={`${part.type}-${index}`}
              role="listitem"
              draggable
              className={`inline-flex items-center gap-1 rounded-control border px-2 py-1 text-[11px] ${
                part.type === "separator" ? "border-line bg-surface" : "border-accent/30 bg-accent-soft text-accent"
              } ${dragged === index ? "opacity-50" : ""} ${over === index ? "ring-2 ring-accent/30" : ""}`}
              onDragStart={(event) => {
                setDragged(index);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(index);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const from = dragged ?? Number(event.dataTransfer.getData("text/plain"));
                if (Number.isInteger(from)) move(from, index);
                setDragged(null);
                setOver(null);
              }}
              onDragEnd={() => {
                setDragged(null);
                setOver(null);
              }}
            >
              <GripVertical className="size-3 text-ink-muted" />
              <span>{label}</span>
              <button
                type="button"
                className="grid size-4 place-items-center rounded text-ink-muted hover:text-danger"
                aria-label={`删除${label}`}
                onClick={() => onChange(values.filter((_item, itemIndex) => itemIndex !== index))}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
      {values.length === 0 ? <p className="m-0 text-xs text-ink-muted">从下方添加元数据和分隔符。</p> : null}
      <div className="grid gap-3 rounded-control border border-line bg-surface-inset p-3">
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <strong className="text-xs">添加元数据</strong>
            <span className="text-[11px] text-ink-muted">每项最多添加一次</span>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
            {fields.map((field) => (
              <Button
                key={field}
                type="button"
                size="sm"
                variant="ghost"
                className="justify-start"
                disabled={added.has(field)}
                onClick={() => onChange([...values, { type: "field", value: field }])}
              >
                {added.has(field) ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                <span className="min-w-0 truncate">{fieldLabels[field]}</span>
                <span className="ml-auto font-mono text-[10px] text-ink-muted">{sample(field)}</span>
              </Button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <strong className="text-xs">添加分隔符</strong>
            <span className="text-[11px] text-ink-muted">可以重复添加</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {separators.map((separator) => (
              <Button
                key={separator.label}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onChange([...values, { type: "separator", value: separator.value }])}
              >
                <Plus className="size-3.5" />
                {separator.label}
              </Button>
            ))}
          </div>
        </div>
        {showEpisodePadding ? (
          <div>
            <strong className="mb-2 block text-xs">集数补零</strong>
            <div className="flex flex-wrap items-center gap-2">
              {[2, 3].map((padding) => (
                <Button
                  key={padding}
                  type="button"
                  size="sm"
                  variant={episodePadding === padding ? "primary" : "default"}
                  onClick={() => onEpisodePaddingChange(padding)}
                >
                  {padding} 位
                </Button>
              ))}
              {paddingFields.map((field) => {
                const active = episodePaddingFields.includes(field);
                return (
                  <Button
                    key={field}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    onClick={() =>
                      onEpisodePaddingFieldsChange(
                        active
                          ? episodePaddingFields.filter((item) => item !== field)
                          : [...episodePaddingFields, field]
                      )
                    }
                  >
                    {active ? <Check className="size-3.5" /> : null}
                    {fieldLabels[field]}
                  </Button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function buildPreview(parts: NamingPart[], padding: number, paddingFields: string[], movie: boolean, folder: boolean) {
  const values: Record<string, string> = {
    titleZh: "示例电影", titleEn: "Sample Movie", year: "2026", season: "S01",
    episodeE: "E01", episodeNumber: "01", episodeZh: "第 01 集", resolution: "1080p",
    source: "WEB-DL", videoCodec: "H264", audioCodec: "AAC", edition: "导演剪辑版",
    externalId: "tmdb-12345"
  };
  if (movie) {
    values.titleZh = "示例电影";
    values.titleEn = "Sample Movie";
  }
  if (folder) {
    values.titleZh = "示例剧集";
    values.titleEn = "Sample Show";
  }
  const pad = (value: string) => value.padStart(padding, "0");
  if (paddingFields.includes("episodeE")) values.episodeE = `E${pad("1")}`;
  if (paddingFields.includes("episodeNumber")) values.episodeNumber = pad("1");
  if (paddingFields.includes("episodeZh")) values.episodeZh = `第 ${pad("1")} 集`;
  return renderNamingTokens(parseNamingTokens(parts), values);
}

type NamingToken =
  | { kind: "literal"; text: string }
  | { kind: "field"; name: string }
  | { kind: "group"; open: string; close: string; children: NamingToken[] };

const bracketPairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

function appendNamingToken(tokens: NamingToken[], token: NamingToken) {
  const last = tokens[tokens.length - 1];
  if (token.kind === "literal" && last?.kind === "literal") {
    last.text += token.text;
    return;
  }
  tokens.push(token);
}

function parseNamingTokens(parts: NamingPart[]) {
  const root: NamingToken[] = [];
  const stack: Array<{ open: string; close: string; children: NamingToken[] }> = [];
  let literal = "";
  const current = () => (stack.length ? stack[stack.length - 1].children : root);
  const flush = () => {
    if (!literal) return;
    appendNamingToken(current(), { kind: "literal", text: literal });
    literal = "";
  };
  for (const part of parts) {
    if (part.type === "separator") {
      for (const char of part.value) {
        const close = bracketPairs[char];
        if (close) {
          flush();
          stack.push({ open: char, close, children: [] });
        } else if (stack.length && stack[stack.length - 1].close === char) {
          flush();
          const group = stack.pop()!;
          appendNamingToken(current(), {
            kind: "group", open: group.open, close: group.close, children: group.children
          });
        } else {
          literal += char;
        }
      }
      continue;
    }
    flush();
    appendNamingToken(current(), { kind: "field", name: part.value });
  }
  flush();
  while (stack.length) {
    const group = stack.pop()!;
    const parent = current();
    appendNamingToken(parent, { kind: "literal", text: group.open });
    for (const child of group.children) appendNamingToken(parent, child);
  }
  return root;
}

function renderNamingTokens(tokens: NamingToken[], values: Record<string, string>) {
  let output = "";
  let pendingSeparator = "";
  for (const token of tokens) {
    if (token.kind === "literal") {
      pendingSeparator = token.text;
      continue;
    }
    let value: string;
    if (token.kind === "field") {
      value = values[token.name] ?? "";
    } else {
      const inner = renderNamingTokens(token.children, values);
      value = inner ? `${token.open}${inner}${token.close}` : "";
    }
    if (value === "") continue;
    if (output) output += pendingSeparator;
    pendingSeparator = "";
    output += value;
  }
  return output;
}
