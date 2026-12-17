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
import { ErrorBox, Loading, PageHeader, StatCard, StatusBadge, SuccessBox, formatBytes } from "../ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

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
      <PageHeader
        title="媒体整理"
        description="逐个文件重命名、生成 STRM 或移除关联。"
        actions={
          <Button
            variant="primary"
            size="sm"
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
          </Button>
        }
      />
      <form className="mb-4 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface p-3" onSubmit={submit}>
        <Input
          className="min-w-[220px] flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="按标题、账号或路径过滤"
          aria-label="过滤文件"
        />
        <Button type="submit" size="sm">过滤</Button>
        {query ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery("");
              setPage(1);
              load("", 1);
            }}
          >
            清除
          </Button>
        ) : null}
      </form>
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      {summary ? (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="关联作品" value={summary.mediaCount} />
          <StatCard label="网盘文件" value={summary.fileCount} />
          <StatCard label="可用文件" value={summary.presentCount} />
          <StatCard label="可用容量" value={formatBytes(summary.presentBytes)} />
        </div>
      ) : null}
      {loading ? (
        <Loading />
      ) : files.length === 0 ? (
        <div className="flex min-h-44 flex-col items-start justify-center gap-2 rounded-panel border border-dashed border-line-strong bg-surface/60 p-6">
          <h2 className="m-0 text-base font-semibold">还没有关联的网盘文件</h2>
          <p className="m-0 text-[13px] text-ink-muted">完成一次巡检并入库视频后，文件会出现在这里。</p>
          <Button asChild size="sm" className="mt-2">
            <Link to="/library">查看媒体库</Link>
          </Button>
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>作品</TableHead>
                <TableHead>季/集</TableHead>
                <TableHead>账号</TableHead>
                <TableHead>路径</TableHead>
                <TableHead>大小</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {files.map((file) => (
                <TableRow key={file.id}>
                  <TableCell className="font-medium text-ink">{file.title}</TableCell>
                  <TableCell className="font-mono tabular-nums">
                    S{file.seasonNumber}E{file.episodeNumber}
                  </TableCell>
                  <TableCell>{file.accountName}</TableCell>
                  <TableCell className="max-w-[280px] break-all">{file.remotePath}</TableCell>
                  <TableCell className="font-mono tabular-nums">{formatBytes(file.size)}</TableCell>
                  <TableCell>
                    <StatusBadge status={file.state} />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => run(file.id, "organize")} disabled={busy !== ""}>
                        {busy === `organize-${file.id}` ? "整理中…" : "整理"}
                      </Button>
                      <Button size="sm" onClick={() => run(file.id, "strm")} disabled={busy !== ""}>
                        {busy === `strm-${file.id}` ? "生成中…" : "STRM"}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => run(file.id, "delete")} disabled={busy !== ""}>
                        移除
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4 flex items-center justify-end gap-2 text-xs text-ink-muted">
            <Button size="sm" disabled={page <= 1} onClick={() => load(query, page - 1)}>
              上一页
            </Button>
            <span className="font-mono tabular-nums">
              第 {page} / {totalPages} 页
            </span>
            <Button size="sm" disabled={page >= totalPages} onClick={() => load(query, page + 1)}>
              下一页
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
