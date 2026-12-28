import { useEffect, useMemo, useState } from "react";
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

export interface CancelableSeason {
  seasonNumber: number;
  status: "active" | "completed";
}

export function SubscriptionCancelDialog({
  open,
  onOpenChange,
  title,
  mediaType,
  seasons,
  pending,
  onConfirm
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  mediaType: "movie" | "tv";
  seasons: CancelableSeason[];
  pending?: boolean;
  onConfirm: (seasonNumbers: number[], cancelOffline: boolean) => void;
}) {
  const cancelableSeasons = useMemo(
    () => seasons.filter((season) => season.status === "active" || season.status === "completed"),
    [seasons]
  );
  const multiSeason = mediaType === "tv" && cancelableSeasons.length > 1;
  const allSeasonNumbers = useMemo(
    () => cancelableSeasons.map((season) => season.seasonNumber),
    [cancelableSeasons]
  );
  const [selected, setSelected] = useState<number[]>([]);
  const [cancelOffline, setCancelOffline] = useState(false);

  useEffect(() => {
    if (open) {
      setSelected(allSeasonNumbers);
      setCancelOffline(false);
    }
  }, [open, allSeasonNumbers]);

  const toggleSeason = (seasonNumber: number) => {
    setSelected((current) =>
      current.includes(seasonNumber)
        ? current.filter((value) => value !== seasonNumber)
        : [...current, seasonNumber]
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {multiSeason
              ? "选择要取消的季。已入库文件与覆盖记录会保留，此操作不可撤销。"
              : "将从数据库永久删除当前作品的订阅记录和关联巡检任务。已入库文件与覆盖记录会保留，此操作不可撤销。"}
          </DialogDescription>
        </DialogHeader>
        {multiSeason ? (
          <div className="space-y-2">
            {cancelableSeasons.map((season) => (
              <label
                key={season.seasonNumber}
                className="flex cursor-pointer items-center gap-3 rounded-panel border border-line bg-surface-inset p-3 text-[13px]"
              >
                <Checkbox
                  checked={selected.includes(season.seasonNumber)}
                  onCheckedChange={() => toggleSeason(season.seasonNumber)}
                />
                <span className="font-medium">第 {season.seasonNumber} 季</span>
                <span className="ml-auto text-xs text-ink-muted">
                  {season.status === "active" ? "订阅中" : "已完成"}
                </span>
              </label>
            ))}
          </div>
        ) : null}
        <label className="flex cursor-pointer items-start gap-2 rounded-control border border-line bg-surface-inset p-3 text-[13px]">
          <Checkbox
            checked={cancelOffline}
            onCheckedChange={(checked) => setCancelOffline(checked === true)}
          />
          <span>
            <span className="block font-medium">同时取消关联的离线下载</span>
            <span className="mt-0.5 block text-xs text-ink-muted">
              不勾选时，已提交的离线下载会继续执行。
            </span>
          </span>
        </label>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            保留订阅
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={pending || (multiSeason && selected.length === 0)}
            onClick={() => onConfirm(multiSeason ? selected : allSeasonNumbers, cancelOffline)}
          >
            {pending ? "正在取消…" : multiSeason && selected.length > 0 ? `取消 ${selected.length} 季订阅` : "取消订阅"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
