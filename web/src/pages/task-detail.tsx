import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { stopTask, taskDetail } from "../api";
import { ErrorBox, Loading, StatusBadge, formatDate } from "../ui";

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

  const inspectionTasks = Array.isArray(detail.inspectionTasks) ? (detail.inspectionTasks as Array<Record<string, unknown>>) : [];
  const stats = (detail.stats ?? {}) as Record<string, unknown>;
  const steps = Array.isArray(detail.steps) ? (detail.steps as string[]) : [];
  const errors = Array.isArray(detail.errors) ? (detail.errors as string[]) : [];

  return (
    <section>
      <header className="page-header">
        <div>
          <Link className="muted" to="/tasks">
            ← 返回任务
          </Link>
          <h1>
            {String(detail.title ?? "任务")} <StatusBadge status={String(detail.status ?? "")} />
          </h1>
          <p className="muted">
            {kind} #{id} · {formatDate(String(detail.createdAt ?? ""))}
          </p>
        </div>
        {detail.status === "running" ? (
          <button
            className="danger"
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
          </button>
        ) : null}
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      <div className="grid grid-4">
        <Stat label="状态" value={String(detail.status ?? "-")} />
        <Stat label="开始" value={formatDate(String(detail.startedAt ?? ""))} />
        <Stat label="结束" value={formatDate(String(detail.finishedAt ?? ""))} />
        <Stat label="失败数" value={String(detail.failedCount ?? 0)} />
      </div>
      {steps.length ? (
        <div className="card">
          <h2>步骤</h2>
          <div className="chip-row">
            {steps.map((step) => (
              <span className="chip" key={step}>
                {step}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {Object.keys(stats).length ? (
        <div className="card">
          <h2>统计</h2>
          <dl className="kv">
            {Object.entries(stats).map(([key, value]) => (
              <div className="kv-row" key={key}>
                <dt>{key}</dt>
                <dd>{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {errors.length ? (
        <div className="card">
          <h2>错误</h2>
          <ul className="plain-list">
            {errors.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {inspectionTasks.length ? (
        <div className="card">
          <h2>巡检任务</h2>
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
                {inspectionTasks.map((task, index) => (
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
        </div>
      ) : null}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card stat">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
