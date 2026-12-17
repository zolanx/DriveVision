import { useEffect, useState } from "react";
import {
  inspectionDetail,
  listInspections,
  triggerInspection,
  type InspectionRun
} from "../api";
import { ErrorBox, Loading, StatusBadge, formatDate } from "../ui";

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
      <header className="page-header">
        <div>
          <h1>巡检</h1>
          <p className="muted">按订阅检查分享链接、转存缺失集数。</p>
        </div>
        <button
          className="primary"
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
        </button>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {loading ? (
        <Loading />
      ) : runs.length === 0 ? (
        <div className="card empty">
          <h2>还没有巡检记录</h2>
          <p className="muted">触发一次手动巡检，或等待定时任务。</p>
        </div>
      ) : (
        <div className="stack">
          {runs.map((run) => (
            <article className="card" key={run.id}>
              <div className="section-head">
                <div>
                  <h2>
                    巡检 #{run.id} <StatusBadge status={run.status} />
                  </h2>
                  <p className="muted">
                    {run.trigger} · {run.scope} · {formatDate(run.createdAt)}
                  </p>
                </div>
                <button onClick={() => open(run.id)}>查看任务</button>
              </div>
              <div className="grid grid-4">
                <Stat label="任务" value={run.taskCount} />
                <Stat label="成功" value={run.succeededCount} />
                <Stat label="失败" value={run.failedCount} />
                <Stat label="重试" value={run.retryCount} />
              </div>
              {selected === run.id ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>作品</th>
                        <th>季</th>
                        <th>状态</th>
                        <th>尝试</th>
                        <th>错误</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tasks.map((task, index) => (
                        <tr key={String(task.id ?? index)}>
                          <td>{String(task.title ?? "-")}</td>
                          <td>{String(task.seasonNumber ?? "-")}</td>
                          <td>
                            <StatusBadge status={String(task.status ?? "")} />
                          </td>
                          <td>{String(task.attempts ?? 0)}</td>
                          <td className="path-cell">{String(task.errorMessage ?? "-")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
