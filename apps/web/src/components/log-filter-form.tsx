"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  LOG_LEVELS,
  logLevelLabel,
  logScopeLabel,
  type LogLevel
} from "@/lib/task-format";
import { SelectMenu } from "@/components/select-menu";

export function LogFilterForm({
  selectedLevel,
  selectedScope,
  scopes,
  initialSearchText
}: {
  selectedLevel: LogLevel | null;
  selectedScope: string | null;
  scopes: Array<{ scope: string; count: number }>;
  initialSearchText: string;
}) {
  const router = useRouter();
  const [level, setLevel] = useState<LogLevel | "">(selectedLevel ?? "");
  const [scope, setScope] = useState(selectedScope ?? "");
  const [searchText, setSearchText] = useState(initialSearchText);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (level) {
      params.set("level", level);
    }
    if (scope) {
      params.set("scope", scope);
    }
    const keyword = searchText.trim();
    if (keyword) {
      params.set("q", keyword);
    }
    const queryString = params.toString();
    router.push(queryString ? `/logs?${queryString}` : "/logs");
  }

  return (
    <form className="log-filter-form" onSubmit={submit}>
      <div className="log-filter-field">
        <span>级别</span>
        <SelectMenu
          value={level || "all"}
          onValueChange={(value) =>
            setLevel(value === "all" ? "" : (value as LogLevel))
          }
          ariaLabel="日志级别"
          options={[
            { value: "all", label: "全部级别" },
            ...LOG_LEVELS.map((item) => ({
              value: item,
              label: logLevelLabel(item)
            }))
          ]}
        />
      </div>
      <div className="log-filter-field">
        <span>来源</span>
        <SelectMenu
          value={scope || "all"}
          onValueChange={(value) => setScope(value === "all" ? "" : value)}
          ariaLabel="日志来源"
          options={[
            { value: "all", label: "全部来源" },
            ...scopes.map((item) => ({
              value: item.scope,
              label: `${logScopeLabel(item.scope)}（${item.count}）`
            }))
          ]}
        />
      </div>
      <label className="log-search-field">
        <span>内容</span>
        <input
          type="search"
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder="搜索日志内容"
        />
      </label>
      <button className="button-secondary" type="submit">
        筛选
      </button>
      <Link className="button-ghost" href="/logs">
        重置
      </Link>
      <Link className="button-secondary" href="/tasks">
        查看任务
      </Link>
    </form>
  );
}
