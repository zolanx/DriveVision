import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CopyX,
  Eraser,
  ListChecks,
  LoaderCircle,
  Pencil,
  ScanLine
} from "lucide-react";
import {
  libraryStep,
  workOrganize,
  type MediaTaskView
} from "@/api";
import type { MediaType } from "@/lib/media-routes";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";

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

export function LibraryMaintenance({
  metadataSource,
  mediaType,
  externalId,
  onChanged
}: {
  metadataSource: string;
  mediaType: MediaType;
  externalId: string;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState<PendingAction>(null);
  const [workOpen, setWorkOpen] = useState(false);
  const [workError, setWorkError] = useState("");
  const [selected, setSelected] = useState<Record<StepKind, boolean>>({
    scan: true,
    cleanup: true,
    dedupe: true,
    rename: true
  });

  async function runStep(step: StepKind) {
    setPending(step);
    try {
      const task = await libraryStep(metadataSource, mediaType, externalId, step);
      showTaskToast(toast, task, [step]);
      onChanged?.();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : `${stepLabel(step)}失败。`);
    } finally {
      setPending(null);
    }
  }

  async function runWork() {
    const steps = STEPS.filter((step) => selected[step.kind]).map((step) => step.kind);
    if (steps.length === 0) {
      setWorkError("请至少选择一个整理步骤。");
      return;
    }
    setPending("work");
    setWorkError("");
    try {
      const task = await workOrganize(metadataSource, mediaType, externalId, steps);
      showTaskToast(toast, task, steps);
      setWorkOpen(false);
      onChanged?.();
    } catch (caught) {
      setWorkError(caught instanceof Error ? caught.message : "作品整理失败。");
    } finally {
      setPending(null);
    }
  }

  const workPending = pending === "work";
  const noSelection = STEPS.every((step) => !selected[step.kind]);

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <MaintenanceButton
          label="扫描入库"
          icon={<ScanLine className="size-4" />}
          pending={pending === "scan"}
          disabled={pending !== null}
          title="列盘记录网盘实际存在但未被记录的视频"
          onClick={() => void runStep("scan")}
        />
        <MaintenanceButton
          label="媒体清理"
          icon={<Eraser className="size-4" />}
          pending={pending === "cleanup"}
          disabled={pending !== null}
          title="删除实际文件已不存在的入库记录和失效覆盖"
          onClick={() => void runStep("cleanup")}
        />
        <MaintenanceButton
          label="文件去重"
          icon={<CopyX className="size-4" />}
          pending={pending === "dedupe"}
          disabled={pending !== null}
          title="按当前偏好只保留一个副本，会直接删除多余网盘文件"
          onClick={() => void runStep("dedupe")}
        />
        <MaintenanceButton
          label="重命名"
          icon={<Pencil className="size-4" />}
          pending={pending === "rename"}
          disabled={pending !== null}
          title="按当前命名规则重命名视频和字幕"
          onClick={() => void runStep("rename")}
        />
        <Button
          type="button"
          size="sm"
          disabled={pending !== null}
          title="选择扫描入库、媒体清理、文件去重和重命名中的步骤依次执行"
          onClick={() => {
            setSelected({ scan: true, cleanup: true, dedupe: true, rename: true });
            setWorkError("");
            setWorkOpen(true);
          }}
        >
          {workPending ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <ListChecks className="size-4" />
          )}
          作品整理
        </Button>
      </div>
      <Dialog
        open={workOpen}
        onOpenChange={(next) => {
          if (!workPending) {
            setWorkOpen(next);
            if (!next) setWorkError("");
          }
        }}
      >
        <DialogContent className="max-w-[560px]">
          <DialogHeader>
            <DialogTitle>作品整理</DialogTitle>
            <DialogDescription>
              按固定顺序执行勾选步骤：扫描入库 → 媒体清理 → 文件去重 → 重命名。
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {STEPS.map((step, index) => (
              <label
                key={step.kind}
                className="flex cursor-pointer items-start gap-2.5 rounded-control border border-line bg-surface-inset px-3 py-2.5"
              >
                <Checkbox
                  className="mt-0.5"
                  checked={selected[step.kind]}
                  disabled={workPending}
                  onCheckedChange={(checked) =>
                    setSelected((current) => ({
                      ...current,
                      [step.kind]: checked === true
                    }))
                  }
                />
                <span className="grid gap-0.5">
                  <strong className="text-body font-medium">
                    {index + 1}. {step.label}
                  </strong>
                  <small className="text-meta text-ink-muted">{step.description}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="mb-0 mt-3 flex items-center gap-1.5 text-meta text-warning">
            <AlertTriangle className="size-3.5 shrink-0" />
            文件去重会直接删除多余网盘文件和重复字幕，无法撤销。
          </p>
          {workError ? (
            <p className="mb-0 mt-3 text-meta text-danger" role="alert">
              {workError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={workPending}
              onClick={() => setWorkOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={workPending || noSelection}
              onClick={() => void runWork()}
            >
              {workPending ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <ListChecks className="size-4" />
              )}
              {workPending ? "整理中" : "执行选中步骤"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
    <Button type="button" size="sm" disabled={disabled} title={title} onClick={onClick}>
      {pending ? <LoaderCircle className="size-4 animate-spin" /> : icon}
      {pending ? `${label}中` : label}
    </Button>
  );
}

function stepLabel(step: StepKind): string {
  return STEPS.find((item) => item.kind === step)?.label ?? step;
}

function showTaskToast(
  toast: ReturnType<typeof useToast>,
  task: MediaTaskView,
  steps: StepKind[]
) {
  if (task.status === "failed") {
    toast.error(task.summary || "作品整理失败。");
    return;
  }
  const stepMap =
    task.stats?.steps && typeof task.stats.steps === "object"
      ? (task.stats.steps as Record<string, unknown>)
      : (task.stats as Record<string, unknown>);
  const parts = steps
    .map((step) => describeStep(stepMap?.[step], step))
    .filter(Boolean);
  const message = parts.length > 0 ? `${parts.join("；")}。` : task.summary || "整理完成。";
  if (task.status === "succeeded") {
    toast.success(message);
  } else {
    toast.warning(message);
  }
}

function describeStep(value: unknown, step: StepKind): string {
  if (!value || typeof value !== "object") return "";
  const stats = value as Record<string, unknown>;
  if (stats.ok === false) {
    return `${stepLabel(step)}失败`;
  }
  const number = (key: string) => {
    const raw = stats[key];
    return typeof raw === "number" ? raw : 0;
  };
  if (step === "scan") {
    return `扫描 ${number("accountsScanned")} 个账号，发现 ${number("filesFound")} 个视频，更新 ${number("coverageUpdated")} 条覆盖`;
  }
  if (step === "cleanup") {
    return `清理删除 ${number("removedFiles")} 条失效记录，移除 ${number("coverageRemoved")} 条失效覆盖`;
  }
  if (step === "dedupe") {
    return `删除 ${number("deletedVideos") || number("removedDuplicates")} 个重复文件`;
  }
  return `改名 ${number("renamedVideos")} 个文件`;
}
