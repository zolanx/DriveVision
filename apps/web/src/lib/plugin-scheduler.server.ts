import "server-only";
import {
  cronMatchesDate,
  isAppError,
  type PluginTaskCapability
} from "@drivevision/core";
import { listPluginCapabilities } from "./plugin-capabilities.server";
import { createLogger, errorDetails } from "./logger.server";
import {
  getPluginInstallation
} from "./plugin-runtime.server";
import {
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";
import { runPluginTask } from "./plugin-tasks.server";

const SCHEDULE_DEDUPE_SECONDS = 50;

interface ScheduleState {
  lastRunMinute?: string;
  running: boolean;
}

type SchedulerState = typeof globalThis & {
  driveVisionPluginScheduleState?: Map<string, ScheduleState>;
};

export async function tickPluginSchedules(
  now = new Date()
): Promise<void> {
  const logger = createLogger("scheduler");
  const minuteKey = now.toISOString().slice(0, 16);
  const rows = await listPluginCapabilities({
    type: "task",
    status: "active"
  });
  for (const row of rows) {
    const capability = row.descriptor;
    if (capability.type !== "task") {
      continue;
    }
    let runtime;
    try {
      runtime = await loadRuntimePluginPackage(row.pluginId);
    } catch (error) {
      if (isAppError(error) && error.code === "PLUGIN_NOT_INSTALLED") {
        continue;
      }
      await logger.error(
        `插件任务读取失败：${row.pluginId}`,
        errorDetails(error)
      );
      continue;
    }
    if (!runtime.enabled) {
      continue;
    }
    const config = recordValue(runtime.config);
    if (config.scheduleEnabled === false) {
      continue;
    }
    for (const schedule of capability.schedules) {
      const cron = config[schedule.cronConfigKey];
      if (typeof cron !== "string" || !cronMatchesDate(cron, now)) {
        continue;
      }
      const key = `${row.pluginId}:${capability.id}:${schedule.id}`;
      const state = scheduleState(key);
      if (state.running || state.lastRunMinute === minuteKey) {
        continue;
      }
      const installation = await getPluginInstallation(row.pluginId);
      if (
        installation?.last_run_at &&
        now.getTime() - installation.last_run_at.getTime() <
          SCHEDULE_DEDUPE_SECONDS * 1_000
      ) {
        continue;
      }
      state.running = true;
      state.lastRunMinute = minuteKey;
      try {
        await runScheduledTask(
          row.pluginId,
          capability,
          schedule.id,
          logger
        );
      } finally {
        state.running = false;
      }
    }
  }
}

async function runScheduledTask(
  pluginId: string,
  capability: PluginTaskCapability,
  scheduleId: string,
  logger: ReturnType<typeof createLogger>
): Promise<void> {
  try {
    await runPluginTask({
      pluginId,
      capabilityId: capability.id,
      scheduleId,
      trigger: "scheduled"
    });
  } catch (error) {
    if (isAppError(error) && error.code === "PLUGIN_RUNNING") {
      return;
    }
    await logger.error(
      `插件定时任务失败：${pluginId}:${capability.id}:${scheduleId}`,
      errorDetails(error)
    );
  }
}

function scheduleState(key: string): ScheduleState {
  const runtime = globalThis as SchedulerState;
  runtime.driveVisionPluginScheduleState ??= new Map();
  let state = runtime.driveVisionPluginScheduleState.get(key);
  if (!state) {
    state = { running: false };
    runtime.driveVisionPluginScheduleState.set(key, state);
  }
  return state;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
