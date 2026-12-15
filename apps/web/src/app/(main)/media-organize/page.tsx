import Link from "next/link";
import { Files, FolderCog, Search } from "lucide-react";
import { cloudClientLabel } from "@drivevision/core";
import { formatBytes, formatDateTime } from "@/lib/format";
import {
  listMediaOrganizationFiles,
  type MediaFileState,
  type MediaFileStrmState,
  type MediaOrganizationSummary
} from "@/lib/media-organize.server";
import { libraryDetailHref } from "@/lib/media-routes";
import { EmptyState } from "@/components/empty-state";
import { MediaFileActions } from "@/components/media-file-actions";
import { Pagination } from "@/components/pagination";

export const metadata = { title: "媒体整理" };

const PAGE_SIZE = 20;
const EMPTY_SUMMARY: MediaOrganizationSummary = {
  mediaCount: 0,
  fileCount: 0,
  presentCount: 0,
  missingCount: 0,
  presentBytes: 0
};

export default async function MediaOrganizePage({
  searchParams
}: {
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>;
}) {
  const params = await searchParams;
  const query = parseSearch(params.q);
  const requestedPage = parsePage(params.page);
  let result = {
    files: [] as Awaited<ReturnType<typeof listMediaOrganizationFiles>>["files"],
    summary: EMPTY_SUMMARY,
    page: 1,
    totalPages: 1
  };
  let loadError = "";

  try {
    result = await listMediaOrganizationFiles({
      search: query,
      page: requestedPage,
      pageSize: PAGE_SIZE
    });
  } catch {
    loadError = "媒体整理数据暂时无法加载，请确认数据库连接正常。";
  }

  return (
    <>
      <form action="/media-organize" className="toolbar">
        <div className="search-bar">
          <Search size={17} className="tertiary" />
          <input
            name="q"
            defaultValue={query}
            maxLength={100}
            placeholder="按标题、网盘账号或路径过滤"
            aria-label="过滤媒体整理文件"
          />
          <button className="button-secondary" type="submit">
            过滤
          </button>
        </div>
        {query ? (
          <Link href="/media-organize" className="button-ghost">
            清除过滤
          </Link>
        ) : null}
      </form>

      {loadError ? (
        <div className="error-box page-alert">{loadError}</div>
      ) : result.summary.fileCount === 0 ? (
        <EmptyState
          icon={<FolderCog size={25} />}
          title={query ? "没有匹配的网盘文件" : "还没有关联的网盘文件"}
          description={
            query
              ? "换一个标题、网盘账号或路径关键词。"
              : "完成一次巡检并入库视频后，媒体库关联的网盘文件会出现在这里。"
          }
          action={
            query ? (
              <Link href="/media-organize" className="button-secondary">
                清除过滤
              </Link>
            ) : (
              <Link href="/library" className="button">
                查看媒体库
              </Link>
            )
          }
        />
      ) : (
        <>
          <div className="stat-grid">
            <Stat label="关联作品" value={result.summary.mediaCount} />
            <Stat label="网盘文件" value={result.summary.fileCount} />
            <Stat label="可用文件" value={result.summary.presentCount} />
            <Stat label="可用容量" value={formatBytes(result.summary.presentBytes)} />
          </div>

          <div className="task-page-meta">
            <span>
              <Files size={14} />
              {query ? `匹配 ${result.summary.fileCount} 个文件` : `共 ${result.summary.fileCount} 个文件`}
              {result.summary.missingCount > 0
                ? ` · ${result.summary.missingCount} 个文件缺失`
                : ""}
            </span>
            {result.totalPages > 1 ? (
              <span>
                第 {result.page} / {result.totalPages} 页
              </span>
            ) : null}
          </div>

          <div className="table-like media-file-table">
            <div className="table-row header">
              <span>标题</span>
              <span>网盘</span>
              <span>路径</span>
              <span>大小</span>
              <span>状态</span>
              <span>STRM</span>
              <span>操作</span>
            </div>
            {result.files.map((file) => {
              const state = fileStateMeta(file.state);
              const strmState = strmStateMeta(file.strmState);
              const displayTitle =
                file.mediaType === "movie"
                  ? file.title
                  : `${file.title} ${formatEpisode(
                      file.mediaType,
                      file.seasonNumber,
                      file.episodeNumber
                    )}`;
              return (
                <div className="table-row media-file-row" key={file.id}>
                  <div className="media-file-cell">
                    <Link
                      href={libraryDetailHref({
                        metadataSource: file.metadataSource,
                        mediaType: file.mediaType,
                        externalId: file.externalId
                      })}
                      className="list-row-title media-file-title"
                    >
                      {displayTitle}
                    </Link>
                    <div className="media-file-sub" title={file.categoryPath}>
                      {file.category}
                    </div>
                  </div>
                  <div className="media-file-cell">
                    <div className="media-file-account">{file.accountName}</div>
                    <div className="media-file-sub">
                      {cloudClientLabel(file.cloudClientId)}
                    </div>
                  </div>
                  <div className="media-file-path mono" title={file.remotePath}>
                    {file.remotePath}
                  </div>
                  <div className="media-file-size mono">{formatBytes(file.size)}</div>
                  <div className="media-file-state">
                    <span className={`badge ${state.className}`}>{state.label}</span>
                    <span className="media-file-time">
                      {formatDateTime(file.updatedAt)}
                    </span>
                  </div>
                  <div
                    className="media-file-strm"
                    title={file.strmPath ?? file.strmError ?? undefined}
                  >
                    <span className={`badge ${strmState.className}`}>
                      {strmState.label}
                    </span>
                    {file.strmState === "generated" && file.strmGeneratedAt ? (
                      <span className="media-file-time">
                        {formatDateTime(file.strmGeneratedAt)}
                      </span>
                    ) : file.strmState === "failed" && file.strmError ? (
                      <span className="media-file-time">{file.strmError}</span>
                    ) : null}
                  </div>
                  <div className="media-file-actions">
                    <MediaFileActions
                      fileId={file.id}
                      title={displayTitle}
                      canOrganize={file.state === "present"}
                      canGenerateStrm={
                        file.state === "present" &&
                        file.strmState !== "disabled" &&
                        file.strmState !== "unsupported"
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <Pagination
            page={result.page}
            totalPages={result.totalPages}
            hrefForPage={(target) => buildHref(query, target)}
            jumpPath="/media-organize"
            jumpParams={{ q: query }}
            ariaLabel="媒体整理分页"
          />
        </>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

function fileStateMeta(state: MediaFileState): { label: string; className: string } {
  if (state === "present") {
    return { label: "可用", className: "badge-success" };
  }
  if (state === "missing") {
    return { label: "缺失", className: "badge-warning" };
  }
  if (state === "deleted") {
    return { label: "已删除", className: "badge-danger" };
  }
  return { label: "未知", className: "badge-muted" };
}

function strmStateMeta(state: MediaFileStrmState): {
  label: string;
  className: string;
} {
  if (state === "generated") {
    return { label: "已生成", className: "badge-success" };
  }
  if (state === "failed") {
    return { label: "生成失败", className: "badge-danger" };
  }
  if (state === "missing") {
    return { label: "文件缺失", className: "badge-warning" };
  }
  if (state === "pending") {
    return { label: "待生成", className: "badge-info" };
  }
  if (state === "unsupported") {
    return { label: "不支持", className: "badge-muted" };
  }
  return { label: "未启用", className: "badge-muted" };
}

function formatEpisode(
  mediaType: "movie" | "tv",
  seasonNumber: number,
  episodeNumber: number
): string {
  if (mediaType === "movie") {
    return "电影";
  }
  return `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;
}

function buildHref(query: string, page: number): string {
  const params = new URLSearchParams();
  if (query) {
    params.set("q", query);
  }
  if (page > 1) {
    params.set("page", String(page));
  }
  const queryString = params.toString();
  return queryString ? `/media-organize?${queryString}` : "/media-organize";
}

function parseSearch(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "").trim().slice(0, 100);
}

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  return Math.max(1, Number.parseInt(raw ?? "1", 10) || 1);
}
