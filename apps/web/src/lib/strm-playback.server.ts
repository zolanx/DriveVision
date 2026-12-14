import {
  constantTimeEqual,
  hmacValue,
  isCloudClientStrmAvailable,
  type CloudDriveAdapter,
  type CloudStreamSource,
  type CloudClientId
} from "@drivevision/core";
import { Pool } from "pg";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import { createWebCloudDriveClient } from "./plugin-cloud-drive.server";
import { getCloudAccountCredential } from "./cloud-accounts.server";
import { applyCredentialAuth } from "./plugin-host-proxy.server";

type StrmPlaybackMode = "original" | "transcode";

interface StrmStreamRow {
  id: number;
  account_id: number;
  cloudClientId: CloudClientId;
  remote_file_id: string;
  remote_path: string;
  state: "present" | "missing" | "deleted";
}

interface CachedStreamEntry {
  file: StrmStreamRow;
  source: CloudStreamSource;
  expiresAt: number;
}

interface StrmStreamRowQueryResult {
  id: string | number;
  account_id: string | number;
  cloudClientId: CloudClientId;
  remote_file_id: string;
  remote_path: string;
  state: "present" | "missing" | "deleted";
}

export interface StrmPlaybackRequest {
  rawId: string;
  token: string;
  method: "GET" | "HEAD";
  headers: Headers;
  signal?: AbortSignal;
}

export interface StrmPlaybackResult {
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}

const SOURCE_CACHE_TTL_MS = 10 * 60_000;
const SOURCE_CACHE_MAX_ENTRIES = 500;
const FORWARDED_RESPONSE_HEADERS = [
  "accept-ranges",
  "content-length",
  "content-range",
  "etag",
  "last-modified"
] as const;
const FORWARDED_REQUEST_HEADERS = [
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since"
] as const;
const REFRESHABLE_UPSTREAM_STATUSES = new Set([401, 403, 412]);
const RANGE_CHUNK_SIZE = 10 * 1024 * 1024;
const RANGE_CONCURRENCY = 3;
const RANGE_READ_SIZE = 256 * 1024;
const RANGE_MAX_ATTEMPTS = 3;
const RANGE_READ_TIMEOUT_MS = 30_000;
const VIDEO_MIME_TYPES: Record<string, string> = {
  ".mkv": "video/x-matroska",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".wmv": "video/x-ms-wmv",
  ".ts": "video/mp2t",
  ".m2ts": "video/mp2t",
  ".webm": "video/webm",
  ".flv": "video/x-flv"
};

const sourceCache = new Map<string, CachedStreamEntry>();
const sourceRequests = new Map<string, Promise<CachedStreamEntry>>();

declare global {
  // eslint-disable-next-line no-var
  var driveVisionStrmPool: Pool | undefined;
}

export function clearStrmPlaybackCache(cloudFileId?: number): void {
  if (cloudFileId === undefined) {
    sourceCache.clear();
    sourceRequests.clear();
    return;
  }
  for (const key of sourceCache.keys()) {
    if (key.startsWith(`${cloudFileId}:`)) {
      sourceCache.delete(key);
    }
  }
  for (const key of sourceRequests.keys()) {
    if (key.startsWith(`${cloudFileId}:`)) {
      sourceRequests.delete(key);
    }
  }
}

