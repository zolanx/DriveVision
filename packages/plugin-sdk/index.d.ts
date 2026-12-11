export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export type WorkerHandler = (
  params: unknown,
  request: JsonRpcRequest,
  context: WorkerContext
) => unknown | Promise<unknown>;

export interface WorkerHost {
  call<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number }
  ): Promise<T>;
}

export interface WorkerContext {
  host: WorkerHost;
}

export interface WorkerServerOptions {
  methods: Record<string, WorkerHandler>;
}

export interface WorkerServer {
  start(): void;
  register(method: string, handler: WorkerHandler): void;
  host: WorkerHost;
}

export class PluginSdkError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown);
}

export function createWorkerServer(options: WorkerServerOptions): WorkerServer;
