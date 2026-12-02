import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

/**
 * A stable local MCP endpoint for one live session (AD-12). The CLI is given only this endpoint
 * and its own Bearer token. The host mints a new loopback URL and token for every run, so the
 * proxy forwards each request to the target it was last pointed at (the core picks it: a warm
 * process keeps the one it opened with) and rejects calls outside a turn.
 *
 * It is a thin forwarder, not an MCP server: it relays method, path, body, and the response stream. Of a tool call it
 * reads only the tool's name, never its arguments or result (`toolCalled`).
 */

/** Where the current turn's MCP calls go: the host's loopback URL and the headers it expects. */
export type McpTarget = {
  url: string;
  headers: Readonly<Record<string, string>>;
};

export type StartMcpProxyOptions = {
  /**
   * Deadline for each forwarded `tools/call`, in ms; other requests have none. Absent: no deadline.
   * A CLI whose MCP client gives up on a call without hanging up needs one just under its own
   * limit: otherwise the host keeps the work running while the model sees a timeout and starts it again.
   */
  callDeadlineMs?: number;
};

export type McpProxy = {
  /** The endpoint to hand to the CLI. */
  readonly url: string;
  /** The Bearer token the CLI must present. */
  readonly token: string;
  /** Replaces the target at a turn start. Calls still running against the old target end. */
  setTarget(target: McpTarget): void;
  /** Rejects every call until the next `setTarget`. Calls still running end. */
  clearTarget(): void;
  /**
   * Whether the turn's tools include the host's `process` tool, which polls a command `exec` moved to the background.
   * The tool error of a call the deadline stopped advises the background only then: with `process` denied the model
   * cannot follow that advice, and it ran the command again and again until the turn timed out (issue #150). Unset:
   * not offered.
   */
  setBackgroundTool(offered: boolean): void;
  /**
   * Whether a `tools/call` of the tool `name` was forwarded since the target was last set or cleared (a turn's start
   * or end): the core's check that a run with an outputSchema called `structured_output` (#154).
   */
  toolCalled(name: string): boolean;
  /** Stops the server, ends running calls, and frees the port. Safe to call twice. */
  close(): Promise<void>;
};

const PROXY_PATH = "/mcp";

/** Headers that describe one hop, not the message. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Request headers the proxy never copies: its own auth, framing the fetch recomputes, browser and proxy context. */
const REQUEST_DROP = new Set([
  "authorization",
  "host",
  "content-length",
  "accept-encoding",
  "cookie",
  "origin",
  "referer",
  "forwarded",
  "via",
  "x-real-ip",
  "proxy-connection",
]);

/** Header prefixes the proxy never copies: the host's own `x-openclaw-*` headers come only from the turn's target. */
const REQUEST_DROP_PREFIXES = ["x-openclaw-", "x-forwarded-"];

/** Response headers the proxy never copies: fetch already decoded the body. */
const RESPONSE_DROP = new Set(["content-length", "content-encoding"]);

const digest = (value: string) => createHash("sha256").update(value).digest();

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqual(digest(match[1]!), digest(token));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** One JSON-RPC request of a body: its id (null for a notification), whether it is a `tools/call`, and that call's tool. */
type RequestInfo = { id: string | number | null; call: boolean; tool?: string };

/**
 * The requests in a body: one for a single request, one per element for a batch (the host accepts
 * batches). Only the method name and a call's tool name are read, never its arguments.
 */
function requestsOf(body: Buffer): { batch: boolean; requests: RequestInfo[] } {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    const one = (value: unknown): RequestInfo => {
      const record = value && typeof value === "object" ? (value as { id?: unknown; method?: unknown; params?: unknown }) : {};
      const call = record.method === "tools/call";
      const tool = call && record.params && typeof record.params === "object" ? (record.params as { name?: unknown }).name : undefined;
      return {
        id: typeof record.id === "string" || typeof record.id === "number" ? record.id : null,
        call,
        ...(typeof tool === "string" ? { tool } : {}),
      };
    };
    return Array.isArray(parsed) ? { batch: true, requests: parsed.map(one) } : { batch: false, requests: [one(parsed)] };
  } catch {
    return { batch: false, requests: [] };
  }
}

/**
 * Whether a body is a response that already carries real data: anything but whitespace and SSE
 * comment lines (the host's keepalive frames).
 */
function carriesData(chunk: Buffer): boolean {
  return chunk
    .toString("utf8")
    .split("\n")
    .some((line) => line.trim() !== "" && !line.startsWith(":"));
}

/**
 * The text the model reads when a call hit the deadline. It points to the background only when the turn offers the
 * `process` tool that polls it; otherwise no tool can run the call longer, so it says not to run it again.
 */