export async function openStrmPlayback(
  input: StrmPlaybackRequest
): Promise<StrmPlaybackResult> {
  const idMatch = /^(\d+)(?:\.[a-z0-9]+)?$/i.exec(input.rawId);
  const cloudFileId = Number(idMatch?.[1]);
  if (!Number.isInteger(cloudFileId) || cloudFileId <= 0) {
    return errorResult(404, "STRM 文件不存在。");
  }
  if (!input.token || !verifyStrmToken(cloudFileId, input.token)) {
    return errorResult(403, "STRM 访问令牌无效。");
  }

  try {
    const playbackMode = await getStrmPlaybackMode();
    const resolved = await getStreamEntry(cloudFileId, playbackMode);
    let entry = resolved.entry;
    const probeRange =
      input.method === "GET"
        ? boundedProbeRange(input.headers.get("range"))
        : undefined;
    let upstream: Response;
    try {
      upstream = await fetchUpstream(input, entry.source, probeRange);
    } catch (error) {
      if (!resolved.reused || input.signal?.aborted) {
        throw error;
      }
      entry = await refreshStreamEntry(cloudFileId, playbackMode);
      upstream = await fetchUpstream(input, entry.source, probeRange);
    }

    if (
      REFRESHABLE_UPSTREAM_STATUSES.has(upstream.status) &&
      resolved.reused
    ) {
      await upstream.body?.cancel().catch(() => undefined);
      entry = await refreshStreamEntry(cloudFileId, playbackMode);
      upstream = await fetchUpstream(input, entry.source, probeRange);
    }

    if (
      !upstream.ok &&
      upstream.status !== 206 &&
      upstream.status !== 304 &&
      upstream.status !== 416
    ) {
      await upstream.body?.cancel().catch(() => undefined);
      console.error("STRM upstream request failed", {
        cloudFileId,
        status: upstream.status,
        host: new URL(entry.source.url).host,
        method: input.method
      });
      return errorResult(
        502,
        `网盘播放地址请求失败（HTTP ${upstream.status}）。`
      );
    }

    const headers = buildResponseHeaders(entry, upstream);
    if (input.method === "HEAD") {
      await upstream.body?.cancel().catch(() => undefined);
      return { status: upstream.status, headers, body: null };
    }

    const requestedRange = input.headers.get("range");
    const rangePlan = resolveStreamRange(requestedRange, upstream);
    if (rangePlan && shouldStreamInChunks(rangePlan)) {
      applyRangeResponseHeaders(headers, rangePlan, Boolean(requestedRange));
      let refreshPromise: Promise<CachedStreamEntry> | null = null;
      const refreshEntry = () => {
        if (!refreshPromise) {
          refreshPromise = refreshStreamEntry(
            cloudFileId,
            playbackMode
          ).finally(() => {
            refreshPromise = null;
          });
        }
        return refreshPromise;
      };
      return {
        status: requestedRange ? 206 : 200,
        headers,
        body: createRangeStream({
          plan: rangePlan,
          initialResponse: upstream,
          getSource: () => entry.source,
          refreshSource: async () => {
            entry = await refreshEntry();
            return entry.source;
          },
          signal: input.signal
        })
      };
    }
    return {
      status: upstream.status,
      headers,
      body: upstream.body
    };
  } catch (error) {
    if (error instanceof StrmPlaybackError) {
      return errorResult(error.status, error.message);
    }
    console.error("STRM playback proxy failed", {
      cloudFileId,
      error: error instanceof Error ? error.message : String(error)
    });
    return errorResult(
      502,
      error instanceof Error ? error.message : "网盘播放请求失败。"
    );
  }
}

export function strmCorsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-expose-headers":
      "Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified"
  };
}

export function strmOptionsHeaders(): Record<string, string> {
  return {
    ...strmCorsHeaders(),
    allow: "GET, HEAD, OPTIONS",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers":
      "Range, If-Range, If-None-Match, If-Modified-Since",
    "access-control-max-age": "86400"
  };
}

class StrmPlaybackError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "StrmPlaybackError";
    this.status = status;
  }
}

async function getStreamEntry(
  cloudFileId: number,
  playbackMode: StrmPlaybackMode
): Promise<{ entry: CachedStreamEntry; reused: boolean }> {
  const key = cacheKey(cloudFileId, playbackMode);
  const cached = sourceCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    sourceCache.delete(key);
    sourceCache.set(key, cached);
    return { entry: cached, reused: true };
  }
  if (cached) {
    sourceCache.delete(key);
  }

  const pending = sourceRequests.get(key);
  if (pending) {
    return { entry: await pending, reused: false };
  }

  const request = resolveStreamEntry(cloudFileId, playbackMode);
  sourceRequests.set(key, request);
  try {
    return { entry: await request, reused: false };
  } finally {
    sourceRequests.delete(key);
  }
}

