import type { ApiErrorShape } from "./types";

const RETRYABLE = new Set([
  "CLOUD_CLIENT_UPSTREAM_ERROR",
  "PLUGIN_WORKER_TIMEOUT",
  "PLUGIN_WORKER_CRASHED",
  "PLUGIN_WORKER_UNAVAILABLE",
  "PLUGIN_WORKER_START_FAILED",
  "METADATA_UPSTREAM_ERROR",
  "TMDB_UPSTREAM_ERROR",
  "TMDB_TIMEOUT",
  "SEARCH_TIMEOUT",
  "SEARCH_UPSTREAM_ERROR",
  "SEARCH_INVALID_RESPONSE",
  "RATE_LIMITED",
  "INTERNAL_ERROR"
]);

export class AppError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;

  constructor(
    code: string,
    message: string,
    options: { details?: unknown; retryable?: boolean; retryAfterSeconds?: number; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
    this.retryAfterSeconds = options.retryAfterSeconds;
  }

  toShape(): ApiErrorShape {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: this.retryAfterSeconds })
    };
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return new AppError("INTERNAL_ERROR", "请求超时，请稍后重试。", { retryable: true, cause: error });
  }
  if (error instanceof Error) {
    return new AppError("INTERNAL_ERROR", "服务端暂时无法处理该请求。", {
      cause: error,
      retryable: true
    });
  }
  return new AppError("INTERNAL_ERROR", "服务端暂时无法处理该请求。", { retryable: true });
}

export function errorMessage(error: unknown): string {
  return isAppError(error) ? error.message : "服务端暂时无法处理该请求。";
}
