import "server-only";
import { z } from "zod";
import {
  AppError,
  type PluginConfigField
} from "@drivevision/core";
import {
  deletePluginSecret,
  listPluginSecretKeys,
  setPluginSecret
} from "./plugin-data.server";
import { listPluginCapabilities } from "./plugin-capabilities.server";
import {
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";
import {
  saveInstalledPluginConfig
} from "./plugin-runtime.server";
import { disposeInstalledPluginWorker } from "./plugin-worker.server";
import type {
  PluginConfigFieldView,
  PluginSettingsSnapshot
} from "./plugins";

export const pluginSettingsSaveSchema = z
  .object({
    values: z.record(z.string(), z.unknown()).default({}),
    secrets: z.record(z.string(), z.string().max(64 * 1024)).optional(),
    clearSecrets: z.array(z.string()).max(100).optional()
  })
  .strict();

export type PluginSettingsSaveInput = z.infer<
  typeof pluginSettingsSaveSchema
>;

export async function getPluginSettings(
  pluginId: string
): Promise<PluginSettingsSnapshot> {
  const runtime = await loadRuntimePluginPackage(pluginId);
  const fields = runtime.manifest.configFields ?? [];
  if (fields.length === 0) {
    throw new AppError("PLUGIN_INVALID_REQUEST", "该插件没有可配置项。");
  }
  const config = recordValue(runtime.config);
  const secretKeys = new Set(await listPluginSecretKeys(pluginId));
  const task = (
    await listPluginCapabilities({
      pluginId,
      type: "task",
      status: "active"
    })
  ).find((capability) => capability.descriptor.type === "task");
  const runnable =
    runtime.enabled &&
    task?.descriptor.type === "task" &&
    task.descriptor.manualRun === true;
  return {
    kind: "form",
    title: `${runtime.manifest.name} 设置`,
    description: "设置由插件清单声明，仅影响当前插件。",
    fields: fields.map((field) =>
      packageFieldView(field, config, secretKeys)
    ),
    runnable,
    runLabel:
      task?.descriptor.type === "task" ? task.descriptor.label : null
  };
}

export async function savePluginSettings(
  pluginId: string,
  input: PluginSettingsSaveInput
): Promise<void> {
  const runtime = await loadRuntimePluginPackage(pluginId);
  const fields = runtime.manifest.configFields ?? [];
  if (fields.length === 0) {
    throw new AppError("PLUGIN_INVALID_REQUEST", "该插件没有可配置项。");
  }
  const config = {...recordValue(runtime.config)};
  for (const field of fields) {
    if (field.secret) {
      continue;
    }
    const raw = input.values[field.key];
    if (raw === undefined || raw === null || raw === "") {
      if (field.required && field.type !== "boolean") {
        throw new AppError(
          "VALIDATION_ERROR",
          `请填写${field.label}。`
        );
      }
      delete config[field.key];
      continue;
    }
    config[field.key] = normalizeFieldValue(
      field,
      raw,
      config[field.key]
    );
  }

  for (const key of input.clearSecrets ?? []) {
    const field = fields.find(
      (candidate) => candidate.key === key && candidate.secret
    );
    if (field) {
      await deletePluginSecret(pluginId, key);
    }
  }
  for (const field of fields) {
    if (!field.secret) {
      continue;
    }
    const typed =
      typeof input.values[field.key] === "string"
        ? String(input.values[field.key])
        : input.secrets?.[field.key];
    if (typed && typed.trim()) {
      await setPluginSecret(pluginId, field.key, typed.trim());
    }
  }
  await saveInstalledPluginConfig(pluginId, config);
  await disposeInstalledPluginWorker(pluginId);
}

function packageFieldView(
  field: PluginConfigField,
  config: Record<string, unknown>,
  secretKeys: Set<string>
): PluginConfigFieldView {
  const stored = config[field.key] ?? field.defaultValue ?? "";
  return {
    key: field.key,
    label: field.label,
    type: field.type,
    required: field.required === true,
    secret: field.secret === true,
    placeholder: field.placeholder ?? "",
    help: field.help ?? "",
    value: field.secret
      ? ""
      : Array.isArray(stored)
        ? stored
            .filter((item): item is string => typeof item === "string")
            .join("\n")
        : valueAsPrimitive(stored),
    configured: field.secret ? secretKeys.has(field.key) : false,
    options: field.options?.map((option) => ({ ...option })) ?? []
  };
}

function normalizeFieldValue(
  field: PluginConfigField,
  value: unknown,
  currentValue: unknown
): unknown {
  if (field.type === "boolean") {
    return value === true || value === "true";
  }
  if (field.type === "number") {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      throw new AppError(
        "VALIDATION_ERROR",
        `${field.label}必须是数字。`
      );
    }
    return number;
  }
  if (field.type === "select") {
    const selected = String(value);
    if (!field.options?.some((option) => option.value === selected)) {
      throw new AppError(
        "VALIDATION_ERROR",
        `${field.label}的选项不合法。`
      );
    }
    return selected;
  }
  if (field.type === "textarea" && Array.isArray(currentValue)) {
    return String(value)
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return String(value).trim();
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function valueAsPrimitive(value: unknown): string | number | boolean {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return "";
}