async function refreshStreamEntry(
  cloudFileId: number,
  playbackMode: StrmPlaybackMode
): Promise<CachedStreamEntry> {
  const key = cacheKey(cloudFileId, playbackMode);
  sourceCache.delete(key);
  const request = resolveStreamEntry(cloudFileId, playbackMode);
  sourceRequests.set(key, request);
  try {
    return await request;
  } finally {
    sourceRequests.delete(key);
  }
}

async function resolveStreamEntry(
  cloudFileId: number,
  playbackMode: StrmPlaybackMode
): Promise<CachedStreamEntry> {
  const query = await getPool().query<StrmStreamRowQueryResult>(
    `select pf.id, pa.id as account_id,
            pa.cloud_client_id as "cloudClientId",
            pf.remote_file_id, pf.remote_path, pf.state
     from cloud_file pf
     join cloud_account pa on pa.id = pf.cloud_account_id
     where pf.id = $1`,
    [cloudFileId]
  );
  const row = query.rows[0];
  if (!row || row.state !== "present") {
    throw new StrmPlaybackError(404, "网盘文件不存在或已失效。");
  }
  const file: StrmStreamRow = {
    ...row,
    id: Number(row.id),
    account_id: Number(row.account_id)
  };
  await loadCloudClientDefinitions();
  if (!isCloudClientStrmAvailable(file.cloudClientId)) {
    throw new StrmPlaybackError(422, "当前网盘暂不支持 STRM 播放。");
  }

  const client = createWebCloudDriveClient({
    capabilityId: file.cloudClientId,
    accountId: file.account_id
  });
  const source = await resolveStreamSource(client, file, playbackMode);
  const authenticatedSource = await applyStreamAuth(
    source,
    file.account_id
  );
  const entry: CachedStreamEntry = {
    file,
    source: authenticatedSource,
    expiresAt: Date.now() + SOURCE_CACHE_TTL_MS
  };
  storeCacheEntry(cacheKey(cloudFileId, playbackMode), entry);
  return entry;
}

function storeCacheEntry(key: string, entry: CachedStreamEntry): void {
  sourceCache.delete(key);
  sourceCache.set(key, entry);
  while (sourceCache.size > SOURCE_CACHE_MAX_ENTRIES) {
    const oldestKey = sourceCache.keys().next().value;
    if (!oldestKey) {
      break;
    }
    sourceCache.delete(oldestKey);
  }
}

