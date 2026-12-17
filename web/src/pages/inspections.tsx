import { useEffect, useState } from "react";
import { inspectionDetail, listInspections, triggerInspection, type InspectionRun } from "../api";
import { ErrorBox, Loading, PageHeader, StatusBadge, SuccessBox, formatDate } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function InspectionsPage() {
  const [runs, setRuns] = useState<InspectionRun[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);

  const load = () => {
    setLoading(true);
    listInspections()
      .then(setRuns)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const open = async (id: number) => {
    setSelected(id);
    try {
      const detail = await inspectionDetail(id);
      setTasks(detail.tasks ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "读取巡检失败");
    }
  };

  return (
    <section>
      <PageHeader
        title="巡检"
        description="按订阅检查分享链接、转存缺失集数。"
        actions={
          <Button
            variant="primary"
            size="sm"
            disabled={triggering}
            onClick={async () => {
              setTriggering(true);
              setError("");
              setMessage("");
              try {
                await triggerInspection();
                setMessage("巡检已开始");
                load();
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "触发失败");
              } finally {
                setTriggering(false);
              }
            }}
          >
            {triggering ? "触发中…" : "立即巡检"}
          </Button>
        }
      />
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      {loading ? (
        <Loading />
      ) : runs.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">还没有巡检记录</h2>
          <p className="m-0 text-[13px] text-ink-muted">触发一次手动巡检，或等待定时任务。</p>
        </div>
      ) : (
        <div className="space-y-4">
          {runs.map((run) => (
            <Card className="p-4" key={run.id}>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold">
                    巡检 #{run.id} <StatusBadge status={run.status} />
                  </h2>
                  <p className="mb-0 mt-1 text-xs text-ink-muted">
                    {run.trigger} · {run.scope} · {formatDate(run.createdAt)}
                  </p>
                </div>
                <Button size="sm" onClick={() => open(run.id)}>
                  查看任务
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="任务" value={run.taskCount} />
                <Stat label="成功" value={run.succeededCount} />
                <Stat label="失败" value={run.failedCount} />
                <Stat label="重试" value={run.retryCount} />
              </div>
              {selected === run.id ? (
                <div className="mt-4">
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
                      {tasks.map((task, index) => (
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
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-xs text-ink-muted">{label}</div>
      <div className="mt-1 font-mono text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}
