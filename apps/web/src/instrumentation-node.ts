import { getSettings } from "./lib/settings.server";
import { queryOne } from "./lib/db.server";
import { runInspection, triggerInspection } from "./lib/inspection.server";
import { createLogger, errorDetails, logFailure } from "./lib/logger.server";
import {
  cleanupNotificationDeliveriesByRetention,
  emitNotification,
  startNotificationDispatcher
} from "./lib/notifications.server";
import { purgeExpiredPluginData } from "./lib/plugin-runtime.server";
import { tickPluginSchedules } from "./lib/plugin-scheduler.server";
import { ensureBuiltInPluginRows } from "./lib/plugin-catalog.server";
import { reconcileLegacyCrossSourceData } from "./lib/media-reconciliation.server";

type SchedulerState = typeof globalThis & {
  driveVisionScheduler?: ReturnType<typeof setInterval>;
  driveVisionCrossSourceReconcileAt?: number;
};

export async function registerScheduler() {
  const globalState = globalThis as SchedulerState;
  if (globalState.driveVisionScheduler) {
    return;
  }
  try {
    await ensureBuiltInPluginRows();
  } catch (error) {
    console.error("Built-in plugin sync failed", errorDetails(error));
  }
  startNotificationDispatcher();
  const logger = createLogger("scheduler");

  async function tick() {
    try {
      const reconcileAt = globalState.driveVisionCrossSourceReconcileAt ?? 0;
      if (Date.now() - reconcileAt >= 15 * 60_000) {
        globalState.driveVisionCrossSourceReconcileAt = Date.now();
        void reconcileLegacyCrossSourceData()
          .then((result) => {
            if (result.processed > 0) {
              void logger.info("跨源数据协调已完成。", result);
            }
          })
          .catch((error) => {
            console.error(
              "Cross-source reconciliation failed",
              errorDetails(error)
            );
          });
      }
      const resumable = await queryOne<{ id: number }>(
        `select id
         from inspection_run
         where status in ('queued', 'running')
         order by created_at
         limit 1`
      );
      if (resumable) {
        void runInspection(resumable.id);
      }
      await tickPluginSchedules();
      await purgeExpiredPluginData();
      await cleanupNotificationDeliveriesByRetention();
      const settings = await getSettings();
      const now = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).format(new Date());
      if (!settings.inspectionTimes.includes(now)) {
        return;
      }
      const recent = await queryOne<{ id: number }>(
        `select id from inspection_run
         where trigger = 'scheduled' and created_at > now() - interval '90 seconds'
         limit 1`
      );
      if (recent) {
        return;
      }
      await triggerInspection("scheduled");
    } catch (error) {
      if (error instanceof Error && error.message.includes("已有巡检")) {
        return;
      }
      console.error("Scheduled inspection failed", errorDetails(error));
      await logFailure({
        scope: "scheduler",
        message: "定时巡检调度失败。",
        error
      });
      await emitNotification({
        code: "system.scheduler_failed",
        title: "定时巡检调度失败",
        body: `调度器执行失败：${error instanceof Error ? error.message : "未知错误"}。请查看日志。`,
        linkPath: "/logs",
        dedupeKey: `system:scheduler:${new Date().toISOString().slice(0, 13)}`,
        metadata: errorDetails(error)
      });
    }
  }

  globalState.driveVisionScheduler = setInterval(() => {
    void tick();
  }, 60_000);
  void logger.info("定时任务调度器已启动。");
  void tick();
}