async function resolveStreamSource(
  client: CloudDriveAdapter,
  file: StrmStreamRow,
  playbackMode: StrmPlaybackMode
): Promise<CloudStreamSource> {
  if (playbackMode === "transcode" && client.getTranscodedStreamSource) {
    try {
      const transcoded = await client.getTranscodedStreamSource(
        file.remote_file_id
      );
      if (transcoded) {
        return transcoded;
      }
    } catch (error) {
      console.warn("STRM transcode source unavailable, falling back", {
        cloudFileId: file.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return client.getStreamSource(file.remote_file_id);
}

async function applyStreamAuth(
  source: CloudStreamSource,
  accountId: number
): Promise<CloudStreamSource> {
  if (!source.auth) {
    return source;
  }
  const account = await getCloudAccountCredential(accountId);
  const headers = new Headers(source.headers);
  const url = new URL(source.url);
  applyCredentialAuth({
    url,
    headers,
    auth: source.auth,
    credential: account.credential,
    credentialType: account.credentialType
  });
  return {
    ...source,
    url: url.toString(),
    headers: Object.fromEntries(headers.entries()),
    auth: undefined
  };
}

async function getStrmPlaybackMode(): Promise<StrmPlaybackMode> {
  const query = await getPool().query<{ value_json: unknown }>(
    "select value_json from app_setting where key = 'strmPlaybackMode'"
  );
  return query.rows[0]?.value_json === "transcode"
    ? "transcode"
    : "original";
}

function getPool(): Pool {
  if (globalThis.driveVisionStrmPool) {
    return globalThis.driveVisionStrmPool;
  }
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("缺少环境变量 DATABASE_URL。");
  }
  globalThis.driveVisionStrmPool = new Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
  return globalThis.driveVisionStrmPool;
}

function getCredentialEncryptionKey(): string {
  const value = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (!value) {
    throw new Error("缺少环境变量 CREDENTIAL_ENCRYPTION_KEY。");
  }
  return value;
}

function verifyStrmToken(cloudFileId: number, token: string): boolean {
  return constantTimeEqual(
    token,
    hmacValue(`strm:${cloudFileId}`, getCredentialEncryptionKey())
  );
}

function fetchUpstream(
  input: StrmPlaybackRequest,
  source: CloudStreamSource,
  rangeOverride?: string
): Promise<Response> {
  const headers = buildUpstreamHeaders(input, source);
  if (rangeOverride) {
    headers.range = rangeOverride;
  }
  return fetch(source.url, {
    method: input.method,
    headers,
    cache: "no-store",
    redirect: "follow",
    signal: input.signal
  });
}

function buildUpstreamHeaders(
  input: StrmPlaybackRequest,
  source: CloudStreamSource
): Record<string, string> {
  const headers: Record<string, string> = { ...source.headers };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = input.headers.get(name);
    if (value) {
      headers[name] = value;
    }
  }
  return headers;
}

function buildResponseHeaders(
  entry: CachedStreamEntry,
  upstream: Response
): Headers {
  const headers = new Headers(strmCorsHeaders());
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  if (!headers.has("accept-ranges")) {
    headers.set("accept-ranges", "bytes");
  }

  const upstreamContentType = upstream.headers.get("content-type");
  const contentType =
    entry.source.contentType ??
    (upstreamContentType && upstreamContentType !== "application/octet-stream"
      ? upstreamContentType
      : null) ??
    videoMimeType(entry.file.remote_path) ??
    "application/octet-stream";
  headers.set("content-type", contentType);
  headers.set(
    "content-disposition",
    inlineContentDisposition(
      responseFileName(entry.file.remote_path, entry.file.id, contentType)
    )
  );
  headers.set("cache-control", "private, max-age=300");
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

function applyRangeResponseHeaders(
  headers: Headers,
  plan: StrmRangePlan,
  hasRequestedRange: boolean
): void {
  if (!hasRequestedRange) {
    headers.delete("content-range");
    headers.set("content-length", String(plan.total));
    return;
  }
  headers.set(
    "content-range",
    `bytes ${plan.start}-${plan.end}/${plan.total}`
  );
  headers.set("content-length", String(plan.end - plan.start + 1));
}

function errorResult(status: number, message: string): StrmPlaybackResult {
  const headers = new Headers(strmCorsHeaders());
  headers.set("content-type", "text/plain; charset=utf-8");
  headers.set("cache-control", "no-store");
  return {
    status,
    headers,
    body: new Response(message).body
  };
}

function cacheKey(
  cloudFileId: number,
  playbackMode: StrmPlaybackMode
): string {
  return `${cloudFileId}:${playbackMode}`;
}

interface StrmRangePlan {
  start: number;
  end: number;
  total: number;
}

interface RangeChunk {
  index: number;
  start: number;
  end: number;
  length: number;
}

interface RangeStreamOptions {
  plan: StrmRangePlan;
  initialResponse: Response;
  getSource: () => CloudStreamSource;
  refreshSource: () => Promise<CloudStreamSource>;
  signal?: AbortSignal;
}

function boundedProbeRange(rangeHeader: string | null): string | undefined {
  if (!rangeHeader || rangeHeader.includes(",")) {
    return undefined;
  }
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return undefined;
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0) {
    return undefined;
  }
  const probeEnd = start + RANGE_CHUNK_SIZE - 1;
  if (match[2]) {
    const requestedEnd = Number(match[2]);
    if (
      Number.isSafeInteger(requestedEnd) &&
      requestedEnd >= start &&
      requestedEnd <= probeEnd
    ) {
      return undefined;
    }
  }
  return `bytes=${start}-${probeEnd}`;
}

function resolveStreamRange(
  rangeHeader: string | null,
  upstream: Response
): StrmRangePlan | null {
  if (rangeHeader?.includes(",")) {
    return null;
  }
  const contentRange = parseContentRange(
    upstream.headers.get("content-range")
  );
  let total = contentRange?.total ?? null;
  let upstreamStart = contentRange?.start ?? null;
  if (upstream.status === 200) {
    if (upstream.headers.get("accept-ranges")?.toLowerCase() !== "bytes") {
      return null;
    }
    const contentLength = Number(upstream.headers.get("content-length"));
    if (Number.isSafeInteger(contentLength) && contentLength > 0) {
      total = contentLength;
    }
    upstreamStart = 0;
  }
  if (total === null || total <= 0) {
    return null;
  }
  const requested = parseRequestRange(rangeHeader, total);
  if (!requested) {
    return null;
  }
  if (upstreamStart !== null && upstreamStart !== requested.start) {
    return null;
  }
  if (upstream.status === 200 && requested.start !== 0) {
    return null;
  }
  return {
    start: requested.start,
    end: requested.end,
    total
  };
}

function parseRequestRange(
  rangeHeader: string | null,
  total: number
): { start: number; end: number } | null {
  if (!rangeHeader) {
    return { start: 0, end: total - 1 };
  }
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return null;
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) {
    return null;
  }
  let end = total - 1;
  if (match[2]) {
    const requestedEnd = Number(match[2]);
    if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
      return null;
    }
    end = Math.min(requestedEnd, total - 1);
  }
  return { start, end };
}

