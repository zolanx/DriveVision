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
import { ErrorBox, Loading, StatusBadge, formatBytes, imageUrl } from "../ui";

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
      <header className="page-header">
        <div>
          <Link className="muted" to="/library">
            ← 返回媒体库
          </Link>
          <h1>{detail.title}</h1>
          <p className="muted">
            {detail.originalTitle}
            {detail.year ? ` · ${detail.year}` : ""}
          </p>
        </div>
        <div className="actions">
          <Link
            className="button"
            to={`/subscription?media_source=${source}&media_type=${mediaType}&media_id=${externalId}`}
          >
            订阅管理
          </Link>
          {library ? (
            <button
              className="danger"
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
            </button>
          ) : null}
        </div>
      </header>
      <ErrorBox message={error} />
      {message ? <div className="success">{message}</div> : null}
      <div className="detail-hero card">
        {detail.posterPath ? <img src={imageUrl(source, detail.posterPath, "w342")} alt={detail.title} /> : null}
        <div className="detail-body">
          <p>{detail.overview || "暂无简介。"}</p>
          <dl className="kv">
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
            <p className="muted">
              订阅：{entry.subscriptionStatus ? <StatusBadge status={entry.subscriptionStatus} /> : "无"} ·{" "}
              {entry.inLibrary ? "已入库" : "未入库"}
            </p>
          ) : null}
        </div>
      </div>
      {detail.credits?.cast?.length ? (
        <div className="card">
          <h2>演员</h2>
          <div className="chip-row">
            {detail.credits.cast.slice(0, 12).map((person) => (
              <span className="chip" key={`${person.id}-${person.name}`}>
                {person.name}
                {person.role ? ` · ${person.role}` : ""}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div className="card">
        <div className="section-head">
          <h2>媒体库</h2>
          <div className="actions">
            <button onClick={runWork} disabled={busy !== ""}>
              {busy === "work" ? "整理中…" : "一键整理"}
            </button>
            {["scan", "cleanup", "dedupe", "rename"].map((step) => (
              <button key={step} onClick={() => runStep(step)} disabled={busy !== ""}>
                {busy === step ? "执行中…" : stepLabel(step)}
              </button>
            ))}
          </div>
        </div>
        {libraryMissing || !library ? (
          <p className="muted">尚未入库。完成巡检转存后会自动出现在这里。</p>
        ) : (
          <>
            <div className="grid grid-4">
              <Stat label="文件" value={String(library.fileCount)} />
              <Stat label="集数" value={String(library.episodeCount)} />
              <Stat label="容量" value={formatBytes(library.totalBytes)} />
              <Stat label="目录" value={library.directoryPath || "未分类"} />
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>季/集</th>
                    <th>账号</th>
                    <th>路径</th>
                    <th>大小</th>
                    <th>状态</th>
                    <th>STRM</th>
                  </tr>
                </thead>
                <tbody>
                  {library.files.map((file) => (
                    <tr key={file.id}>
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
                        {file.strmState === "generated" ? (
                          <span className="muted" title={file.strmPath ?? ""}>
                            已生成
                          </span>
                        ) : (
                          <span className="muted">{file.strmState || "-"}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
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
