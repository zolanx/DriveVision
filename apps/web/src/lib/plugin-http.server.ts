import "server-only";
import {
  AppError,
  isUrlAllowedByPluginPermissions,
  type PluginHttpClient,
  type PluginHttpRequest,
  type PluginHttpResponse
} from "@drivevision/core";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 1 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const ALLOWED_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "referer",
  "user-agent"
]);

export function createPluginHttpClient(
  networkPermissions: readonly string[]
): PluginHttpClient {
  return {
    async request(input: PluginHttpRequest): Promise<PluginHttpResponse> {
      if (!isUrlAllowedByPluginPermissions(input.url, networkPermissions)) {
        throw new AppError(
          "PLUGIN_UNAUTHORIZED",
          "插件请求的地址未在清单中声明。"
        );
      }
      const method = input.method ?? "GET";
      if (method !== "GET" && method !== "POST") {
        throw new AppError("PLUGIN_INVALID_REQUEST", "插件 HTTP 方法不受支持。");
      }
      const headers = normalizeHeaders(input.headers);
      const body = input.body ?? undefined;
      if (body && Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
        throw new AppError("PLUGIN_INVALID_REQUEST", "插件请求体过大。");
      }
      const timeoutMs = Math.max(
        1_000,
        Math.min(MAX_TIMEOUT_MS, input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      );
      const maxBytes = Math.max(
        1,
        Math.min(MAX_RESPONSE_BYTES, input.maxBytes ?? MAX_RESPONSE_BYTES)
      );
      let response: Response;
      try {
        response = await fetch(input.url, {
          method,
          headers,
          body,
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        const timedOut = isTimeoutError(error);
        throw new AppError(
          timedOut ? "PLUGIN_HTTP_TIMEOUT" : "PLUGIN_UPSTREAM_ERROR",
          timedOut ? "插件网络请求超时。" : "插件网络请求失败。",
          {
            cause: error,
            retryable: true
          }
        );
      }
      if (response.status >= 300 && response.status < 400) {
        throw new AppError(
          "PLUGIN_UPSTREAM_ERROR",
          "插件网络请求发生了未授权重定向。",
          { retryable: false }
        );
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > maxBytes) {
        throw new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络响应过大。");
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > maxBytes) {
        throw new AppError("PLUGIN_UPSTREAM_ERROR", "插件网络响应过大。");
      }
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: buffer.toString("utf8")
      };
    }
  };
}

function normalizeHeaders(
  input: Record<string, string> | undefined
): Record<string, string> {
  if (!input) {
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input)) {
    const normalized = name.trim().toLowerCase();
    if (!ALLOWED_HEADERS.has(normalized)) {
      throw new AppError(
        "PLUGIN_INVALID_REQUEST",
        `插件不允许设置请求头 ${normalized}。`
      );
    }
    headers[normalized] = value.slice(0, 2_000);
  }
  return headers;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return true;
  }
  const cause = error.cause;
  return (
    cause instanceof Error &&
    (cause.name === "TimeoutError" ||
      cause.name === "AbortError" ||
      /timeout|超时/i.test(cause.message))
  );
}
