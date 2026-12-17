import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { listLogs } from "../api";
import { ErrorBox, Loading, PageHeader, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type LogRow = Awaited<ReturnType<typeof listLogs>>[number];

export default function LogsPage() {
  const [rows, setRows] = useState<LogRow[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    listLogs()
      .then(setRows)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  return (
    <section>
      <PageHeader
        title="日志"
        description="系统审计和插件操作记录。"
        actions={
          <Button size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? "spinner" : ""} />
            刷新
          </Button>
        }
      />
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div className="flex min-h-40 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
          暂无日志
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>时间</TableHead>
              <TableHead>来源</TableHead>
              <TableHead>对象</TableHead>
              <TableHead>动作</TableHead>
              <TableHead>详情</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={`${row.source}-${row.id}`}>
                <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums">
                  {formatDate(row.createdAt)}
                </TableCell>
                <TableCell>{row.source}</TableCell>
                <TableCell>
                  {row.entityType} {row.entityId}
                </TableCell>
                <TableCell>{row.action}</TableCell>
                <TableCell className="max-w-[380px] break-all">{row.detail || "-"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
