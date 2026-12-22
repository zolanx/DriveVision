import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import {
  WEEKDAY_LABELS,
  cronFromDraft,
  describeCron,
  draftFromCron,
  validateCron,
  type CronDraft,
  type CronMode
} from "@/lib/cron";
import { cn } from "@/lib/utils";

const MODE_LABELS: Array<{ value: CronMode; label: string }> = [
  { value: "minutes", label: "每隔 N 分钟" },
  { value: "hourly", label: "每小时" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "custom", label: "自定义" }
];

function clampInt(value: string, min: number, max: number, fallback: number) {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function timeText(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function CronField({
  label,
  value,
  help,
  onChange
}: {
  label: string;
  value: string;
  help?: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CronDraft>(() => draftFromCron(value));

  useEffect(() => {
    if (open) setDraft(draftFromCron(value));
  }, [open, value]);

  const nextCron = cronFromDraft(draft);
  const error = validateCron(nextCron);
  const updateDraft = (patch: Partial<CronDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const setTime = (text: string) => {
    const [hourText, minuteText] = text.split(":");
    if (hourText === undefined || minuteText === undefined) return;
    const hour = Number.parseInt(hourText, 10);
    const minute = Number.parseInt(minuteText, 10);
    if (Number.isNaN(hour) || Number.isNaN(minute)) return;
    updateDraft({ hour, minute });
  };

  const confirm = () => {
    if (error) return;
    onChange(nextCron);
    setOpen(false);
  };

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex h-9 w-full items-center justify-between gap-3 rounded-control border border-line bg-surface-inset px-3 text-left transition-colors hover:border-line-strong focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
          aria-label={`设置${label}`}
        >
          <span className="min-w-0 truncate text-[13px] text-ink">{describeCron(value)}</span>
          <span className="shrink-0 font-mono text-[11px] text-ink-muted">{value}</span>
        </button>
        {help ? <span className="text-[11px] text-ink-muted">{help}</span> : null}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[min(520px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>设置{label}</DialogTitle>
            <DialogDescription>按系统时区解释，保存为 5 位 cron 表达式。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1.5">
            {MODE_LABELS.map((item) => (
              <button
                type="button"
                key={item.value}
                aria-pressed={draft.mode === item.value}
                className={cn(
                  "h-8 rounded-control border px-2.5 text-xs transition-colors",
                  draft.mode === item.value
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-line bg-surface-inset text-ink-secondary hover:border-line-strong hover:text-ink"
                )}
                onClick={() => updateDraft({ mode: item.value })}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="mt-4 space-y-3">
            {draft.mode === "minutes" ? (
              <div className="flex flex-col gap-1.5">
                <Label>每隔多少分钟</Label>
                <Input
                  type="number"
                  min={1}
                  max={59}
                  value={draft.minutes}
                  onChange={(event) =>
                    updateDraft({
                      minutes: clampInt(event.target.value, 1, 59, draft.minutes)
                    })
                  }
                />
              </div>
            ) : null}
            {draft.mode === "hourly" ? (
              <div className="flex flex-col gap-1.5">
                <Label>每小时第几分钟</Label>
                <Input
                  type="number"
                  min={0}
                  max={59}
                  value={draft.minute}
                  onChange={(event) =>
                    updateDraft({
                      minute: clampInt(event.target.value, 0, 59, draft.minute)
                    })
                  }
                />
              </div>
            ) : null}
            {draft.mode === "daily" ? (
              <div className="flex flex-col gap-1.5">
                <Label>执行时间</Label>
                <Input
                  type="time"
                  value={timeText(draft.hour, draft.minute)}
                  onChange={(event) => setTime(event.target.value)}
                />
              </div>
            ) : null}
            {draft.mode === "weekly" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label>星期几</Label>
                  <div className="grid grid-cols-7 gap-1">
                    {WEEKDAY_LABELS.map((weekday, index) => (
                      <button
                        type="button"
                        key={weekday}
                        aria-pressed={draft.weekday === index}
                        className={cn(
                          "h-8 rounded-control border text-xs transition-colors",
                          draft.weekday === index
                            ? "border-accent bg-accent/10 text-accent"
                            : "border-line bg-surface-inset text-ink-secondary hover:border-line-strong hover:text-ink"
                        )}
                        onClick={() => updateDraft({ weekday: index })}
                      >
                        {weekday.replace("周", "")}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>执行时间</Label>
                  <Input
                    type="time"
                    value={timeText(draft.hour, draft.minute)}
                    onChange={(event) => setTime(event.target.value)}
                  />
                </div>
              </>
            ) : null}
            {draft.mode === "monthly" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label>每月第几天</Label>
                  <Input
                    type="number"
                    min={1}
                    max={31}
                    value={draft.day}
                    onChange={(event) =>
                      updateDraft({ day: clampInt(event.target.value, 1, 31, draft.day) })
                    }
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>执行时间</Label>
                  <Input
                    type="time"
                    value={timeText(draft.hour, draft.minute)}
                    onChange={(event) => setTime(event.target.value)}
                  />
                </div>
              </>
            ) : null}
            {draft.mode === "custom" ? (
              <div className="flex flex-col gap-1.5">
                <Label>cron 表达式</Label>
                <Input
                  className="font-mono"
                  value={draft.custom}
                  placeholder="*/30 * * * *"
                  onChange={(event) => updateDraft({ custom: event.target.value })}
                />
              </div>
            ) : null}
          </div>
          <div className="mt-4 rounded-panel border border-line bg-surface-inset p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-muted">保存为</span>
              <code className="font-mono text-xs text-ink">{nextCron || "—"}</code>
            </div>
            <div
              className={cn(
                "mt-1 text-[13px]",
                error ? "text-danger" : "text-ink-secondary"
              )}
            >
              {error ?? describeCron(nextCron)}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" size="sm" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={Boolean(error)}
              onClick={confirm}
            >
              确定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