function parseContentRange(
  value: string | null
): { start: number; end: number; total: number } | null {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value?.trim() ?? "");
  if (!match) {
    return null;
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}

function shouldStreamInChunks(plan: StrmRangePlan): boolean {
  return plan.end - plan.start + 1 > RANGE_CHUNK_SIZE;
}

function buildRangeChunks(plan: StrmRangePlan): RangeChunk[] {
  const chunks: RangeChunk[] = [];
  let index = 0;
  for (let start = plan.start; start <= plan.end; start += RANGE_CHUNK_SIZE) {
    const end = Math.min(start + RANGE_CHUNK_SIZE - 1, plan.end);
    chunks.push({
      index,
      start,
      end,
      length: end - start + 1
    });
    index += 1;
  }
  return chunks;
}

function createRangeStream(
  options: RangeStreamOptions
): ReadableStream<Uint8Array> {
  const chunks = buildRangeChunks(options.plan);
  const abort = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, abort.signal])
    : abort.signal;
  const bufferTasks = new Map<number, Promise<Uint8Array>>();
  let initialResponse: Response | null = options.initialResponse;
  let currentIndex = 0;
  let currentOffset = 0;
  let currentAttempts = 0;
  let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let buffered: Uint8Array | null = null;
  let bufferedOffset = 0;
  let finished = false;
  let refreshPromise: Promise<CloudStreamSource> | null = null;

  const refreshSource = () => {
    if (!refreshPromise) {
      refreshPromise = options.refreshSource().finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  };

  const abortAll = () => {
    abort.abort();
    currentReader?.cancel().catch(() => undefined);
    currentReader = null;
  };

  const fail = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    error: unknown
  ) => {
    if (finished) {
      return;
    }
    finished = true;
    abortAll();
    controller.error(
      error instanceof Error ? error : new Error(String(error))
    );
  };

  const openChunkResponse = async (
    index: number,
    offset: number
  ): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
    const chunk = chunks[index];
    if (!chunk) {
      throw new Error("无效的 STRM 分片。");
    }
    const start = chunk.start + offset;
    const expected = chunk.length - offset;
    if (expected <= 0) {
      throw new Error("无效的 STRM 分片。");
    }

    if (index === 0 && offset === 0 && initialResponse) {
      const response = initialResponse;
      initialResponse = null;
      const validation = validateChunkResponse(response, start);
      if (validation.ok && response.body) {
        return response.body.getReader();
      }
      await response.body?.cancel().catch(() => undefined);
    }

    let refreshAttempts = 0;
    let transientAttempts = 0;
    while (true) {
      if (signal.aborted) {
        throw abortReason(signal);
      }
      const source = options.getSource();
      let response: Response;
      try {
        response = await fetch(source.url, {
          method: "GET",
          headers: {
            ...source.headers,
            range: `bytes=${start}-${chunk.end}`
          },
          cache: "no-store",
          redirect: "follow",
          signal
        });
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }
        transientAttempts += 1;
        if (transientAttempts >= RANGE_MAX_ATTEMPTS) {
          throw error;
        }
        await delay(150 * transientAttempts, signal);
        continue;
      }
      if (
        REFRESHABLE_UPSTREAM_STATUSES.has(response.status) &&
        refreshAttempts < 1
      ) {
        await response.body?.cancel().catch(() => undefined);
        await refreshSource();
        refreshAttempts += 1;
        continue;
      }
      if (response.status === 416) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("网盘播放地址已过期或范围无效（HTTP 416）。");
      }
      const validation = validateChunkResponse(response, start);
      if (!validation.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 200 && start !== 0) {
          throw new Error("网盘不支持分片读取。");
        }
        throw new Error(validation.message);
      }
      return response.body.getReader();
    }
  };

  const downloadChunk = async (index: number): Promise<Uint8Array> => {
    const chunk = chunks[index];
    if (!chunk) {
      throw new Error("无效的 STRM 分片。");
    }
    const buffer = new Uint8Array(chunk.length);
    let received = 0;
    let attempts = 0;
    while (received < chunk.length) {
      if (signal.aborted) {
        throw abortReason(signal);
      }
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        reader = await openChunkResponse(index, received);
        while (received < chunk.length) {
          const { done, value } = await readWithTimeout(
            reader.read(),
            signal
          );
          if (done) {
            break;
          }
          const take = Math.min(value.byteLength, chunk.length - received);
          buffer.set(value.subarray(0, take), received);
          received += take;
          if (take < value.byteLength) {
            break;
          }
        }
        if (received < chunk.length) {
          throw new Error("网盘分片读取提前结束。");
        }
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }
        attempts += 1;
        if (attempts >= RANGE_MAX_ATTEMPTS) {
          throw error;
        }
        await delay(200 * attempts, signal);
      } finally {
        await reader?.cancel().catch(() => undefined);
      }
    }
    return buffer;
  };

  const ensurePrefetch = () => {
    if (finished) {
      return;
    }
    const lastIndex = Math.min(
      chunks.length - 1,
      currentIndex + RANGE_CONCURRENCY - 1
    );
    for (let index = currentIndex + 1; index <= lastIndex; index += 1) {
      if (bufferTasks.has(index)) {
        continue;
      }
      const task = downloadChunk(index);
      task.catch(() => undefined);
      bufferTasks.set(index, task);
    }
  };

  const openCurrentReader = async () => {
    if (currentReader || currentIndex >= chunks.length) {
      return;
    }
    currentReader = await openChunkResponse(currentIndex, currentOffset);
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      void openCurrentReader().catch((error) => fail(controller, error));
    },
    async pull(controller) {
      try {
        ensurePrefetch();
        while (!finished) {
          if (buffered) {
            if (bufferedOffset < buffered.byteLength) {
              const end = Math.min(
                bufferedOffset + RANGE_READ_SIZE,
                buffered.byteLength
              );
              const piece = buffered.subarray(bufferedOffset, end);
              bufferedOffset = end;
              controller.enqueue(piece);
              return;
            }
            buffered = null;
            bufferedOffset = 0;
            currentIndex += 1;
            ensurePrefetch();
            continue;
          }
          if (currentIndex >= chunks.length) {
            finished = true;
            abort.abort();
            controller.close();
            return;
          }
          const bufferedTask = bufferTasks.get(currentIndex);
          if (bufferedTask) {
            bufferTasks.delete(currentIndex);
            buffered = await bufferedTask;
            continue;
          }
          if (!currentReader) {
            await openCurrentReader();
          }
          if (!currentReader) {
            throw new Error("网盘未返回可读取的响应体。");
          }
          let readResult: ReadableStreamReadResult<Uint8Array>;
          try {
            readResult = await readWithTimeout(
              currentReader.read(),
              signal
            );
          } catch (error) {
            if (signal.aborted) {
              throw error;
            }
            await currentReader.cancel().catch(() => undefined);
            currentReader = null;
            currentAttempts += 1;
            if (currentAttempts >= RANGE_MAX_ATTEMPTS) {
              throw error;
            }
            await delay(200 * currentAttempts, signal);
            continue;
          }
          const { done, value } = readResult;
          if (done) {
            await currentReader.cancel().catch(() => undefined);
            currentReader = null;
            const chunk = chunks[currentIndex];
            if (!chunk) {
              throw new Error("无效的 STRM 分片。");
            }
            if (currentOffset < chunk.length) {
              currentAttempts += 1;
              if (currentAttempts >= RANGE_MAX_ATTEMPTS) {
                throw new Error("网盘分片读取提前结束。");
              }
              await delay(150 * currentAttempts, signal);
              continue;
            }
            currentIndex += 1;
            currentOffset = 0;
            currentAttempts = 0;
            ensurePrefetch();
            continue;
          }
          const chunk = chunks[currentIndex];
          if (!chunk) {
            throw new Error("无效的 STRM 分片。");
          }
          const take = Math.min(value.byteLength, chunk.length - currentOffset);
          if (take <= 0) {
            continue;
          }
          currentOffset += take;
          controller.enqueue(
            take === value.byteLength ? value : value.subarray(0, take)
          );
          return;
        }
      } catch (error) {
        fail(controller, error);
      }
    },
    cancel() {
      finished = true;
      abortAll();
    }
  });
}

