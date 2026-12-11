"use client";

import { useRouter } from "next/navigation";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useToast } from "@/components/toast";

interface ReorganizeResult {
  taskId: number;
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  renamedVideos: number;
  renamedSubtitles: number;
  failed: number;
}

export function LibraryReorganize({
  mediaType,
  metadataSource,
  externalId
}: {
  mediaType: "tv";
  metadataSource: string;
  externalId: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  async function reorganize() {
    setPending(true);
    try {
      const response = await fetch(
        `/api/library/${mediaType}/${encodeURIComponent(
          externalId
        )}/organize?source=${encodeURIComponent(metadataSource)}`,
        { method: "POST" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: ReorganizeResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "重新整理失败。");
        return;
      }
      const result = payload.data;
      const renamed = result.renamedVideos + result.renamedSubtitles;
      if (result.failed > 0 && renamed === 0) {
        toast.error(
          `重新整理失败 ${result.failed} 项，请检查网盘账号状态后重试。`
        );
        return;
      }
      if (result.foldersScanned === 0) {
        toast.warning("没有找到该作品的季目录，未执行改名。");
        return;
      }
      if (renamed === 0 && result.failed === 0) {
        toast.success(
          `已检查 ${result.foldersScanned} 个季目录，文件名都符合当前规则。`
        );
        return;
      }
      const message = `已更新 ${result.renamedVideos} 个视频、${result.renamedSubtitles} 个字幕${
        result.failed > 0 ? `；${result.failed} 项失败` : ""
      }。`;
      if (result.failed > 0) {
        toast.warning(message);
      } else {
        toast.success(message);
      }
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="library-reorganize">
      <button
        className="button-secondary"
        type="button"
        onClick={reorganize}
        disabled={pending}
        title="按当前命名规则重命名该作品所有季的视频与字幕"
      >
        {pending ? (
          <LoaderCircle className="spinner" size={15} />
        ) : (
          <RefreshCw size={15} />
        )}
        {pending ? "整理中" : "重新整理剧集"}
      </button>
    </div>
  );
}
