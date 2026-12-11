import "server-only";
import {
  appendFile,
  mkdir,
  open,
  rename,
  stat,
  unlink
} from "node:fs/promises";
import path from "node:path";
import { isAppError } from "@drivevision/core";
import {
  LOG_LEVELS,
  type LogEntryView,
  type LogLevel,
  type TaskKind
} from "./task-format";

export { LOG_LEVELS };

const DEFAULT_MAX_FILE_SIZE_MB = 5;
const DEFAULT_BACKUP_COUNT = 10;
const MAX_LOG_SCAN_BYTES = 2 * 1024 * 1024;
const MAX_LOG_RECORDS = 2000;
const WRITE_BATCH_SIZE = 100;

export interface LogTaskRef {
  type: TaskKind;
  id: number;
}

export interface LogInput {
  level: LogLevel;
  scope: string;
  message: string;
  task?: LogTaskRef | null;
  details?: unknown;
}

export interface Logger {
  debug(message: string, details?: unknown): Promise<void>;
  info(message: string, details?: unknown): Promise<void>;
  warning(message: string, details?: unknown): Promise<void>;
  error(message: string, details?: unknown): Promise<void>;
}

interface QueueItem {
  filePath: string;
  line: string;
}

interface WriterState {
  queue: QueueItem[];
  scheduled: boolean;
  draining: boolean;
  waiters: Array<() => void>;
  sizes: Map<string, number>;
}

declare global {
  // eslint-disable-next-line no-var
  var driveVisionLogWriter: WriterState | undefined;
}

export interface ReadLogsOptions {
  task?: LogTaskRef | null;
  level?: LogLevel | null;
  scope?: string | null;
  keyword?: string | null;
  limit?: number;
}

export interface ReadLogsResult {
  entries: LogEntryView[];
  counts: Record<LogLevel, number>;
  scopes: Array<{ scope: string; count: number }>;
  scannedBytes: number;
  truncated: boolean;
}

export function createLogger(scope: string, task?: LogTaskRef | null): Logger {
  return {
    debug: (message, details) =>
      writeLog({ level: "debug", scope, message, task, details }),
    info: (message, details) =>
      writeLog({ level: "info", scope, message, task, details }),
    warning: (message, details) =>
      writeLog({ level: "warning", scope, message, task, details }),
    error: (message, details) =>
      writeLog({ level: "error", scope, message, task, details })
  };
}

export function createTaskLogger(taskType: TaskKind, taskId: number): Logger {
  return createLogger(taskType, { type: taskType, id: taskId });
}

export async function writeLog(input: LogInput): Promise<void> {
  const entry = {
    created_at: new Date().toISOString(),
    level: input.level,
    scope: input.scope,
    task_type: input.task?.type ?? null,
    task_id: input.task?.id ?? null,
    message: input.message,
    details: stripStackFields(input.details ?? null)
  };
  const line = `${serializeEntry(entry)}\n`;
  enqueue(getGlobalLogPath(), line);
  if (input.task) {
    enqueue(getTaskLogPath(input.task.type, input.task.id), line);
  }
}

export async function logFailure(input: {
  scope: string;
  message: string;
  error: unknown;
  task?: LogTaskRef | null;
  details?: unknown;
}): Promise<void> {
  const level = failureLevel(input.error);
  const details = {
    ...(isRecord(input.details) ? input.details : {}),
    error: errorDetails(input.error)
  };
  await writeLog({
    level,
    scope: input.scope,
    message: input.message,
    task: input.task,
    details
  });
}

export function errorDetails(error: unknown): Record<string, unknown> {
  if (isAppError(error)) {
    return {
      name: error.name,
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.details === undefined ? {} : { details: error.details })
    };
  }
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message
    };
  }
  return { message: String(error) };
}

export async function readLogs(options: ReadLogsOptions = {}): Promise<ReadLogsResult> {
  await flushLogWrites();
  const filePath = options.task
    ? getTaskLogPath(options.task.type, options.task.id)
    : getGlobalLogPath();
  const tail = await readFileTail(filePath, MAX_LOG_SCAN_BYTES);
  const counts = emptyLevelCounts();
  const scopeCounts = new Map<string, number>();
  const parsed: LogEntryView[] = [];
  const keyword = options.keyword?.trim().toLowerCase() ?? "";

  for (const [index, rawLine] of tail.lines.entries()) {
    const entry = parseLine(rawLine, `${filePath}:${index}`);
    if (!entry) {
      continue;
    }
    counts[entry.level] += 1;
    scopeCounts.set(entry.scope, (scopeCounts.get(entry.scope) ?? 0) + 1);
    if (options.level && entry.level !== options.level) {
      continue;
    }
    if (options.scope && entry.scope !== options.scope) {
      continue;
    }
    if (keyword && !entry.message.toLowerCase().includes(keyword)) {
      continue;
    }
    parsed.push(entry);
  }

  const limit = Math.max(1, Math.min(options.limit ?? MAX_LOG_RECORDS, MAX_LOG_RECORDS));
  const entries = parsed.reverse().slice(0, limit);
  const scopes = [...scopeCounts.entries()]
    .map(([scope, count]) => ({ scope, count }))
    .sort((left, right) => right.count - left.count || left.scope.localeCompare(right.scope));
  return {
    entries,
    counts,
    scopes,
    scannedBytes: tail.bytes,
    truncated: tail.truncated
  };
}

export function getLogDirectory(): string {
  const configured = process.env.LOG_PATH?.trim();
  if (!configured) {
    return path.join(process.cwd(), "logs");
  }
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(process.cwd(), configured);
}

function getGlobalLogPath(): string {
  return path.join(getLogDirectory(), "drivevision.log");
}