function validateChunkResponse(
  response: Response,
  start: number
): { ok: boolean; message: string } {
  if (response.status === 206) {
    const contentRange = parseContentRange(
      response.headers.get("content-range")
    );
    if (!contentRange || contentRange.start !== start) {
      return { ok: false, message: "网盘返回了错误的分片范围。" };
    }
    return { ok: true, message: "" };
  }
  if (response.status === 200 && start === 0) {
    return { ok: true, message: "" };
  }
  return {
    ok: false,
    message: `网盘播放地址请求失败（HTTP ${response.status}）。`
  };
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("STRM 播放请求已取消。");
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function readWithTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("网盘分片读取超时。"));
    }, RANGE_READ_TIMEOUT_MS);
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}

function videoMimeType(fileName: string): string | null {
  const match = /(\.[a-z0-9]+)$/i.exec(fileName);
  return match?.[1]
    ? VIDEO_MIME_TYPES[match[1].toLowerCase()] ?? null
    : null;
}

function responseFileName(
  remotePath: string,
  cloudFileId: number,
  contentType: string
): string {
  const original =
    remotePath.split(/[\\/]/).filter(Boolean).pop() ?? `strm-${cloudFileId}`;
  const extension =
    contentType === "video/mp4"
      ? ".mp4"
      : contentType === "video/x-matroska"
        ? ".mkv"
        : "";
  if (!extension || original.toLowerCase().endsWith(extension)) {
    return original;
  }
  const stem = original.replace(/\.[^.]+$/, "") || `strm-${cloudFileId}`;
  return `${stem}${extension}`;
}

function inlineContentDisposition(fileName: string): string {
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `inline; filename*=UTF-8''${encoded}`;
}
