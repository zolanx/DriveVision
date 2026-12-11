import "server-only";
import path from "node:path";
import { AppError } from "@drivevision/core";
import { recordPluginAudit } from "./plugin-audit.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";
import type { PluginDataActionView } from "./plugins";

const MAX_ACTION_PARAMS_BYTES = 1 * 1024 * 1024;
const ACTION_WHITELIST_TTL_MS = 10 * 60_000;
const ACTION_TIMEOUT_MS = 30_000;

interface RecentDataActions {
  pluginVersion: string;
  actions: PluginDataActionView[];
  recordedAt: number;
}

type DataActionState = typeof globalThis & {
  driveVisionPluginDataActions?: Map<string, RecentDataActions>;
};

export function rememberPluginDataActions(input: {
  pluginId: string;
  pluginVersion: string;
  actions: PluginDataActionView[];
}): void {
  const state = dataActionState();
  if (input.actions.length === 0) {
    state.delete(input.pluginId);
    return;
  }
  state.set(input.pluginId, {
    pluginVersion: input.pluginVersion,
    actions: input.actions,
    recordedAt: Date.now()
  });
}

export async function executePluginDataAction(input: {
  pluginId: string;
  actionId: string;
  params?: unknown;
}): Promise<unknown> {
  const runtime = await loadRuntimePluginPackage(input.pluginId, {
    requireEnabled: true
  });
  if (!runtime.manifest.permissions.dataActions) {
    throw new AppError(
      "PLUGIN_UNAUTHORIZED",
      "插件未声明数据动作能力。"
    );
  }
  const action = recentAction(input.pluginId, input.actionId, runtime.version);
  const params = input.params ?? null;
  if (
    Buffer.byteLength(JSON.stringify(params), "utf8") >
    MAX_ACTION_PARAMS_BYTES
  ) {
    throw new AppError(
      "PLUGIN_INVALID_REQUEST",
      "数据动作参数不能超过 1 MB。"
    );
  }
  const result = await callRuntimePlugin<unknown>(
    runtime,
    "plugin.dataAction",
    {
      actionId: action.id,
      params
    },
    ACTION_TIMEOUT_MS
  );
  await recordPluginAudit({
    pluginId: input.pluginId,
    action: "plugin_data_action",
    actor: "admin",
    detail: {
      actionId: action.id,
      pluginVersion: runtime.version,
      danger: action.danger === true,
      result: summarizeResult(result)
    }
  });
  return result ?? null;
}

function recentAction(
  pluginId: string,
  actionId: string,
  pluginVersion: string
): PluginDataActionView {
  const recent = dataActionState().get(pluginId);
  if (
    !recent ||
    Date.now() - recent.recordedAt > ACTION_WHITELIST_TTL_MS ||
    recent.pluginVersion !== pluginVersion
  ) {
    throw new AppError(
      "PLUGIN_ACTION_NOT_ALLOWED",
      "数据动作已失效，请刷新数据页后重试。"
    );
  }
  const action = recent.actions.find((item) => item.id === actionId);
  if (!action) {
    throw new AppError(
      "PLUGIN_ACTION_NOT_ALLOWED",
      "数据动作不在最近一次数据视图的白名单中。"
    );
  }
  return action;
}

function summarizeResult(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  const serialized = JSON.stringify(value);
  if (serialized.length > 2_000) {
    return { truncated: true };
  }
  return value;
}

function dataActionState(): Map<string, RecentDataActions> {
  const runtime = globalThis as DataActionState;
  runtime.driveVisionPluginDataActions ??= new Map();
  return runtime.driveVisionPluginDataActions;
}

export function assertWithinPackage(root: string, target: string): void {
  const normalizedRoot = path.resolve(root);
  const normalizedTarget = path.resolve(target);
  if (
    normalizedTarget !== normalizedRoot &&
    !normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
  ) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件包路径越界。");
  }
}
