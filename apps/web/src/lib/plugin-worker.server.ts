import "server-only";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import {
  AppError,
  isAppError,
  type PluginPackageManifest
} from "@drivevision/core";
import { queryOne } from "./db.server";
import { createLogger } from "./logger.server";
import {
  createPluginHostCallHandler,
  pluginHostErrorData,
  type PluginHostCallHandler
} from "./plugin-host-proxy.server";
import { readInstalledPluginPackage } from "./plugin-packages.server";

const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const DEFAULT_INITIALIZE_TIMEOUT_MS = 10_000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
}

interface WorkerRequestOptions {
  timeoutMs?: number;
}

export interface PluginWorkerClientOptions {
  pluginId: string;
  pluginVersion: string;
  packageDirectory: string;
  entry: string;
  manifest: PluginPackageManifest;
  config?: unknown;
  hostHandler?: PluginHostCallHandler;
  permissionModel?: boolean;
  rpcTimeoutMs?: number;
  initializeTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export class PluginWorkerClient {
  private child: ChildProcess | null = null;
  private output: Interface | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private childGeneration = 0;
  private startPromise: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private intentionalStop = false;
  private stderr = "";
  private readonly logger;
  private readonly rpcTimeoutMs: number;
  private readonly initializeTimeoutMs: number;
  private readonly idleTimeoutMs: number;

  constructor(private readonly options: PluginWorkerClientOptions) {
    this.logger = createLogger("plugin-worker");
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.initializeTimeoutMs =
      options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  }

  get running(): boolean {
    return this.child !== null;
  }

  async start(): Promise<void> {
    if (this.child && this.child.exitCode === null) {
      return;
    }
    if (!this.startPromise) {
      this.startPromise = this.spawnAndInitialize().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  async call<T = unknown>(
    method: string,
    params?: unknown,
    options: WorkerRequestOptions = {}
  ): Promise<T> {
    await this.start();
    this.clearIdleTimer();
    try {
      const result = await this.request(
        method,
        params,
        options.timeoutMs ?? this.rpcTimeoutMs
      );
      this.scheduleIdleTimer();
      return result as T;
    } catch (error) {
      this.scheduleIdleTimer();
      throw error;
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }
    this.intentionalStop = true;
    this.clearIdleTimer();
    this.child = null;
    this.output?.close();
    this.output = null;
    this.rejectPending(
      new AppError("PLUGIN_WORKER_UNAVAILABLE", "插件 worker 已停止。")
    );
    await waitForChildExit(child);
  }

  private async spawnAndInitialize(): Promise<void> {
    const entryPath = resolveWithin(
      this.options.packageDirectory,
      this.options.entry
    );
    const tempDirectory = path.join(
      os.tmpdir(),
      "drivevision-plugins",
      this.options.pluginId,
      this.options.pluginVersion
    );
    await mkdir(tempDirectory, { recursive: true });
    let sdkDirectories: string[];
    try {
      sdkDirectories = resolvePluginSdkDirectories();
    } catch (error) {
      throw new AppError(
        "PLUGIN_WORKER_START_FAILED",
        "插件 SDK 未安装，无法启动 worker。",
        { cause: error }
      );
    }
    const permissionModel =
      this.options.permissionModel !== false &&
      process.allowedNodeEnvironmentFlags.has("--permission");
    const allowedReadDirectories = [
      this.options.packageDirectory,
      tempDirectory,
      ...sdkDirectories
    ];
    const execArgv = permissionModel
      ? [
          "--permission",
          ...allowedReadDirectories.map(
            (directory) => `--allow-fs-read=${directory}`
          ),
          `--allow-fs-write=${tempDirectory}`
        ]
      : [];

    this.intentionalStop = false;
    this.stderr = "";
    let child: ChildProcess;
    try {
      child = fork(entryPath, [], {
        cwd: this.options.packageDirectory,
        env: workerEnvironment(),
        execArgv,
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        windowsHide: true
      });
    } catch (error) {
      throw new AppError(
        "PLUGIN_WORKER_START_FAILED",
        "插件 worker 启动失败。",
        { cause: error }
      );
    }
    const generation = this.childGeneration + 1;
    this.childGeneration = generation;
    this.child = child;
    this.attach(child, generation);
    await this.logger.info("插件 worker 已启动。", {
      pluginId: this.options.pluginId,
      pluginVersion: this.options.pluginVersion,
      permissionModel
    });
    try {
      await this.request(
        "plugin.initialize",
        {
          manifest: this.options.manifest,
          config: this.options.config ?? {}
        },
        this.initializeTimeoutMs
      );
    } catch (error) {
      this.terminate(
        isAppError(error)
          ? error
          : new AppError("PLUGIN_WORKER_START_FAILED", "插件 worker 初始化失败。", {
              cause: error
            })
      );
      throw error;
    }
    this.scheduleIdleTimer();
  }

  private attach(child: ChildProcess, generation: number): void {
    if (!child.stdout || !child.stderr) {
      this.terminate(
        new AppError("PLUGIN_WORKER_START_FAILED", "插件 worker 管道创建失败。")
      );
      return;
    }
    this.output = createInterface({
      input: child.stdout,
      crlfDelay: Infinity
    });
    this.output.on("line", (line) => {
      this.handleLine(line);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(-MAX_STDERR_BYTES);
    });
    child.on("error", (error) => {
      this.handleExit(
        generation,
        new AppError("PLUGIN_WORKER_START_FAILED", "插件 worker 启动失败。", {
          cause: error,
          details: this.workerDetails()
        })
      );
    });
    child.on("exit", (code, signal) => {
      if (this.intentionalStop) {
        this.handleExit(
          generation,
          new AppError("PLUGIN_WORKER_UNAVAILABLE", "插件 worker 已停止。")
        );
        return;
      }
      this.handleExit(
        generation,
        new AppError("PLUGIN_WORKER_CRASHED", "插件 worker 异常退出。", {
          details: {
            ...this.workerDetails(),
            exitCode: code,
            signal
          }
        })
      );
    });
  }

  private handleLine(line: string): void {
    if (Buffer.byteLength(line) > MAX_RESPONSE_BYTES) {
      this.terminate(
        new AppError(
          "PLUGIN_WORKER_RESPONSE_TOO_LARGE",
          "插件 worker 响应超过 5 MB。"
        )
      );
      return;
    }
    let message: {
      id?: number | string | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code?: number; message?: string; data?: unknown };
    };
    try {
      message = JSON.parse(line);
    } catch {
      this.stderr = `${this.stderr}\n${line}`.slice(-MAX_STDERR_BYTES);
      return;
    }
    if (message.id === undefined || message.id === null) {
      return;
    }
    if (
      message.method === "host.call" &&
      typeof message.id === "string" &&
      message.id.startsWith("host:")
    ) {
      void this.handleHostCall(message.id, message.params);
      return;
    }
    const pending = this.pending.get(Number(message.id));
    if (!pending) {
      return;
    }
    this.pending.delete(Number(message.id));
    clearTimeout(pending.timer);
    if (message.error) {
      const errorData = recordValue(message.error.data);
      if (
        errorData.source === "host" &&
        typeof errorData.code === "string"
      ) {
        pending.reject(
          new AppError(
            errorData.code,
            message.error.message ?? "插件执行失败。",
            { details: errorData }
          )
        );
        return;
      }
      pending.reject(
        new AppError("PLUGIN_WORKER_ERROR", message.error.message ?? "插件执行失败。", {
          details: {
            code: message.error.code ?? null,
            data: message.error.data ?? null
          }
        })
      );
      return;
    }
    pending.resolve(message.result ?? null);
  }

  private async handleHostCall(
    id: string,
    value: unknown
  ): Promise<void> {
    const request = recordValue(value);
    const method =
      typeof request.method === "string" ? request.method.trim() : "";
    try {
      if (!this.options.hostHandler) {
        throw new AppError("PLUGIN_UNAUTHORIZED", "宿主能力未开放。");
      }
      if (!method) {
        throw new AppError("PLUGIN_INVALID_REQUEST", "宿主调用缺少方法名。");
      }
      const result = await this.options.hostHandler(method, request.params);
      this.writeHostResponse({
        jsonrpc: "2.0",
        id,
        result: result === undefined ? null : result
      });
    } catch (error) {
      void this.logger.error("插件宿主调用失败。", {
        pluginId: this.options.pluginId,
        method,
        ...hostErrorDetails(error)
      });
      this.writeHostResponse({
        jsonrpc: "2.0",
        id,
        error: pluginHostErrorData(error)
      });
    }
  }

  private writeHostResponse(message: unknown): void {
    const serialized = JSON.stringify(message);
    if (Buffer.byteLength(serialized) > MAX_RESPONSE_BYTES) {
      throw new AppError(
        "PLUGIN_WORKER_RESPONSE_TOO_LARGE",
        "宿主能力响应超过 5 MB。"
      );
    }
    const child = this.child;
    if (!child?.stdin || child.killed || child.exitCode !== null) {
      return;
    }
    try {
      child.stdin.write(`${serialized}\n`);
    } catch (error) {
      this.terminate(
        new AppError("PLUGIN_WORKER_CRASHED", "宿主能力响应写入失败。", {
          cause: error
        })
      );
    }
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs: number
  ): Promise<unknown> {
    const child = this.child;
    if (!child || child.killed || child.exitCode !== null || !child.stdin) {
      return Promise.reject(
        new AppError("PLUGIN_WORKER_UNAVAILABLE", "插件 worker 未运行。")
      );
    }
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new AppError(
          "PLUGIN_WORKER_TIMEOUT",
          `插件 worker 调用超时：${method}`
        );
        reject(error);
        this.terminate(error);
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        child.stdin?.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id,
            method,
            params: params ?? {}
          })}\n`
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new AppError("PLUGIN_WORKER_CRASHED", "插件 worker 写入失败。", {
            cause: error
          })
        );
        this.terminate(
          new AppError("PLUGIN_WORKER_CRASHED", "插件 worker 写入失败。", {
            cause: error
          })
        );
      }
    });
  }

  private handleExit(generation: number, error: AppError): void {
    if (generation !== this.childGeneration) {
      return;
    }
    const child = this.child;
    this.child = null;
    this.output?.close();
    this.output = null;
    this.clearIdleTimer();
    this.rejectPending(error);
    if (child && !child.killed && this.intentionalStop) {
      child.kill();
    }
  }

  private terminate(error: AppError): void {
    const child = this.child;
    this.intentionalStop = true;
    this.child = null;
    this.output?.close();
    this.output = null;
    this.clearIdleTimer();
    if (child && !child.killed) {
      child.kill();
    }
    this.rejectPending(error);
  }

  private rejectPending(error: AppError): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private scheduleIdleTimer(): void {
    this.clearIdleTimer();
    if (this.idleTimeoutMs <= 0 || !this.child || this.pending.size > 0) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      void this.stop();
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private workerDetails(): Record<string, unknown> {
    return {
      pluginId: this.options.pluginId,
      pluginVersion: this.options.pluginVersion,
      stderr: this.stderr.trim() || null
    };
  }
}

const workers = new Map<
  string,
  {
    version: string;
    packageHash: string;
    packageDirectory: string;
    client: PluginWorkerClient;
  }
>();

export interface PluginWorkerPackageInput {
  pluginId: string;
  pluginVersion: string;
  packageDirectory: string;
  entry: string;
  manifest: PluginPackageManifest;
  packageHash?: string;
  config?: unknown;
}

export async function callPluginWorkerPackage<T = unknown>(
  input: PluginWorkerPackageInput & {
    method: string;
    params?: unknown;
    timeoutMs?: number;
  }
): Promise<T> {
  const packageHash = input.packageHash ?? input.packageDirectory;
  let current = workers.get(input.pluginId);
  if (
    current &&
    (current.version !== input.pluginVersion ||
      current.packageHash !== packageHash ||
      current.packageDirectory !== input.packageDirectory)
  ) {
    await current.client.stop();
    workers.delete(input.pluginId);
    current = undefined;
  }
  if (!current) {
    current = {
      version: input.pluginVersion,
      packageHash,
      packageDirectory: input.packageDirectory,
      client: new PluginWorkerClient({
        pluginId: input.pluginId,
        pluginVersion: input.pluginVersion,
        packageDirectory: input.packageDirectory,
        entry: input.entry,
        manifest: input.manifest,
        config: input.config,
        hostHandler: createPluginHostCallHandler({
          pluginId: input.pluginId,
          pluginVersion: input.pluginVersion,
          manifest: input.manifest
        })
      })
    };
    workers.set(input.pluginId, current);
  }
  return current.client.call<T>(
    input.method,
    input.params,
    input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }
  );
}

export async function callInstalledPluginWorker<T = unknown>(input: {
  pluginId: string;
  method: string;
  params?: unknown;
  timeoutMs?: number;
  allowDisabled?: boolean;
}): Promise<T> {
  const installation = await queryOne<{
    enabled: boolean;
    status: string;
    config: unknown;
  }>(
    `select enabled, status, config from plugin_installation where plugin_id = $1`,
    [input.pluginId]
  );
  if (!installation || installation.status !== "installed") {
    throw new AppError("PLUGIN_NOT_INSTALLED", "插件尚未安装。");
  }
  if (!installation.enabled && !input.allowDisabled) {
    throw new AppError("PLUGIN_DISABLED", "插件已禁用。");
  }
  const installed = await readInstalledPluginPackage(input.pluginId);
  if (installed.manifest.runtime !== "worker") {
    throw new AppError(
      "PLUGIN_WORKER_UNAVAILABLE",
      "该插件不是 worker 插件。"
    );
  }
  return callPluginWorkerPackage<T>({
    pluginId: installed.pluginId,
    pluginVersion: installed.version,
    packageDirectory: installed.packageDirectory,
    entry: installed.manifest.entry,
    manifest: installed.manifest,
    packageHash: installed.packageHash,
    config: installation.config,
    method: input.method,
    params: input.params,
    timeoutMs: input.timeoutMs
  });
}

export async function disposeInstalledPluginWorker(
  pluginId: string
): Promise<void> {
  const current = workers.get(pluginId);
  if (!current) {
    return;
  }
  workers.delete(pluginId);
  await current.client.stop();
}

export async function disposeAllPluginWorkers(): Promise<void> {
  const current = [...workers.values()];
  workers.clear();
  await Promise.all(current.map((item) => item.client.stop()));
}

function resolvePluginSdkDirectories(): string[] {
  const requireFromRoot = createRequire(
    path.join(process.cwd(), "package.json")
  );
  const resolved = path.dirname(
    requireFromRoot.resolve("@drivevision/plugin-sdk")
  );
  const linked = path.join(
    process.cwd(),
    "node_modules",
    "@drivevision",
    "plugin-sdk"
  );
  return [...new Set([resolved, ...(existsSync(linked) ? [linked] : [])])];
}

function resolveWithin(root: string, relativePath: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(root, relativePath);
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new AppError("PLUGIN_PACKAGE_INVALID", "插件入口路径不合法。");
  }
  return resolved;
}

function workerEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV ?? "production"
  };
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL"
  ]) {
    const value = process.env[key];
    if (value) {
      env[key] = value;
    }
  }
  return env;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function waitForChildExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolve();
    };
    timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // The process may have exited between the check and the kill.
        }
      }
      finish();
    }, 5_000);
    timer.unref();
    child.once("exit", finish);
    try {
      child.kill();
    } catch {
      finish();
    }
  });
}

function hostErrorDetails(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const cause = error.cause;
    return {
      name: error.name,
      message: error.message,
      cause:
        cause instanceof Error
          ? {
              name: cause.name,
              message: cause.message,
              code:
                typeof cause === "object" &&
                cause !== null &&
                "code" in cause
                  ? String(cause.code)
                  : null
            }
          : undefined
    };
  }
  return { message: String(error) };
}