function deadlineMessage(ms: number, backgroundTool: boolean): string {
  const stopped = `This tool call ran longer than ${Math.round(ms / 1000)} seconds, the longest the CLI waits for one call, so it was stopped and the work it started was cancelled.`;
  return backgroundTool
    ? `${stopped} Do not run it again the same way: start a long command in the background (exec with background or yieldMs) and poll it with the process tool.`
    : `${stopped} No tool in this chat can run it in the background, so do not run it again: tell the user it was stopped because it ran too long.`;
}

/**
 * The text for a call inside a batch. One timer covers the whole batch, so a call in it may have
 * finished already: the proxy cannot say it was stopped, only that its status is unknown.
 */
function batchDeadlineMessage(ms: number): string {
  return `The batch this call was in ran longer than ${Math.round(ms / 1000)} seconds, so it was cut off and the status of this call is unknown: it may have finished or been cancelled. Check what it did before running it again.`;
}

/**
 * The body that answers a request the deadline cut off, or undefined for a batch of notifications
 * only (JSON-RPC: no body). A batch is answered as a batch. Stopping the upstream request ends all
 * of it, so every request with an id gets an answer: a `tools/call` a tool error that only says
 * its status is unknown (one timer covers the batch, so it may have finished), any other request a
 * JSON-RPC error.
 */
function expiredPayload(
  parsedBody: { batch: boolean; requests: RequestInfo[] },
  id: string | number | null,
  ms: number,
  backgroundTool: boolean,
): string | undefined {
  const toolError = (requestId: string | number | null, text: string) => ({
    jsonrpc: "2.0",
    id: requestId,
    result: { isError: true, content: [{ type: "text", text }] },
  });
  const answered = parsedBody.requests.filter((request) => request.id !== null);
  if (parsedBody.batch && answered.length === 0) return undefined;
  return JSON.stringify(
    parsedBody.batch
      ? answered.map((request) =>
          request.call
            ? toolError(request.id, batchDeadlineMessage(ms))
            : { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "The batch was cut off because one of its tool calls ran too long." } },
        )
      : toolError(id, deadlineMessage(ms, backgroundTool)),
  );
}

/** The target keeps its own path and query; the CLI's subpath and query are merged onto them. */
function upstreamUrl(targetUrl: string, incoming: URL): URL {
  const url = new URL(targetUrl);
  url.pathname = trimTrailingSlashes(url.pathname) + incoming.pathname.slice(PROXY_PATH.length);
  for (const [name, value] of incoming.searchParams) url.searchParams.append(name, value);
  return url;
}

/** The upstream response headers worth relaying. */
function relayedHeaders(upstream: Headers): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  upstream.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (!HOP_BY_HOP.has(lower) && !RESPONSE_DROP.has(lower) && lower !== "set-cookie") headers[name] = value;
  });
  return headers;
}

function reject(res: ServerResponse, status: number, message: string, id: string | number | null = null): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id }));
}

function forwardedHeaders(req: IncomingMessage, target: McpTarget): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || REQUEST_DROP.has(lower)) continue;
    if (REQUEST_DROP_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  for (const [name, value] of Object.entries(target.headers)) headers.set(name, value);
  // The response is relayed as the fetch decoded it.
  headers.set("accept-encoding", "identity");
  return headers;
}

