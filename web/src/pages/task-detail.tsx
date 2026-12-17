import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { stopTask, taskDetail } from "../api";
import { ErrorBox, Loading, PageHeader, StatCard, StatusBadge, SuccessBox, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function TaskDetailPage() {
  const { kind = "", id = "" } = useParams();
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    taskDetail(kind, Number(id))
      .then(setDetail)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [kind, id]);

  if (loading) return <Loading />;
  if (!detail) return <ErrorBox message={error || "任务不存在。"} />;

  const inspectionTasks = Array.isArray(detail.inspectionTasks)
    ? (detail.inspectionTasks as Array<Record<string, unknown>>)
    : [];
  const stats = (detail.stats ?? {}) as Record<string, unknown>;
  const steps = Array.isArray(detail.steps) ? (detail.steps as string[]) : [];
  const errors = Array.isArray(detail.errors) ? (detail.errors as string[]) : [];

  return (
    <section>
      <Link className="mb-2 inline-block text-xs text-ink-muted hover:text-ink" to="/tasks">
        ← 返回任务
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {String(detail.title ?? "任务")}
            <StatusBadge status={String(detail.status ?? "")} />
          </span>
        }
        description={`${kind} #${id} · ${formatDate(String(detail.createdAt ?? ""))}`}
        actions={
          detail.status === "running" ? (
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                try {
                  await stopTask(kind, Number(id));
                  setMessage("已停止");
                  load();
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "停止失败");
                }
              }}
            >
              停止任务
            </Button>
          ) : null
        }
      />
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="状态" value={String(detail.status ?? "-")} />
        <StatCard label="开始" value={formatDate(String(detail.startedAt ?? ""))} />
        <StatCard label="结束" value={formatDate(String(detail.finishedAt ?? ""))} />
        <StatCard label="失败数" value={String(detail.failedCount ?? 0)} />
      </div>
      {steps.length ? (
        <Card className="mb-4 p-4">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">步骤</h2>
          <div className="flex flex-wrap gap-1.5">
            {steps.map((step) => (
              <span className="rounded-[4px] border border-line bg-surface-hover px-2 py-1 text-xs" key={step}>
                {step}
              </span>
            ))}
          </div>
        </Card>
      ) : null}
      {Object.keys(stats).length ? (
        <Card className="mb-4 p-4">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">统计</h2>
          <dl className="m-0 divide-y divide-line">
            {Object.entries(stats).map(([key, value]) => (
              <div className="grid grid-cols-[140px_1fr] gap-3 py-2 text-[13px]" key={key}>
                <dt className="text-ink-muted">{key}</dt>
                <dd className="m-0 break-all">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ) : null}
      {errors.length ? (
        <Card className="mb-4 p-4">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">错误</h2>
          <ul className="m-0 list-disc space-y-1 pl-5 text-[13px] text-danger">
            {errors.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </Card>
      ) : null}
      {inspectionTasks.length ? (
        <Card className="p-4">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">巡检任务</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>作品</TableHead>
                <TableHead>季</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>尝试</TableHead>
                <TableHead>错误</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inspectionTasks.map((task, index) => (
                <TableRow key={String(task.id ?? index)}>
                  <TableCell className="font-medium text-ink">{String(task.title ?? "-")}</TableCell>
                  <TableCell>{String(task.seasonNumber ?? "-")}</TableCell>
                  <TableCell>
                    <StatusBadge status={String(task.status ?? "")} />
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">{String(task.attempts ?? 0)}</TableCell>
                  <TableCell className="max-w-[320px] break-all">{String(task.errorMessage ?? "-")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </section>
  );
}
