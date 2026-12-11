import "server-only";
import {
  AppError,
  isAppError,
  type PluginRunStatus,
  type PluginTaskCapability
} from "@drivevision/core";
import { listPluginCapabilities } from "./plugin-capabilities.server";
import {
  acquirePluginRun,
  failPluginRun,
  finishPluginRun,
  releasePluginRun
} from "./plugin-runtime.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";

const TASK_RUN_TIMEOUT_MS = 30 * 60_000;

export interface PluginTaskRunInput {
  pluginId: string;
  capabilityId?: string;
  scheduleId?: string;
  trigger: "manual" | "scheduled";
}

export interface PluginTaskRunResult {
  capabilityId: string;
  status: PluginRunStatus;
  message: string;
  summary: unknown;
  result: unknown;
}

export async function runPluginTask(
  input: PluginTaskRunInput
): Promise<PluginTaskRunResult> {
  const runtime = await loadRuntimePluginPackage(input.pluginId, {
    requireEnabled: true
  });
  const capability = await resolveTaskCapability(runtime.pluginId, input);
  if (input.trigger === "manual" && !capability.manualRun) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "该任务不支持手动运行。"
    );
  }
  await acquirePluginRun(runtime.pluginId);
  try {
    const result = await callRuntimePlugin<unknown>(
      runtime,
      "task.run",
      {
        capabilityId: capability.id,
        scheduleId: input.scheduleId ?? null,
        trigger: input.trigger
      },
      TASK_RUN_TIMEOUT_MS
    );
    const status = resolveRunStatus(result);
    const message = resolveRunMessage(result, capability);
    await finishPluginRun({
      pluginId: runtime.pluginId,
      status,
      message,
      summary: result
    });
    return {
      capabilityId: capability.id,
      status,
      message,
      summary: result,
      result
    };
  } catch (error) {
    const message =
      isAppError(error) || error instanceof Error
        ? error.message
        : "插件任务运行失败。";
    await failPluginRun({
      pluginId: runtime.pluginId,
      message,
      summary: { error: message }
    });
    throw error;
  } finally {
    await releasePluginRun(runtime.pluginId);
  }
}

async function resolveTaskCapability(
  pluginId: string,
  input: PluginTaskRunInput
): Promise<PluginTaskCapability> {
  const rows = await listPluginCapabilities({
    pluginId,
    type: "task",
    status: "active"
  });
  const tasks = rows
    .map((row) => row.descriptor)
    .filter(
      (descriptor): descriptor is PluginTaskCapability =>
        descriptor.type === "task"
    );
  if (input.capabilityId) {
    const found = tasks.find(
      (descriptor) => descriptor.id === input.capabilityId
    );
    if (!found) {
      throw new AppError(
        "PLUGIN_CAPABILITY_UNAVAILABLE",
        "插件未注册该任务能力。"
      );
    }
    return found;
  }
  if (tasks.length !== 1) {
    throw new AppError(
      "PLUGIN_CAPABILITY_UNAVAILABLE",
      tasks.length === 0
        ? "插件没有可运行的任务能力。"
        : "插件注册了多个任务能力，需要指定 capabilityId。"
    );
  }
  return tasks[0]!;
}

function resolveRunStatus(value: unknown): PluginRunStatus {
  const record = recordValue(value);
  const status =
    typeof record.status === "string" ? record.status : "";
  if (
    status === "succeeded" ||
    status === "partial_failed" ||
    status === "failed"
  ) {
    return status;
  }
  return "succeeded";
}

function resolveRunMessage(
  value: unknown,
  capability: PluginTaskCapability
): string {
  const record = recordValue(value);
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message.trim();
  }
  return `${capability.label}运行完成。`;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
