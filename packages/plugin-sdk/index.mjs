import { createInterface } from "node:readline";

const JSON_RPC_VERSION = "2.0";
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;
const HOST_CALL_ERROR = -32000;
const DEFAULT_HOST_TIMEOUT_MS = 30_000;

export class PluginSdkError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = "PluginSdkError";
    this.code = code;
    this.data = data;
  }
}

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function failure(id, code, message, data) {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id: id ?? null,
    error: {
      code,
      message,
      ...(data === undefined ? {} : { data })
    }
  };
}

function errorPayload(error) {
  if (error instanceof PluginSdkError) {
    return failure(
      null,
      error.code,
      error.message,
      error.data
    ).error;
  }
  if (error instanceof Error) {
    return failure(null, INTERNAL_ERROR, error.message).error;
  }
  return failure(null, INTERNAL_ERROR, "插件执行失败。").error;
}

export function createWorkerServer(options) {
  const methods = new Map(Object.entries(options?.methods ?? {}));
  const hostCalls = new Map();
  let nextHostCallId = 1;
  let started = false;

  function register(method, handler) {
    if (typeof handler !== "function") {
      throw new TypeError(`插件方法 ${method} 必须是函数。`);
    }
    methods.set(method, handler);
  }

  function hostCall(method, params, options = {}) {
    const id = `host:${nextHostCallId}`;
    nextHostCallId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        hostCalls.delete(id);
        reject(
          new PluginSdkError(
            HOST_CALL_ERROR,
            `宿主调用超时：${method}`
          )
        );
      }, options.timeoutMs ?? DEFAULT_HOST_TIMEOUT_MS);
      hostCalls.set(id, { resolve, reject, timer });
      writeMessage({
        jsonrpc: JSON_RPC_VERSION,
        id,
        method: "host.call",
        params: {
          method,
          params: params ?? {}
        }
      });
    });
  }

  const context = {
    host: {
      call: hostCall
    }
  };

  function handleHostResponse(message) {
    const pending = hostCalls.get(String(message.id));
    if (!pending) {
      return;
    }
    hostCalls.delete(String(message.id));
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(
        new PluginSdkError(
          HOST_CALL_ERROR,
          message.error.message ?? "宿主调用失败。",
          message.error.data
        )
      );
      return;
    }
    pending.resolve(message.result ?? null);
  }

  async function handle(request) {
    if (
      !request ||
      typeof request !== "object" ||
      request.jsonrpc !== JSON_RPC_VERSION ||
      typeof request.method !== "string"
    ) {
      return failure(null, INVALID_REQUEST, "无效的 JSON-RPC 请求。");
    }
    const handler = methods.get(request.method);
    if (!handler) {
      return failure(
        request.id,
        METHOD_NOT_FOUND,
        `插件没有实现方法：${request.method}`
      );
    }
    if (request.id === undefined) {
      await handler(request.params ?? {}, request, context);
      return null;
    }
    try {
      const result = await handler(request.params ?? {}, request, context);
      return {
        jsonrpc: JSON_RPC_VERSION,
        id: request.id,
        result: result === undefined ? null : result
      };
    } catch (error) {
      return {
        jsonrpc: JSON_RPC_VERSION,
        id: request.id,
        error: errorPayload(error)
      };
    }
  }

  function start() {
    if (started) {
      return;
    }
    started = true;
    for (const method of ["log", "info", "debug"]) {
      console[method] = (...args) => {
        console.error(...args);
      };
    }
    const input = createInterface({
      input: process.stdin,
      crlfDelay: Infinity
    });
    let chain = Promise.resolve();
    input.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      let request;
      try {
        request = JSON.parse(trimmed);
      } catch {
        writeMessage(failure(null, PARSE_ERROR, "请求不是有效 JSON。"));
        return;
      }
      if (
        request &&
        typeof request.id === "string" &&
        request.id.startsWith("host:") &&
        ("result" in request || "error" in request)
      ) {
        handleHostResponse(request);
        return;
      }
      chain = chain.then(async () => {
        const response = await handle(request);
        if (response) {
          writeMessage(response);
        }
      });
    });
    input.on("close", () => {
      process.exit(0);
    });
    process.on("uncaughtException", (error) => {
      process.stderr.write(
        `[plugin-sdk] uncaught exception: ${error?.stack ?? error}\n`
      );
      process.exit(1);
    });
    process.on("unhandledRejection", (error) => {
      process.stderr.write(
        `[plugin-sdk] unhandled rejection: ${error?.stack ?? error}\n`
      );
      process.exit(1);
    });
  }

  return {
    start,
    register,
    host: context.host
  };
}
