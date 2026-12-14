"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CopyX,
  Eraser,
  ListChecks,
  LoaderCircle,
  Pencil,
  ScanLine,
  X
} from "lucide-react";
import { useToast } from "@/components/toast";

const STEPS = [
  {
    kind: "scan",
    label: "扫描入库",
    description: "记录网盘实际存在但未被记录的视频。"
  },
  {
    kind: "cleanup",
    label: "媒体清理",
    description: "删除实际文件已不存在的入库记录和失效覆盖。"
  },
  {
    kind: "dedupe",
    label: "文件去重",
    description: "同一部电影或同一集只保留一个文件。"
  },
  {
    kind: "rename",
    label: "重命名",
    description: "按当前命名规则改名视频和字幕。"
  }
] as const;

type StepKind = (typeof STEPS)[number]["kind"];
type PendingAction = StepKind | "work" | null;

interface MediaStats {
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  failed: number;
  filesFound: number;
  filesAdded: number;
  coverageUpdated: number;
  coverageRemoved: number;
  removedFiles: number;
  groupsScanned: number;
  duplicateGroups: number;
  deletedVideos: number;
  deletedSubtitles: number;
  freedBytes: number;
  registeredFiles: number;
  renamedVideos: number;
  renamedSubtitles: number;
}

interface StepResult {
  taskId: number;
  status: string;
  stats: MediaStats;
}

interface WorkStepView {
  id: number;
  kind: StepKind;
  status: string;
  summary: string;
  stats: MediaStats;
}

interface WorkResult {
  taskId: number;
  status: string;
  stats: {
    selectedSteps: number;
    succeededSteps: number;
    failedSteps: number;
    cancelledSteps: number;
  };
  steps: WorkStepView[];
}

