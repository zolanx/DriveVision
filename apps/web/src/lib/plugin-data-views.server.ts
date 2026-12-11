import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "@drivevision/core";
import {
  assertWithinPackage,
  rememberPluginDataActions
} from "./plugin-data-actions.server";
import {
  callRuntimePlugin,
  loadRuntimePluginPackage
} from "./plugin-runtime-package.server";
import type {
  PluginDataActionView,
  PluginSandboxSnapshot
} from "./plugins";

const MAX_DATA_VIEW_HTML_BYTES = 1024 * 1024;
const MAX_DATA_VIEW_JSON_BYTES = 5 * 1024 * 1024;
export const MAX_DATA_VIEW_ACTIONS = 5;
const DATA_VIEW_TIMEOUT_MS = 30_000;

export async function getPluginDataSnapshot(
  pluginId: string
): Promise<PluginSandboxSnapshot> {
  const runtime = await loadRuntimePluginPackage(pluginId, {
    requireEnabled: true
  });
  const manifest = runtime.manifest;
  if (!manifest.dataView || !manifest.ui?.dataView) {
    throw new AppError("PLUGIN_INVALID_REQUEST", "该插件没有数据页。");
  }
  const html = await readDataViewHtml(
    runtime.packageDirectory,
    manifest.ui.dataView
  );
  const result = await callRuntimePlugin<unknown>(
    runtime,
    "plugin.dataView",
    { pluginId },
    DATA_VIEW_TIMEOUT_MS
  );
  const parsed = parseDataViewResult(result);
  const document = buildSandboxDocument(html, parsed.data);
  if (Buffer.byteLength(document, "utf8") > MAX_DATA_VIEW_HTML_BYTES) {
    throw new AppError(
      "PLUGIN_DATA_INVALID",
      "插件数据视图注入数据后不能超过 1 MB。"
    );
  }
  rememberPluginDataActions({
    pluginId,
    pluginVersion: runtime.version,
    actions: parsed.actions
  });
  return {
    kind: "sandbox",
    title: `${manifest.name} 数据`,
    description:
      "数据视图在只读沙箱中运行，不能访问宿主页面、Cookie、存储或网络。",
    document,
    actions: parsed.actions
  };
}

async function readDataViewHtml(
  packageDirectory: string,
  relativePath: string
): Promise<string> {
  const htmlPath = path.resolve(
    packageDirectory,
    ...relativePath.split("/")
  );
  assertWithinPackage(packageDirectory, htmlPath);
  let buffer: Buffer;
  try {
    buffer = await readFile(/* turbopackIgnore: true */ htmlPath);
  } catch (error) {
    throw new AppError(
      "PLUGIN_DATA_INVALID",
      "插件数据视图文件无法读取。",
      { cause: error }
    );
  }
  if (buffer.byteLength > MAX_DATA_VIEW_HTML_BYTES) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件数据视图不能超过 1 MB。");
  }
  return buffer.toString("utf8");
}

function parseDataViewResult(value: unknown): {
  data: unknown;
  actions: PluginDataActionView[];
} {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  if (!record) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件没有返回有效数据。");
  }
  const serialized = JSON.stringify(record.data ?? null);
  if (Buffer.byteLength(serialized, "utf8") > MAX_DATA_VIEW_JSON_BYTES) {
    throw new AppError("PLUGIN_DATA_INVALID", "插件返回的数据不能超过 5 MB。");
  }
  return {
    data: record.data ?? null,
    actions: parseActions(record.actions)
  };
}

function parseActions(value: unknown): PluginDataActionView[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_DATA_VIEW_ACTIONS) {
    throw new AppError(
      "PLUGIN_DATA_INVALID",
      `插件数据动作最多 ${MAX_DATA_VIEW_ACTIONS} 个。`
    );
  }
  const actions: PluginDataActionView[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const record =
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : null;
    const id =
      typeof record?.id === "string" ? record.id.trim() : "";
    const label =
      typeof record?.label === "string" ? record.label.trim() : "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id) || !label) {
      throw new AppError("PLUGIN_DATA_INVALID", "插件数据动作格式不合法。");
    }
    if (ids.has(id)) {
      throw new AppError("PLUGIN_DATA_INVALID", `插件数据动作重复：${id}`);
    }
    ids.add(id);
    actions.push({
      id,
      label: label.slice(0, 80),
      description:
        typeof record?.description === "string"
          ? record.description.slice(0, 500)
          : undefined,
      danger: record?.danger === true,
      confirmText:
        typeof record?.confirmText === "string"
          ? record.confirmText.slice(0, 200)
          : undefined
    });
  }
  return actions;
}

function buildSandboxDocument(html: string, data: unknown): string {
  const serialized = JSON.stringify(data ?? null)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
  const injection = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"><script>window.__DRIVEVISION_DATA__=${serialized};</script>`;
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(
      /<head(?:\s[^>]*)?>/i,
      (tag) => `${tag}${injection}`
    );
  }
  return `<!doctype html><html><head>${injection}</head><body>${html}</body></html>`;
}
