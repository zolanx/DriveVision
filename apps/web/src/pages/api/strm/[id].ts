import { Readable } from "node:stream";
import type { NextApiRequest, NextApiResponse } from "next";
import {
  openStrmPlayback,
  strmOptionsHeaders
} from "@/lib/strm-playback.server";

export const config = {
  api: {
    responseLimit: false
  }
};

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse
) {
  if (request.method === "OPTIONS") {
    for (const [name, value] of Object.entries(strmOptionsHeaders())) {
      response.setHeader(name, value);
    }
    response.status(204).end();
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD, OPTIONS");
    response.status(405).send("Method Not Allowed");
    return;
  }

  const rawId = Array.isArray(request.query.id)
    ? request.query.id[0]
    : request.query.id;
  const token =
    new URL(request.url ?? "", "http://localhost").searchParams.get("token") ??
    "";
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.on("aborted", abort);
  response.on("close", abort);

  const result = await openStrmPlayback({
    rawId: rawId ?? "",
    token,
    method: request.method,
    headers: toHeaders(request),
    signal: controller.signal
  });
  response.statusCode = result.status;
  for (const [name, value] of result.headers) {
    response.setHeader(name, value);
  }
  if (request.method === "HEAD" || !result.body) {
    await result.body?.cancel().catch(() => undefined);
    response.end();
    return;
  }

  const stream = Readable.fromWeb(
    result.body as Parameters<typeof Readable.fromWeb>[0]
  );
  stream.on("error", (error) => {
    console.error("STRM response stream failed", {
      cloudFileId: rawId,
      error: error instanceof Error ? error.message : String(error)
    });
    if (!response.writableEnded) {
      response.destroy(error);
    }
  });
  response.on("close", () => {
    stream.destroy();
  });
  stream.pipe(response);
}

function toHeaders(request: NextApiRequest): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) {
      continue;
    }
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}