function getTaskLogPath(taskType: TaskKind, taskId: number): string {
  if (!Number.isInteger(taskId) || taskId <= 0) {
    throw new Error("任务日志 ID 不合法。");
  }
  return path.join(getLogDirectory(), "tasks", taskType, `${taskId}.log`);
}

function writerState(): WriterState {
  globalThis.driveVisionLogWriter ??= {
    queue: [],
    scheduled: false,
    draining: false,
    waiters: [],
    sizes: new Map()
  };
  return globalThis.driveVisionLogWriter;
}

function enqueue(filePath: string, line: string): void {
  const state = writerState();
  state.queue.push({ filePath, line });
  scheduleDrain(state);
}

function scheduleDrain(state: WriterState): void {
  if (state.scheduled || state.draining) {
    return;
  }
  state.scheduled = true;
  setTimeout(() => {
    state.scheduled = false;
    void drainWriter(state);
  }, 0);
}

async function drainWriter(state: WriterState): Promise<void> {
  if (state.draining) {
    return;
  }
  state.draining = true;
  try {
    while (state.queue.length > 0) {
      const batch = state.queue.splice(0, WRITE_BATCH_SIZE);
      const grouped = new Map<string, string[]>();
      for (const item of batch) {
        const lines = grouped.get(item.filePath) ?? [];
        lines.push(item.line);
        grouped.set(item.filePath, lines);
      }
      for (const [filePath, lines] of grouped) {
        await appendBatch(filePath, lines.join(""), state);
      }
    }
  } catch (error) {
    console.error("Application log write failed", errorDetails(error));
  } finally {
    state.draining = false;
    if (state.queue.length > 0) {
      scheduleDrain(state);
    } else {
      for (const resolve of state.waiters.splice(0)) {
        resolve();
      }
    }
  }
}

async function appendBatch(
  filePath: string,
  content: string,
  state: WriterState
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const maxBytes =
    Math.max(1, Number(process.env.LOG_MAX_FILE_SIZE_MB) || DEFAULT_MAX_FILE_SIZE_MB) *
    1024 *
    1024;
  let size = state.sizes.get(filePath);
  if (size === undefined) {
    size = await fileSize(filePath);
  }
  const contentBytes = Buffer.byteLength(content);
  if (size > 0 && size + contentBytes > maxBytes) {
    await rotateFile(filePath);
    size = 0;
  }
  await appendFile(filePath, content, "utf8");
  state.sizes.set(filePath, size + contentBytes);
}

async function rotateFile(filePath: string): Promise<void> {
  const backups = Math.max(
    1,
    Number(process.env.LOG_BACKUP_COUNT) || DEFAULT_BACKUP_COUNT
  );
  await unlink(`${filePath}.${backups}`).catch(ignoreMissing);
  for (let index = backups - 1; index >= 1; index -= 1) {
    await rename(`${filePath}.${index}`, `${filePath}.${index + 1}`).catch(ignoreMissing);
  }
  await rename(filePath, `${filePath}.1`).catch(ignoreMissing);
}

async function flushLogWrites(): Promise<void> {
  const state = writerState();
  if ((!state.draining && state.queue.length === 0) || typeof window !== "undefined") {
    return;
  }
  await new Promise<void>((resolve) => {
    state.waiters.push(resolve);
    scheduleDrain(state);
  });
}

async function fileSize(filePath: string): Promise<number> {
  try {
    return (await stat(filePath)).size;
  } catch {
    return 0;
  }
}

async function readFileTail(
  filePath: string,
  maxBytes: number
): Promise<{ lines: string[]; bytes: number; truncated: boolean }> {
  let size = 0;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return { lines: [], bytes: 0, truncated: false };
  }
  if (size === 0) {
    return { lines: [], bytes: 0, truncated: false };
  }
  const start = Math.max(0, size - maxBytes);
  const length = size - start;
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      text = text.slice(text.indexOf("\n") + 1);
    }
    return {
      lines: text.split(/\r?\n/).filter(Boolean),
      bytes: length,
      truncated: start > 0
    };
  } finally {
    await handle.close();
  }
}

function parseLine(line: string, id: string): LogEntryView | null {
  try {
    const value = JSON.parse(line) as Partial<LogEntryView>;
    if (
      typeof value.created_at !== "string" ||
      typeof value.scope !== "string" ||
      typeof value.message !== "string" ||
      !LOG_LEVELS.includes(value.level as LogLevel)
    ) {
      return null;
    }
    return {
      id,
      created_at: value.created_at,
      level: value.level as LogLevel,
      scope: value.scope,
      task_type: value.task_type ?? null,
      task_id: value.task_id ?? null,
      message: value.message,
      details: stripStackFields(value.details ?? null)
    };
  } catch {
    return null;
  }
}

function emptyLevelCounts(): Record<LogLevel, number> {
  return {
    debug: 0,
    info: 0,
    warning: 0,
    error: 0
  };
}

function serializeEntry(entry: Record<string, unknown>): string {
  try {
    return JSON.stringify(entry);
  } catch {
    return JSON.stringify({
      ...entry,
      details: { value: String(entry.details) }
    });
  }
}

function failureLevel(error: unknown): LogLevel {
  if (!isAppError(error)) {
    return "error";
  }
  return error.code === "INTERNAL_ERROR" ? "error" : "warning";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripStackFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripStackFields);
  }
  if (
    !isRecord(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["stack", "stackTrace", "stack_trace"].includes(key))
      .map(([key, nested]) => [key, stripStackFields(nested)])
  );
}

function ignoreMissing(error: unknown): void {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  ) {
    return;
  }
  throw error;
}