export function LibraryMaintenance({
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const [workOpen, setWorkOpen] = useState(false);
  const [workError, setWorkError] = useState("");
  const [selected, setSelected] = useState<Record<StepKind, boolean>>({
    scan: true,
    cleanup: true,
    dedupe: true,
    rename: true
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (workOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = previousOverflow;
      };
    }
    if (dialog.open) {
      dialog.close();
    }
  }, [workOpen]);

  function closeWork() {
    setWorkOpen(false);
    setWorkError("");
  }

  function openWork() {
    setSelected({
      scan: true,
      cleanup: true,
      dedupe: true,
      rename: true
    });
    setWorkError("");
    setWorkOpen(true);
  }

  async function runStep(step: StepKind) {
    setPending(step);
    try {
      const response = await fetch(
        `/api/library/${mediaType}/${encodeURIComponent(
          externalId
        )}/${step}?source=${encodeURIComponent(metadataSource)}`,
        { method: "POST" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: StepResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? `${stepLabel(step)}失败。`);
        return;
      }
      showStepToast(toast, step, payload.data);
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  async function runWork() {
    const steps = STEPS.filter((step) => selected[step.kind]).map(
      (step) => step.kind
    );
    if (steps.length === 0) {
      setWorkError("请至少选择一个整理步骤。");
      return;
    }
    setPending("work");
    setWorkError("");
    try {
      const response = await fetch(
        `/api/library/${mediaType}/${encodeURIComponent(
          externalId
        )}/work-organize?source=${encodeURIComponent(metadataSource)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ steps })
        }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: WorkResult;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setWorkError(payload.error?.message ?? "作品整理失败。");
        return;
      }
      const result = payload.data;
      const message = `作品整理 ${result.stats.succeededSteps}/${result.stats.selectedSteps} 步完成。${result.steps
        .map((step) => `${stepLabel(step.kind)}：${step.summary}`)
        .join("；")}`;
      if (result.status === "succeeded") {
        toast.success(message);
      } else if (result.status === "failed") {
        toast.error(message);
      } else {
        toast.warning(message);
      }
      closeWork();
      router.refresh();
    } catch {
      setWorkError("网络请求失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  const workPending = pending === "work";
  const noSelection = STEPS.every((step) => !selected[step.kind]);

  return (
    <div className="library-maintenance">
      <div className="library-maintenance-actions">
        <MaintenanceButton
          label="扫描入库"
          icon={<ScanLine size={15} />}
          pending={pending === "scan"}
          disabled={pending !== null}
          title="列盘记录网盘实际存在但未被记录的视频"
          onClick={() => void runStep("scan")}
        />
        <MaintenanceButton
          label="媒体清理"
          icon={<Eraser size={15} />}
          pending={pending === "cleanup"}
          disabled={pending !== null}
          title="删除实际文件已不存在的入库记录和失效覆盖"
          onClick={() => void runStep("cleanup")}
        />
        <MaintenanceButton
          label="文件去重"
          icon={<CopyX size={15} />}
          pending={pending === "dedupe"}
          disabled={pending !== null}
          title="按当前偏好只保留一个副本，会直接删除多余网盘文件"
          onClick={() => void runStep("dedupe")}
        />
        <MaintenanceButton
          label="重命名"
          icon={<Pencil size={15} />}
          pending={pending === "rename"}
          disabled={pending !== null}
          title="按当前命名规则重命名视频和字幕"
          onClick={() => void runStep("rename")}
        />
        <button
          className="button-secondary"
          type="button"
          disabled={pending !== null}
          onClick={openWork}
          title="选择扫描入库、媒体清理、文件去重和重命名中的步骤依次执行"
        >
          {workPending ? (
            <LoaderCircle className="spinner" size={15} />
          ) : (
            <ListChecks size={15} />
          )}
          作品整理
        </button>
      </div>
      <p className="library-maintenance-warning">
        <AlertTriangle size={13} />
        文件去重会直接删除多余网盘文件，且无法撤销。
      </p>

      <dialog
        ref={dialogRef}
        className="model-dialog media-maintenance-dialog"
        aria-labelledby="work-organize-title"
        aria-modal="true"
        onClose={closeWork}
        onCancel={(event) => {
          if (workPending) {
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !workPending) {
            closeWork();
          }
        }}
      >
        <div className="model-dialog-shell">
          <header className="model-dialog-head">
            <div>
              <h2 id="work-organize-title">作品整理</h2>
              <p>按固定顺序执行勾选步骤：扫描入库 → 媒体清理 → 文件去重 → 重命名。</p>
            </div>
            <button
              className="button-ghost"
              type="button"
              aria-label="关闭"
              disabled={workPending}
              onClick={closeWork}
            >
              <X size={16} />
            </button>
          </header>
          <div className="model-dialog-body">
            <div className="media-maintenance-steps">
              {STEPS.map((step, index) => (
                <label
                  className="media-maintenance-step"
                  key={step.kind}
                >
                  <input
                    type="checkbox"
                    checked={selected[step.kind]}
                    disabled={workPending}
                    onChange={(event) =>
                      setSelected((current) => ({
                        ...current,
                        [step.kind]: event.target.checked
                      }))
                    }
                  />
                  <span>
                    <strong>
                      {index + 1}. {step.label}
                    </strong>
                    <small>{step.description}</small>
                  </span>
                </label>
              ))}
            </div>
            <p className="library-maintenance-warning">
              <AlertTriangle size={13} />
              文件去重会直接删除多余网盘文件和重复字幕，无法撤销。
            </p>
            {workError ? (
              <p className="form-feedback is-error" role="alert">
                {workError}
              </p>
            ) : null}
          </div>
          <div className="model-dialog-actions">
            <button
              className="button-secondary"
              type="button"
              disabled={workPending}
              onClick={closeWork}
            >
              取消
            </button>
            <button
              className="button"
              type="button"
              disabled={workPending || noSelection}
              onClick={() => void runWork()}
            >
              {workPending ? (
                <LoaderCircle className="spinner" size={15} />
              ) : (
                <ListChecks size={15} />
              )}
              {workPending ? "整理中" : "执行选中步骤"}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

function MaintenanceButton({
  label,
  icon,
  pending,
  disabled,
  title,
  onClick
}: {
  label: string;
  icon: ReactNode;
  pending: boolean;
  disabled: boolean;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      className="button-secondary"
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
    >
      {pending ? <LoaderCircle className="spinner" size={15} /> : icon}
      {pending ? `${label}中` : label}
    </button>
  );
}

function stepLabel(step: StepKind): string {
  return STEPS.find((item) => item.kind === step)?.label ?? step;
}

function showStepToast(
  toast: ReturnType<typeof useToast>,
  step: StepKind,
  result: StepResult
) {
  const stats = result.stats;
  let message = "";
  if (step === "scan") {
    message = `扫描 ${stats.accountsScanned} 个账号，发现 ${stats.filesFound} 个视频，新增 ${stats.filesAdded} 条记录，更新 ${stats.coverageUpdated} 条覆盖`;
  } else if (step === "cleanup") {
    message = `清理 ${stats.accountsScanned} 个账号，删除 ${stats.removedFiles} 条失效记录，移除 ${stats.coverageRemoved} 条失效覆盖`;
  } else if (step === "dedupe") {
    message = `检查 ${stats.groupsScanned} 组，删除 ${stats.deletedVideos} 个重复视频、${stats.deletedSubtitles} 个字幕，释放 ${formatBytes(stats.freedBytes)}`;
  } else {
    message = `改名 ${stats.renamedVideos} 个视频、${stats.renamedSubtitles} 个字幕`;
  }
  if (stats.failed > 0) {
    message += `；${stats.failed} 项失败`;
  }
  if (stats.missingFolders > 0) {
    message += `；${stats.missingFolders} 个目录不存在`;
  }
  message += "。";
  if (result.status === "succeeded") {
    toast.success(message);
  } else if (result.status === "failed") {
    toast.error(message);
  } else {
    toast.warning(message);
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${
    units[index]
  }`;
}
