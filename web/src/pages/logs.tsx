import { useEffect, useState } from "react";
import { listLogs } from "../api";
import { ErrorBox, Loading, formatDate } from "../ui";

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
      <header className="page-header">
        <div>
          <h1>日志</h1>
          <p className="muted">系统审计和插件操作记录。</p>
        </div>
        <button onClick={load}>刷新</button>
      </header>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div className="card empty">
          <h2>暂无日志</h2>
        </div>
      ) : (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>来源</th>
                <th>对象</th>
                <th>动作</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.source}-${row.id}`}>
                  <td>{formatDate(row.createdAt)}</td>
                  <td>{row.source}</td>
                  <td>
                    {row.entityType} {row.entityId}
                  </td>
                  <td>{row.action}</td>
                  <td className="path-cell">{row.detail || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
