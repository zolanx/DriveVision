import { useState } from "react";
import { Search } from "lucide-react";
import { searchMetadata, type MetadataSummary } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { protocolLabels, type OfflineMode, type OfflineParsedItem } from "@/lib/offline";
import { formatBytes } from "@/ui";

export interface OfflineRow extends OfflineParsedItem {
  line: number;
  selected: boolean;
  work?: MetadataSummary;
}

export function OfflineRowEditor({ row, mode, onChange }: {
  row: OfflineRow;
  mode: OfflineMode;
  onChange: (changes: Partial<OfflineRow>) => void;
}) {
  const [matching, setMatching] = useState(false);
  const label = `第 ${row.line} 行`;
  return (
    <div className="space-y-2 rounded-control border border-line p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-ink-secondary">
        <Checkbox aria-label={`选择${label}`} checked={row.selected}
          onCheckedChange={checked => onChange({ selected: checked === true })} />
        <span>{label}</span>
        <span className="rounded bg-surface-hover px-1.5 py-0.5">{protocolLabels[row.protocol]}</span>
        <span>{row.size > 0 ? formatBytes(row.size) : "大小未知"}</span>
        {mode === "library" && (
          <Button size="sm" variant="link" className="ml-auto h-auto max-w-[50%] p-0"
            aria-label={label + "匹配作品"} aria-expanded={matching} onClick={() => setMatching(!matching)}>
            <span className="truncate">{row.work ? row.work.title : "匹配作品"}</span>
          </Button>
        )}
        {mode === "library" && row.work && (
          <Button size="sm" variant="ghost" className="h-auto p-0" onClick={() => onChange({ work: undefined })}>
            恢复自动匹配
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Input className="h-8 min-w-28 flex-1" aria-label={label + "文件名"} value={row.name}
          placeholder="文件名未知，下载后识别" onChange={event => onChange({ name: event.target.value })} />
        {mode === "library" && row.work?.mediaType !== "movie" && (
          <div className="flex items-center gap-1">
            <Input className="h-8 w-16 px-2" type="number" min={0} aria-label={label + "季数"}
              value={row.seasonNumber ?? ""} onChange={event =>
                onChange({ seasonNumber: event.target.value ? event.target.valueAsNumber : undefined })} />
            季
            <Input className="h-8 w-16 px-2" type="number" min={1} aria-label={label + "集数"}
              value={row.episodeNumber ?? ""} onChange={event =>
                onChange({ episodeNumber: event.target.value ? event.target.valueAsNumber : undefined })} />
            集
          </div>
        )}
      </div>
      {mode === "library" && matching && (
        <WorkSearch onSelect={work => {
          onChange({ work });
          setMatching(false);
        }} />
      )}
    </div>
  );
}

function WorkSearch({ onSelect }: { onSelect: (work: MetadataSummary) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MetadataSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState("");

  async function search() {
    if (!query.trim() || searching) return;
    setSearching(true);
    setMessage("");
    setResults([]);
    try {
      const { items } = await searchMetadata(query.trim(), "tmdb");
      setResults(items);
      if (!items.length) setMessage("未找到作品，请更换关键词。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "搜索失败，请重试。");
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input aria-label="搜索 TMDB 作品" placeholder="输入作品名称" value={query} disabled={searching}
          onChange={event => {
            setQuery(event.target.value);
            setResults([]);
            setMessage("");
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void search();
            }
          }} />
        <Button disabled={searching || !query.trim()} onClick={search}>
          <Search />{searching ? "搜索中…" : "搜索作品"}
        </Button>
      </div>
      {message && <div role="status" className="text-ink-secondary">{message}</div>}
      <div className="max-h-40 overflow-y-auto">
        {results.map(item => (
          <button key={item.mediaType + item.externalId} type="button"
            className="block w-full rounded-control p-2 text-left hover:bg-surface-hover"
            onClick={() => onSelect(item)}>
            {item.title} · {item.year ?? "年份未知"} · {item.mediaType === "tv" ? "剧集" : "电影"}
          </button>
        ))}
      </div>
    </div>
  );
}
