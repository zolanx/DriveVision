"use client";

import { useEffect, useMemo, useState } from "react";
import type { MediaType } from "@drivevision/core";
import { ConfirmDialog } from "@/components/confirm-dialog";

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
  onConfirm
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  mediaType: MediaType;
  seasons: CancelableSeason[];
  onConfirm: (seasonNumbers: number[]) => void;
}) {
  const cancelableSeasons = useMemo(
    () =>
      seasons.filter(
        (season) => season.status === "active" || season.status === "completed"
      ),
    [seasons]
  );
  const multiSeason = mediaType === "tv" && cancelableSeasons.length > 1;
  const allSeasonNumbers = useMemo(
    () => cancelableSeasons.map((season) => season.seasonNumber),
    [cancelableSeasons]
  );
  const [selected, setSelected] = useState<number[]>([]);

  useEffect(() => {
    if (open) {
      setSelected(allSeasonNumbers);
    }
  }, [open, allSeasonNumbers]);

  function toggleSeason(seasonNumber: number) {
    setSelected((current) =>
      current.includes(seasonNumber)
        ? current.filter((value) => value !== seasonNumber)
        : [...current, seasonNumber]
    );
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={
        multiSeason
          ? "选择要取消的季。已入库文件与覆盖记录会保留，此操作不可撤销。"
          : "将从数据库永久删除当前作品的订阅记录和关联巡检任务。已入库文件与覆盖记录会保留，此操作不可撤销。"
      }
      confirmLabel={
        multiSeason && selected.length > 0
          ? `取消 ${selected.length} 季订阅`
          : "取消订阅"
      }
      destructive
      confirmDisabled={multiSeason && selected.length === 0}
      cancelDisabled={false}
      onConfirm={() =>
        onConfirm(multiSeason ? selected : allSeasonNumbers)
      }
    >
      {multiSeason ? (
        <div className="season-cancel-list">
          {cancelableSeasons.map((season) => (
            <label className="season-option" key={season.seasonNumber}>
              <input
                type="checkbox"
                checked={selected.includes(season.seasonNumber)}
                onChange={() => toggleSeason(season.seasonNumber)}
              />
              <span>第 {season.seasonNumber} 季</span>
              <small>
                {season.status === "active" ? "订阅中" : "已完成"}
              </small>
            </label>
          ))}
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
