import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  deleteMediaFile,
  listMediaOrganize,
  rebuildStrm,
  regenerateStrm,
  reorganizeMediaFile,
  type MediaFile
} from "../api";
import { ErrorBox, Loading, StatusBadge, formatBytes } from "../ui";

interface Summary {
  mediaCount: number;
  fileCount: number;
  presentCount: number;
  missingCount: number;
  presentBytes: number;
}

export default function MediaOrganizePage() {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = (search = query, targetPage = page) => {
    setLoading(true);
    setError("");
    listMediaOrganize(search, targetPage)
      .then((result) => {
        setFiles(result.files ?? []);
        setSummary(result.summary);
        setPage(result.page);
        setTotalPages(result.totalPages);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load("", 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    load(query, 1);
  };

  const run = async (id: number, action: "organize" | "strm" | "delete") => {
    setBusy(`${action}-${id}`);
    setError("");
    setMessage("");
    try {
      if (action === "organize") await reorganizeMediaFile(id);
      if (action === "strm") await regenerateStrm(id);
      if (action === "delete") {
        if (!confirm("从媒体库移除这个文件？")) return;
        await deleteMediaFile(id);
      }
      setMessage("操作完成");
      load(query, page);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setBusy("");
    }
  };

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>媒体整理</h1>
          <p className="muted">逐个文件重命名、生成 STRM 或移除关联。</p>
        </div>
        <button
          className="primary"
          onClick={async () => {
            setBusy("rebuild");
            try {
              await rebuildStrm();
              setMessage("STRM 重建完成");
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : "重建失败");
            } finally {
              setBusy("");
            }
          }}
          disabled={busy !== ""}
        >
          {busy === "rebuild" ? "重建中…" : "重建全部 STRM"}
        </button>
      </header>
      <form className="toolbar card" onSubmit={submit}>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="按标题、账号或路径过滤"
        />
        <button type="submit">过滤</button>
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setPage(1);
              load("", 1);
            }}
          >
            清除
          </button>
        ) : null}
      </form>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      {summary ? (
        <div className="grid grid-4">
          <Stat label="关联作品" value={String(summary.mediaCount)} />
          <Stat label="网盘文件" value={String(summary.fileCount)} />
          <Stat label="可用文件" value={String(summary.presentCount)} />
          <Stat label="可用容量" value={formatBytes(summary.presentBytes)} />
        </div>
      ) : null}
      {loading ? (
        <Loading />
      ) : files.length === 0 ? (
        <div className="card empty">
          <h2>还没有关联的网盘文件</h2>
          <p className="muted">完成一次巡检并入库视频后，文件会出现在这里。</p>
          <Link className="button" to="/library">
            查看媒体库
          </Link>
        </div>
      ) : (
        <>
          <div className="table-wrap card">
            <table>
              <thead>
                <tr>
                  <th>作品</th>
                  <th>季/集</th>
                  <th>账号</th>
                  <th>路径</th>
                  <th>大小</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.id}>
                    <td>{file.title}</td>
                    <td>
                      S{file.seasonNumber}E{file.episodeNumber}
                    </td>
                    <td>{file.accountName}</td>
                    <td className="path-cell">{file.remotePath}</td>
                    <td>{formatBytes(file.size)}</td>
                    <td>
                      <StatusBadge status={file.state} />
                    </td>
                    <td>
                      <div className="actions">
                        <button onClick={() => run(file.id, "organize")} disabled={busy !== ""}>
                          {busy === `organize-${file.id}` ? "整理中…" : "整理"}
                        </button>
                        <button onClick={() => run(file.id, "strm")} disabled={busy !== ""}>
                          {busy === `strm-${file.id}` ? "生成中…" : "STRM"}
                        </button>
                        <button className="danger" onClick={() => run(file.id, "delete")} disabled={busy !== ""}>
                          移除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <button disabled={page <= 1} onClick={() => load(query, page - 1)}>
              上一页
            </button>
            <span>
              第 {page} / {totalPages} 页
            </span>
            <button disabled={page >= totalPages} onClick={() => load(query, page + 1)}>
              下一页
            </button>
          </div>
        </>
      )}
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
