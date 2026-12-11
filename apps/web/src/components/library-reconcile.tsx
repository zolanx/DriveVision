"use client";

import { useRouter } from "next/navigation";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useToast } from "@/components/toast";

interface ReconcileResult {
  taskId: number;
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  presentFiles: number;
  removedFiles: number;
  coverageUpdated: number;
  coverageRemoved: number;
  failed: number;
}

export function LibraryReconcile({
  mediaType,
  metadataSource,
  externalId
}: {
  mediaType: "movie" | "tv";
  metadataSource: string;
  externalId: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  async function reconcile() {
    setPending(true);
    try {
      const response = await fetch(
        `/api/library/${mediaType}/${encodeURIComponent(
          externalId
        )}/reconcile?source=${encodeURIComponent(metadataSource)}`,
        { method: "POST" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: ReconcileResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "重新核对失败。");
        return;
      }
      const result = payload.data;
      if (result.failed > 0 && result.foldersScanned === 0) {
        toast.error(
          `核对失败 ${result.failed} 个账号，请检查网盘账号状态后重试。`
        );
        return;
      }
      const details = [
        `已核对 ${result.accountsScanned} 个账号、${result.foldersScanned} 个目录`,
        `发现 ${result.presentFiles} 个视频`,
        `更新 ${result.coverageUpdated} 条覆盖`
      ];
      if (result.removedFiles > 0) {
        details.push(`删除 ${result.removedFiles} 条失效文件记录`);
      }
      if (result.coverageRemoved > 0) {
        details.push(`移除 ${result.coverageRemoved} 条失效覆盖`);
      }
      if (result.missingFolders > 0) {
        details.push(`${result.missingFolders} 个目录不存在`);
      }
      if (result.failed > 0) {
        details.push(`${result.failed} 个账号失败`);
      }
      const message = `${details.join("，")}。${
        result.coverageRemoved > 0
          ? "若订阅仍活跃，缺失内容会在下次巡检补回。"
          : ""
      }`;
      if (result.failed > 0 || result.missingFolders > 0) {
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
        onClick={reconcile}
        disabled={pending}
        title="创建核对任务，重新扫描网盘实际文件并校正覆盖记录"
      >
        {pending ? (
          <LoaderCircle className="spinner" size={15} />
        ) : (
          <RefreshCw size={15} />
        )}
        {pending ? "核对中" : "重新核对媒体库"}
      </button>
    </div>
  );
}
