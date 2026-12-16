import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AppError, isAppError, normalizeError } from "@drivevision/core";
import type { ApiResult } from "@drivevision/core";

const STATUS_BY_CODE: Record<string, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  CLOUD_CLIENT_AUTH_EXPIRED: 401,
  CLOUD_CLIENT_ACCOUNT_MISMATCH: 409,
  CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE: 409,
  DUPLICATE_SUBSCRIPTION: 409,
  INSPECTION_IN_PROGRESS: 409,
  ACCOUNT_IN_USE: 409,
  QUOTA_EXCEEDED: 409,
  NO_COMPATIBLE_CLOUD_ACCOUNT: 409,
  CLOUD_CLIENT_DISABLED: 409,
  PLUGIN_RUNNING: 409,
  PROVIDER_NOT_SUPPORTED: 422,
  CLOUD_CLIENT_NOT_SUPPORTED: 422,
  CATEGORY_UNRESOLVED: 422,
  SHARE_INVALID: 422,
  CANDIDATE_REJECTED: 422,
  SEARCH_NO_RESULT: 404,
  MEDIA_NOT_FOUND: 404,
  MEDIA_FILE_NOT_FOUND: 404,
  MEDIA_FILE_MISSING: 409,
  MEDIA_HAS_ACTIVE_SUBSCRIPTION: 409,
  REORGANIZE_IN_PROGRESS: 409,
  TASK_NOT_RUNNING: 409,
  TASK_CANCELLED: 409,
  TMDB_TIMEOUT: 504,
  SEARCH_TIMEOUT: 504,
  RATE_LIMITED: 429,
  MODEL_CONNECTION_TIMEOUT: 504,
  MODEL_CONNECTION_FAILED: 502,
  NOTIFICATION_CHANNEL_NOT_FOUND: 404,
  NOTIFICATION_CHANNEL_INVALID: 400,
  NOTIFICATION_SEND_FAILED: 502,
  NOTIFICATION_RATE_LIMITED: 429,
  PLUGIN_NOT_FOUND: 404,
  PLUGIN_NOT_INSTALLED: 409,
  PLUGIN_DEVELOPER_MODE_REQUIRED: 403,
  PLUGIN_PACKAGE_INVALID: 400,
  PLUGIN_PACKAGE_TOO_LARGE: 413,
  PLUGIN_VERSION_EXISTS: 409,
  PLUGIN_INVALID_REQUEST: 400,
  PLUGIN_UNAUTHORIZED: 403,
  PLUGIN_HTTP_BLOCKED: 403,
  PLUGIN_LOGIN_SESSION_EXPIRED: 409,
  PLUGIN_QUOTA_EXCEEDED: 409,
  PLUGIN_DATA_INVALID: 400,
  PLUGIN_UPSTREAM_ERROR: 502,
  PLUGIN_DISABLED: 409,
  PLUGIN_WORKER_TIMEOUT: 504,
  PLUGIN_WORKER_CRASHED: 502,
  PLUGIN_WORKER_UNAVAILABLE: 503,
  PLUGIN_WORKER_START_FAILED: 502,
  PLUGIN_WORKER_RESPONSE_TOO_LARGE: 502,
  PLUGIN_WORKER_ERROR: 502,
  CLOUD_CLIENT_UPSTREAM_ERROR: 502,
  METADATA_UPSTREAM_ERROR: 502,
  TMDB_UPSTREAM_ERROR: 502,
  TMDB_NOT_CONFIGURED: 400,
  SEARCH_UPSTREAM_ERROR: 502,
  SEARCH_INVALID_RESPONSE: 502
};

export function ok<T>(data: T, init?: ResponseInit): NextResponse<ApiResult<T>> {
  return NextResponse.json({ ok: true, data }, init);
}

export function fail(error: unknown): NextResponse<ApiResult<never>> {
  const normalized = normalizeError(error);
  const status = STATUS_BY_CODE[normalized.code] ?? 500;
  return NextResponse.json({ ok: false, error: normalized.toShape() }, { status });
}

export async function parseJson<T>(request: Request, parse: (value: unknown) => T): Promise<T> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    throw new AppError("VALIDATION_ERROR", "请求体必须是有效 JSON。");
  }
  try {
    return parse(payload);
  } catch (error) {
    const message =
      error instanceof ZodError
        ? error.issues[0]?.message ?? "请求参数不合法。"
        : "请求参数不合法。";
    throw new AppError("VALIDATION_ERROR", message, {
      details: isAppError(error) ? error.details : undefined,
      cause: error
    });
  }
}

export async function withApi<T>(handler: () => Promise<T>): Promise<NextResponse> {
  try {
    return ok(await handler());
  } catch (error) {
    return fail(error);
  }
}
