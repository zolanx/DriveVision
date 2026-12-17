import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listTasks, type TaskItem } from "../api";
import { ErrorBox, Loading, StatusBadge, formatDate } from "../ui";

const KINDS = [
  { value: "", label: "全部" },
  { value: "inspection", label: "巡检" },
  { value: "organize", label: "整理" },
  { value: "reconcile", label: "对账" },
  { value: "scan", label: "扫描" },
  { value: "cleanup", label: "清理" },
  { value: "dedupe", label: "去重" },
  { value: "rename", label: "重命名" },
  { value: "work", label: "作品整理" }
];

export default function TasksPage() {
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [items, setItems] = useState<TaskItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    listTasks(kind, status)
      .then((result) => setItems(result.items ?? []))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [kind, status]);

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>任务</h1>
          <p className="muted">巡检、整理和对账任务。</p>
        </div>
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          <option value="running">运行中</option>
          <option value="succeeded">已完成</option>
          <option value="partial">部分完成</option>
          <option value="failed">失败</option>
          <option value="cancelled">已取消</option>
        </select>
      </header>
      <div className="chip-row">
        {KINDS.map((item) => (
          <button
            key={item.value}
            className={`chip${kind === item.value ? " active" : ""}`}
            onClick={() => setKind(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <ErrorBox message={error} />
      {loading ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="card empty">
          <h2>没有任务</h2>
          <p className="muted">触发巡检或整理后，任务会出现在这里。</p>
        </div>
      ) : (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr>
                <th>任务</th>
                <th>类型</th>
                <th>状态</th>
                <th>进度</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={`${item.kind}-${item.id}`}>
                  <td>
                    <Link to={`/tasks/${item.kind}/${item.id}`}>
                      #{item.id} {item.title}
                    </Link>
                  </td>
                  <td>{kindLabel(item.kind)}</td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                  <td>{resultText(item)}</td>
                  <td>{formatDate(item.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function kindLabel(kind: string) {
  return KINDS.find((item) => item.value === kind)?.label ?? kind;
}

function resultText(item: TaskItem) {
  if (item.kind === "inspection") {
    return `${item.succeededCount}/${item.taskCount} 成功 · ${item.failedCount} 失败`;
  }
  if (item.kind === "organize" || item.kind === "reconcile") {
    return `${item.foldersScanned} 个目录 · ${item.renamedVideos} 个重命名`;
  }
  return item.failedCount ? `${item.failedCount} 个错误` : "完成";
}
