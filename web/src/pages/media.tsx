import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  catalogEntry,
  deleteLibraryItem,
  libraryItem,
  libraryStep,
  metadataDetail,
  workOrganize,
  type CatalogEntry,
  type LibraryItem,
  type MetadataDetail
} from "../api";
import { ErrorBox, Loading, PageHeader, StatusBadge, SuccessBox, formatBytes, imageUrl } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function MediaPage() {
  const [params] = useSearchParams();
  const source = params.get("media_source") ?? "";
  const mediaType = (params.get("media_type") ?? "movie") as "movie" | "tv";
  const externalId = params.get("media_id") ?? "";
  const [detail, setDetail] = useState<MetadataDetail | null>(null);
  const [entry, setEntry] = useState<CatalogEntry | null>(null);
  const [library, setLibrary] = useState<LibraryItem | null>(null);
  const [libraryMissing, setLibraryMissing] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = async () => {
    if (!source || !externalId) {
      setError("页面地址无效。");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [detailValue, entryValue] = await Promise.all([
        metadataDetail(source, mediaType, externalId),
        catalogEntry(source, mediaType, externalId).catch(() => null)
      ]);
      setDetail(detailValue);
      setEntry(entryValue);
      try {
        const libraryValue = await libraryItem(source, mediaType, externalId);
        setLibrary(libraryValue);
        setLibraryMissing(false);
      } catch {
        setLibrary(null);
        setLibraryMissing(true);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, mediaType, externalId]);

  const runStep = async (step: string) => {
    setBusy(step);
    setError("");
    setMessage("");
    try {
      await libraryStep(source, mediaType, externalId, step);
      setMessage("整理完成");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setBusy("");
    }
  };

  const runWork = async () => {
    setBusy("work");
    try {
      await workOrganize(source, mediaType, externalId, ["scan", "cleanup", "dedupe", "rename"]);
      setMessage("作品整理完成");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setBusy("");
    }
  };

  if (loading) return <Loading />;
  if (!detail) return <ErrorBox message={error || "作品不存在。"} />;

  return (
    <section>
      <Link className="mb-2 inline-block text-xs text-ink-muted hover:text-ink" to="/library">
        ← 返回媒体库
      </Link>
      <PageHeader
        title={detail.title}
        description={`${detail.originalTitle}${detail.year ? ` · ${detail.year}` : ""}`}
        actions={
          <>
            <Button asChild size="sm">
              <Link to={`/subscription?media_source=${source}&media_type=${mediaType}&media_id=${externalId}`}>
                订阅管理
              </Link>
            </Button>
            {library ? (
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  if (!confirm("从媒体库移除此作品？")) return;
                  try {
                    await deleteLibraryItem(source, mediaType, externalId);
                    await load();
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : "移除失败");
                  }
                }}
              >
                移除入库
              </Button>
            ) : null}
          </>
        }
      />
      <ErrorBox message={error} />
      <SuccessBox message={message} />
      <Card className="mb-4 flex flex-col gap-5 p-5 sm:flex-row">
        {detail.posterPath ? (
          <img
            src={imageUrl(source, detail.posterPath, "w342")}
            alt={detail.title}
            className="h-[180px] w-[120px] shrink-0 rounded-panel object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1 space-y-3">
          <p>{detail.overview || "暂无简介。"}</p>
          <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-4 gap-y-2 text-[13px]">
            <dt>状态</dt>
            <dd>{detail.status || "-"}</dd>
            <dt>类型</dt>
            <dd>{detail.genres.map((genre) => genre.name).join(" / ") || "-"}</dd>
            <dt>语言</dt>
            <dd>{detail.originalLanguage ?? "-"}</dd>
            <dt>地区</dt>
            <dd>{detail.countries.join(" / ") || "-"}</dd>
            <dt>上映</dt>
            <dd>{detail.releaseDate ?? "-"}</dd>
            <dt>评分</dt>
            <dd>{detail.voteAverage ? detail.voteAverage.toFixed(1) : "-"}</dd>
            {detail.certifications.length ? (
              <>
                <dt>分级</dt>
                <dd>{detail.certifications.map((item) => `${item.country}:${item.rating}`).join(" / ")}</dd>
              </>
            ) : null}
          </dl>
          {entry ? (
            <p className="m-0 text-[13px] text-ink-muted">
              订阅：{entry.subscriptionStatus ? <StatusBadge status={entry.subscriptionStatus} /> : "无"} ·{" "}
              {entry.inLibrary ? "已入库" : "未入库"}
            </p>
          ) : null}
        </div>
      </Card>
      {detail.credits?.cast?.length ? (
        <Card className="mb-4 p-4">
          <h2 className="mb-3 mt-0 text-[15px] font-semibold">演员</h2>
          <div className="flex flex-wrap gap-2">
            {detail.credits.cast.slice(0, 12).map((person) => (
              <span className="rounded-[4px] border border-line bg-surface-hover px-2 py-1 text-xs text-ink-secondary" key={`${person.id}-${person.name}`}>
                {person.name}
                {person.role ? ` · ${person.role}` : ""}
              </span>
            ))}
          </div>
        </Card>
      ) : null}
      <Card className="p-4">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <h2 className="m-0 text-[15px] font-semibold">媒体库</h2>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={runWork} disabled={busy !== ""}>
              {busy === "work" ? "整理中…" : "一键整理"}
            </Button>
            {["scan", "cleanup", "dedupe", "rename"].map((step) => (
              <Button size="sm" key={step} onClick={() => runStep(step)} disabled={busy !== ""}>
                {busy === step ? "执行中…" : stepLabel(step)}
              </Button>
            ))}
          </div>
        </div>
        {libraryMissing || !library ? (
          <p className="m-0 text-[13px] text-ink-muted">尚未入库。完成巡检转存后会自动出现在这里。</p>
        ) : (
          <>
            <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="文件" value={String(library.fileCount)} />
              <Stat label="集数" value={String(library.episodeCount)} />
              <Stat label="容量" value={formatBytes(library.totalBytes)} />
              <Stat label="目录" value={library.directoryPath || "未分类"} />
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>季/集</TableHead>
                  <TableHead>账号</TableHead>
                  <TableHead>路径</TableHead>
                  <TableHead>大小</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>STRM</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                  {library.files.map((file) => (
                    <TableRow key={file.id}>
                      <TableCell>
                        S{file.seasonNumber}E{file.episodeNumber}
                      </TableCell>
                      <TableCell>{file.accountName}</TableCell>
                      <TableCell className="max-w-[300px] break-all">{file.remotePath}</TableCell>
                      <TableCell>{formatBytes(file.size)}</TableCell>
                      <TableCell>
                        <StatusBadge status={file.state} />
                      </TableCell>
                      <TableCell>
                        {file.strmState === "generated" ? (
                          <span className="text-ink-muted" title={file.strmPath ?? ""}>
                            已生成
                          </span>
                        ) : (
                          <span className="text-ink-muted">{file.strmState || "-"}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </>
        )}
      </Card>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="text-xs text-ink-muted">{label}</span>
      <strong className="font-mono text-[15px] tabular-nums">{value}</strong>
    </div>
  );
}

function stepLabel(step: string) {
  return step === "scan"
    ? "扫描"
    : step === "cleanup"
      ? "清理"
      : step === "dedupe"
        ? "去重"
        : "重命名";
}