/** Starts the proxy on `127.0.0.1` with a random port and a random Bearer token. */
export async function startMcpProxy(options: StartMcpProxyOptions = {}): Promise<McpProxy> {
  const callDeadlineMs = options.callDeadlineMs;
  const token = randomBytes(32).toString("hex");
  let target: McpTarget | undefined;
  let backgroundTool = false;
  /** The tools called since the target was last set or cleared. */
  const called = new Set<string>();
  let closed = false;
  /** Calls running against a target; they end when the target changes or the proxy closes. */
  const running = new Set<AbortController>();

  const endRunning = () => {
    for (const controller of running) controller.abort();
    running.clear();
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!tokenMatches(req.headers.authorization, token)) {
      req.resume();
      return reject(res, 401, "Unauthorized.");
    }
    const incoming = new URL(req.url ?? "/", "http://127.0.0.1");
    if (incoming.pathname !== PROXY_PATH && !incoming.pathname.startsWith(`${PROXY_PATH}/`)) {
      req.resume();
      return reject(res, 404, "Not found.");
    }
    const body = await readBody(req);
    const parsedBody = requestsOf(body);
    // The id of a single request, so an error answers the right call; null for a batch or no JSON.
    const id = !parsedBody.batch && parsedBody.requests.length === 1 ? parsedBody.requests[0]!.id : null;
    // Read after the body: the turn may have ended while the request was arriving.
    const current = target;
    if (!current) return reject(res, 503, "OpenClaw tools are not available outside a turn.", id);
    for (const request of parsedBody.requests) if (request.tool !== undefined) called.add(request.tool);
    const controller = new AbortController();
    running.add(controller);
    // A tool call gets a deadline just under the CLI's own; on expiry the upstream request is
    // aborted (the host then stops the work) and the CLI gets a tool error it can act on.
    let expired = false;
    let eventStream = false;
    let relayed: Readable | undefined;
    // A response that already carries data is final or on its way: the deadline then leaves it alone.
    let relayedData = false;
    const deadline = callDeadlineMs !== undefined && parsedBody.requests.some((request) => request.call)
      ? setTimeout(() => {
          if (relayedData) return;
          expired = true;
          relayed?.unpipe(res);
          controller.abort();
          answerExpired();
        }, callDeadlineMs)
      : undefined;
    function answerExpired() {
      if (res.writableEnded || res.destroyed) return;
      const payload = expiredPayload(parsedBody, id, callDeadlineMs ?? 0, backgroundTool);
      if (payload === undefined) {
        if (!res.headersSent) res.writeHead(202);
        return void res.end();
      }
      // Keepalive frames may already have started the response: only the body is left to write.
      if (!res.headersSent) res.writeHead(200, { "Content-Type": eventStream ? "text/event-stream" : "application/json" });
      res.end(eventStream ? `event: message\ndata: ${payload}\n\n` : payload);
    }
    // The CLI hung up: stop the upstream call.
    res.on("close", () => {
      clearTimeout(deadline);
      if (!res.writableEnded) controller.abort();
      running.delete(controller);
    });
    try {
      const upstream = await fetch(upstreamUrl(current.url, incoming), {
        method: req.method ?? "POST",
        headers: forwardedHeaders(req, current),
        ...(body.length > 0 && req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(body) } : {}),
        signal: controller.signal,
      });
      eventStream = (upstream.headers.get("content-type") ?? "").includes("text/event-stream");
      if (expired) return;
      res.writeHead(upstream.status, relayedHeaders(upstream.headers));
      if (!upstream.body) return void res.end();
      const stream = Readable.fromWeb(upstream.body as never);
      relayed = stream;
      stream.on("data", (chunk: Uint8Array) => {
        if (!relayedData && carriesData(Buffer.from(chunk))) relayedData = true;
      });
      stream.on("error", () => (expired ? answerExpired() : res.destroy()));
      stream.pipe(res, { end: false });
      stream.on("end", () => {
        if (!expired) res.end();
      });
    } catch (error) {
      if (expired) return;
      if (controller.signal.aborted) return void res.destroy();
      const reason = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
      reject(res, 502, `OpenClaw's tool endpoint is unreachable: ${reason}`, id);
    }
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => reject(res, 500, "The MCP proxy failed."));
  });
  // Calls are long (a tool may run for minutes); the host's timers decide when a turn ends.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  await new Promise<void>((resolve, reject_) => {
    server.once("error", reject_);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject_);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${port}${PROXY_PATH}`,
    token,
    setTarget(next) {
      if (closed) return;
      endRunning();
      called.clear();
      target = { url: next.url, headers: { ...next.headers } };
    },
    clearTarget() {
      target = undefined;
      called.clear();
      endRunning();
    },
    setBackgroundTool(offered) {
      backgroundTool = offered;
    },
    toolCalled(name) {
      return called.has(name);
    },
    close() {
      closed = true;
      target = undefined;
      closing ??= new Promise<void>((resolve) => {
        endRunning();
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}

/** How long `listToolNames` waits for the host. */
const LIST_TIMEOUT_MS = 5_000;

/**
 * The names of the tools the host offers for the current turn, from a `tools/list` against its
 * loopback. Undefined when it cannot be read: callers then assume nothing is offered. This is what
 * the CLI itself will see, after all of OpenClaw's tool policy.
 */
export async function listToolNames(target: McpTarget, signal?: AbortSignal): Promise<string[] | undefined> {
  try {
    const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const res = await fetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...target.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return undefined;
    const text = (await res.text()).trim();
    // JSON, or an event stream whose `data:` line holds it (tool descriptions may contain "data:").
    const json = text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data:"))?.slice(5);
    const tools = (JSON.parse(json ?? "") as { result?: { tools?: Array<{ name?: unknown }> } }).result?.tools;
    return Array.isArray(tools) ? tools.flatMap((tool) => (typeof tool.name === "string" ? [tool.name] : [])) : undefined;
  } catch {
    return undefined;
  }
}

/** Linear: a pattern like `/\/+$/` backtracks quadratically on a long run of slashes. */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}
