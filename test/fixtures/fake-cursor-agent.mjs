#!/usr/bin/env node
// A stand-in for `cursor-agent` that speaks just enough ACP for tests. It is not Cursor: it
// proves the plugin's own wiring (spawn, handshake, mode, resume, streaming, abort) on a host
// without a Cursor login. Behavior is steered by env vars and by the prompt text.
//
//   FAKE_CURSOR_LOGGED_IN=0     `status` reports "Not logged in"
//   FAKE_CURSOR_STATUS_TEXT=<t> `status` prints <t> and exits 0 (e.g. cursor-agent 2026.11.11's degraded "Logged in (unable to fetch
//                               user details)"); FAKE_CURSOR_LOGGED_IN=0 still wins. Every `status` run logs `{method:"status", keyed}`
//   FAKE_CURSOR_KEY_CACHE=1     like cursor-agent 2026.11.11: any run with CURSOR_API_KEY writes `cursor/auth.json` (a hash of the key, never
//                               the key) under XDG_CONFIG_HOME (default `$HOME/.config`); `status` then answers from that file (logged in
//                               when it holds a key) instead of FAKE_CURSOR_LOGGED_IN; `initialize` logs its `cachedKeyHash`
//   FAKE_CURSOR_NO_ASK_MODE=1   the agent lists no "ask" mode
//   FAKE_CURSOR_START_MODE=<id> the mode a session starts in (default "agent"); prompt "[[mode]]" replies "mode:<current mode>"
//   FAKE_CURSOR_LOG=<file>      append one JSON line per request the agent receives (with `t`, the epoch ms, and `pid`, the process that
//                               logged it; a `worker` line's `pid` is the worker's); the `initialize` line also carries
//                               the process `argv`, CURSOR_CONFIG_DIR/CURSOR_DATA_DIR/XDG_CONFIG_HOME, `keyed`, and `keyHash` (8 hex of the key's sha256)
//   FAKE_CURSOR_LOG_END=1       also log a `prompt/end` line when a prompt ends
//   FAKE_CURSOR_PROMPT_ERROR=<json string>  every session/prompt answers with the decoded string as its one and only reply chunk,
//                               then end_turn, like "[[error-json:...]]" for prompts the test does not write (a host's own request)
//   FAKE_CURSOR_USAGE=1|<json> session/prompt answers with a small ACP usage, or with this JSON as its usage
//                               (a prompt's own last "[[usage:<json>]]" wins for that turn)
//   FAKE_CURSOR_VERSION=<text>  what `--version` prints (default "2026.10.14-fake")
//   FAKE_CURSOR_VERSION_EXIT=<n> `--version` exits with this code after printing
//   FAKE_CURSOR_ABOUT=ok|invalid|unknown  what `about` answers when CURSOR_API_KEY is set (default "ok": a `User Email` line;
//                               "invalid": Cursor's older refusal; "unknown": "User Email  Not logged in", as cursor-agent 2026.11.11 prints for a
//                               refused key); without a key it says "Not logged in".
//                               `about` logs `{method:"about", argv, keyed}` to FAKE_CURSOR_LOG (never the key); a FAKE_CURSOR_ABOUT_COUNT
//                               file counts the runs, and FAKE_CURSOR_ABOUT_THEN=<answer> is the answer from the second run on
//   FAKE_CURSOR_DEFAULT_MODEL=m the exact model ID a new session starts with (default "default[]", Cursor's Auto)
//   FAKE_CURSOR_MODEL_SURFACE=s how the agent reports its models: "both" (default; the `models` state and a
//                               configOptions select, like cursor-agent), "state" (only `models`, switched
//                               with session/set_model), or "options" (only the configOptions select)
//   FAKE_CURSOR_NO_MODELS=1     the agent reports no models at all
//   FAKE_CURSOR_MODELS=<json>   replaces the model list: an array of {modelId, name}, like the default list below
//   FAKE_CURSOR_IGNORE_CANCEL=1 session/cancel does nothing
//   FAKE_CURSOR_IGNORE_TERM=1   SIGTERM does nothing (only SIGKILL stops the process)
//   FAKE_CURSOR_IGNORE_STDIN_EOF=1  the process stays up when stdin closes
//   FAKE_CURSOR_NO_INIT=1       `initialize` is never answered (a hanging handshake)
//   FAKE_CURSOR_STORE=<dir>     a chat store, like a Cursor home: `session/new` saves the session as a file there
//                               (with a unique ID), every prompt is appended to it, and `session/load` of an ID with
//                               no file fails with "Invalid params". Point two agents at two dirs to model two homes.
//   FAKE_CURSOR_CAPS=<json>     shallow-merged into `initialize`'s agentCapabilities (default: the real report, `loadSession`,
//                               `mcpCapabilities{http,sse}`, `promptCapabilities{image}`); e.g. {"mcpCapabilities":{"http":false}}
//   FAKE_CURSOR_AUTH_METHODS=<json> replaces `initialize`'s authMethods (default `[{id:"cursor_login"}]`); `null` reports none at all
//   (session/new also creates `<CURSOR_CONFIG_DIR>/acp-sessions/<id>`, like Cursor)
//   FAKE_CURSOR_LOAD_ERROR=<json> `session/load` fails with the JSON-RPC error {code, message, data?}
//   FAKE_CURSOR_NEW_ERROR=<json> `session/new` fails with the JSON-RPC error {code, message, data?}
//   FAKE_CURSOR_LOAD_CRASH=1    the process exits while `session/load` runs
//   FAKE_CURSOR_WORKER=1        `session/new` starts a child process like Cursor's `worker-server`: not detached, so it shares the
//                               agent's process group and outlives the agent when only the agent is stopped. It is logged as
//                               `{event:"worker", pid}` in FAKE_CURSOR_LOG. It exits by itself after FAKE_CURSOR_WORKER_LIFETIME_MS (default 120000).
//   FAKE_CURSOR_WORKER_IGNORE_TERM=1  the worker ignores SIGTERM (only SIGKILL stops it)
//   FAKE_CURSOR_SESSION_ID=<id> `session/new` names its chat <id> (default: a new `fake-session-<8 hex>` per chat)
//   FAKE_CURSOR_LOAD_RENAMES=1  `session/load` answers with `sessionId: "<id>-moved"`, the way an agent that moved the chat would
//   FAKE_CURSOR_TMP_LOGS=1      like cursor-agent 2026.11.11: every run writes its log to `<temp dir>/cursor-agent-logs-<uid>/session-<pid>.log`
//                               (the temp dir from TMPDIR, as Node's os.tmpdir() reads it) and logs `{event:"tmp-log", dir}`
//
// Prompt text steers a turn: "[[ask-permission]]" requests a shell permission, "[[ask-json]]<json>"
// requests the permission the JSON describes ({toolCall, announce?, options?}; `announce` is sent first
// as a `tool_call` update, like Cursor does), "[[hang]]" never
// finishes until cancelled, "[[refuse]]" ends with stopReason refusal, "[[crash]]" exits, "say:<text>" replies with <text>.
// "[[error]]<text>" sends <text> as the one and only reply chunk (a failed Cursor turn: "\n\nError: ...") and ends with end_turn.
// "[[error-json:<json string>]]" does the same with the decoded string, so the reply holds exactly that text (a host that
// wraps the prompt in its own lines cannot add them to the error, and "\n\n" fits in a one-line message).
// "[[usage:<json object>]]" makes this turn answer with that JSON as its ACP usage (per-turn FAKE_CURSOR_USAGE). When the
// prompt holds several (a host that repeats earlier messages in the prompt), the last one counts.
// "[[sleep:<ms>]]" waits <ms> before the reply (a turn that takes a while), then answers like any other prompt. Every turn
// sends one thought chunk first, so the wait comes between the first thought and the first text; "[[no-think]]" sends no thought.
// "[[images]]" replies "images:<n>:<mime>/<bytes>,..." for the image blocks of the prompt. The log's `session/prompt` line shows each
// image block as {type, mimeType, bytes, sha256}, never its data, and the history keeps text only.
// "[[recall]]" replies with the prompts the session has seen before this one ("recall:a|b"), including those from before a
// `session/load` when FAKE_CURSOR_STORE is set.
// "[[read-file]]" reads a file before the reply, as a Cursor `tool_call` (kind "read") and its completed `tool_call_update`,
// then replies like any other prompt (say:, usage). Unlike "[[updates]]" it still works inside the host's history prompt.
// "[[mcp-call]]<json>" calls tools on the session's own MCP server (the first `mcpServers` entry), as a model would:
// `{"tool":"exec","arguments":{...}}` or an array of such calls, run at the same time. It sends `initialize`,
// `notifications/initialized` and `tools/call`, with the headers the server was given, then replies with each
// tool's text joined by "|" (`mcp-error:<status>` for an HTTP error, `mcp-aborted` when `session/cancel`
// arrived first; an `isError` result is prefixed `tool-error:`). The JSON ends with its line, so text after it on later
// lines (a sentence the plugin appends) is not part of it. With "[[quiet]]" in the prompt it replies nothing after the
// calls (a model that ends its turn with an empty final message). Its usage is answered like any other prompt's. With
// "[[announce]]" each call is also shown as Cursor shows an MCP call: a `tool_call` titled "MCP: tool", a
// `tool_call_update` titled "<server>: <tool>" with `rawInput: {providerIdentifier, toolName, args}`, and a last update
// `completed` (or `failed` for an `mcp-*` error).
// "[[then]]<steer>[[/then]]" is taken off the prompt and steers the session's next prompt too: <steer> is added to that
// prompt's text, whatever the plugin sent (a scripted answer to the plugin's own follow-up prompt).
// "[[updates]]<json array>" sends each item as a `session/update` body, in order, a few ms apart, then ends the
// turn. An item `{"$":"say","text":"..."}` sends a message chunk, `{"$":"crash"}` exits, `{"$":"ask","toolCall":{...}}` sends a permission request and waits for the answer, `{"$":"hang"}` waits for a
// cancel and answers `cancelled`, `{"$":"end","stopReason":"..."}` answers at once with that stop reason, `{"$":"wait","ms":n}` pauses. Use it to script tool calls the way Cursor sends them.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const log = (entry) => {
  if (process.env.FAKE_CURSOR_LOG) appendFileSync(process.env.FAKE_CURSOR_LOG, `${JSON.stringify({ pid: process.pid, ...entry, t: Date.now() })}\n`);
};

/** Cursor's own key cache (`$XDG_CONFIG_HOME/cursor/auth.json`), imitated with FAKE_CURSOR_KEY_CACHE=1. */
const keyCacheFile = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME || "/nonexistent", ".config"), "cursor", "auth.json");
const hashOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 8);
const cachedKeyHash = () => {
  try {
    return JSON.parse(readFileSync(keyCacheFile, "utf8")).keyHash;
  } catch {
    return undefined;
  }
};
if (process.env.FAKE_CURSOR_KEY_CACHE === "1" && process.env.CURSOR_API_KEY?.trim() && args[0] !== "status") {
  mkdirSync(join(keyCacheFile, ".."), { recursive: true });
  writeFileSync(keyCacheFile, JSON.stringify({ keyHash: hashOf(process.env.CURSOR_API_KEY.trim()) }), { mode: 0o600 });
}

if (process.env.FAKE_CURSOR_TMP_LOGS === "1") {
  const dir = join(tmpdir(), `cursor-agent-logs-${process.getuid?.() ?? 0}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `session-${process.pid}.log`), `${args.join(" ")}\n`);
  log({ event: "tmp-log", dir });
}

if (args[0] === "--version") {
  console.log(process.env.FAKE_CURSOR_VERSION ?? "2026.10.14-fake");
  process.exit(Number(process.env.FAKE_CURSOR_VERSION_EXIT ?? 0));
}
if (args[0] === "status") {
  log({ method: "status", keyed: Boolean(process.env.CURSOR_API_KEY?.trim()) });
  if (process.env.FAKE_CURSOR_KEY_CACHE === "1" ? !cachedKeyHash() : process.env.FAKE_CURSOR_LOGGED_IN === "0") {
    console.log("Not logged in");
    process.exit(1);
  }
  console.log(process.env.FAKE_CURSOR_STATUS_TEXT ?? "Logged in as fake@example.com");
  process.exit(0);
}
if (args[0] === "about") {
  const keyed = Boolean(process.env.CURSOR_API_KEY?.trim());
  log({ method: "about", argv: process.argv.slice(1), keyed });
  let run = 1;
  const counter = process.env.FAKE_CURSOR_ABOUT_COUNT;
  if (counter) {
    run = (existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0) + 1;
    writeFileSync(counter, String(run));
  }
  const answer = run > 1 && process.env.FAKE_CURSOR_ABOUT_THEN ? process.env.FAKE_CURSOR_ABOUT_THEN : (process.env.FAKE_CURSOR_ABOUT ?? "ok");
  log({ method: "about/env", home: process.env.HOME, configDir: process.env.CURSOR_CONFIG_DIR });
  if (!keyed || answer === "unknown") {
    console.log("About Cursor CLI\n\nCLI Version         2026.10.14-fake\nUser Email          Not logged in");
    process.exit(0);
  }
  if (answer === "invalid") {
    console.error("The provided API key is invalid.");
    process.exit(1);
  }
  console.log("About Cursor CLI\n\nCLI Version         2026.10.14-fake\nUser Email          fake@example.com");
  process.exit(0);
}
if (args[0] !== "acp") {
  console.error(`fake-cursor-agent: unsupported arguments ${args.join(" ")}`);
  process.exit(2);
}

if (process.env.FAKE_CURSOR_IGNORE_TERM === "1") process.on("SIGTERM", () => {});

const storeDir = process.env.FAKE_CURSOR_STORE;
const storeFile = (id) => join(storeDir, `${id}.json`);
const saveSession = (id, session) => {
  if (storeDir) writeFileSync(storeFile(id), JSON.stringify({ history: session.history }));
};
const sessions = new Map();
let nextRequestId = 1000;
const waitingForClient = new Map();
const cancelled = new Set();
const mcpServers = new Map();
const mcpAborts = new Map();

/** One JSON-RPC call to the session's MCP server; the body may start with keepalive newlines or be an SSE `data:` frame. */
async function mcpRpc(server, body, signal) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  for (const header of server.headers ?? []) headers[header.name] = header.value;
  const res = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...body }), signal });
  const text = (await res.text()).trim();
  if (!res.ok) return { status: res.status };
  if (!text) return { status: res.status };
  const data = text.startsWith("data:") ? text.split("\n").find((line) => line.startsWith("data:")).slice(5) : text;
  return { status: res.status, message: JSON.parse(data) };
}

async function mcpCall(sessionId, call, signal) {
  const server = mcpServers.get(sessionId)?.[0];
  if (!server) return "mcp-error:no-server";
  try {
    const init = await mcpRpc(server, { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fake-cursor", version: "0" } } }, signal);
    if (init.status >= 400) return `mcp-error:${init.status}`;
    await mcpRpc(server, { method: "notifications/initialized" }, signal);
    const result = await mcpRpc(server, { id: 2, method: "tools/call", params: { name: call.tool, arguments: call.arguments ?? {} } }, signal);
    if (result.status >= 400) return `mcp-error:${result.status}`;
    const out = result.message?.result;
    const text = (out?.content ?? []).map((block) => block.text ?? "").join("");
    return out?.isError ? `tool-error:${text}` : text;
  } catch (error) {
    return signal.aborted ? "mcp-aborted" : `mcp-error:${error.message}`;
  }
}

// Like Cursor's `worker-server`: started at the first `session/new`, not detached (same process group), and it stays up
// when the agent goes. Its stdio is closed, so nothing waits for it.
let worker;
function startWorker() {
  if (worker) return;
  const lifetime = Number(process.env.FAKE_CURSOR_WORKER_LIFETIME_MS ?? 120000);
  const ignoreTerm = process.env.FAKE_CURSOR_WORKER_IGNORE_TERM === "1";
  const code = `${ignoreTerm ? 'process.on("SIGTERM", () => {});' : ""} setTimeout(() => {}, ${lifetime});`;
  worker = spawn(process.execPath, ["-e", code], { stdio: "ignore" });
  worker.unref();
  log({ event: "worker", pid: worker.pid });
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const reply = (id, result) => send({ id, result });
const fail = (id, code, message, data) => send({ id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } });

const modes = () => ({
  currentModeId: process.env.FAKE_CURSOR_START_MODE ?? "agent",
  availableModes: [
    { id: "agent", name: "Agent" },
    { id: "plan", name: "Plan" },
    ...(process.env.FAKE_CURSOR_NO_ASK_MODE === "1" ? [] : [{ id: "ask", name: "Ask" }]),
  ],
});
// Exact IDs carry brackets and commas, like Cursor's. Two share a base name to test unique naming.
const MODELS = process.env.FAKE_CURSOR_MODELS
  ? JSON.parse(process.env.FAKE_CURSOR_MODELS)
  : [
      { modelId: "default[]", name: "Auto" },
      { modelId: "fake-fast[speed=fast,fast=true]", name: "fake-fast" },
      { modelId: "fake-slow[context=1m,effort=high]", name: "fake-slow" },
      { modelId: "twin[effort=low]", name: "twin" },
      { modelId: "twin[effort=high]", name: "twin" },
    ];
const surface = process.env.FAKE_CURSOR_MODEL_SURFACE ?? "both";
const noModels = process.env.FAKE_CURSOR_NO_MODELS === "1";
const modelsState = (session) => ({ currentModelId: session.model, availableModels: MODELS });
const configOptions = (session) =>
  noModels || surface === "state"
    ? []
    : [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: session.model,
          options: MODELS.map((model) => ({ value: model.modelId, name: model.name })),
        },
      ];
const modelFields = (session) => (noModels || surface === "options" ? {} : { models: modelsState(session) });
// The log never holds image data: an image block is logged as its size and hash.
const summarizePrompt = (params) => ({
  ...params,
  prompt: (params?.prompt ?? []).map((block) =>
    block?.type === "image"
      ? { type: "image", mimeType: block.mimeType, bytes: Buffer.from(block.data ?? "", "base64").length, sha256: createHash("sha256").update(Buffer.from(block.data ?? "", "base64")).digest("hex") }
      : block,
  ),
});
const knownModel = (value) => MODELS.some((model) => model.modelId === value);

async function runPrompt(id, params) {
  const session = sessions.get(params.sessionId);
  const sent = params.prompt.map((block) => block.text ?? "").join("\n");
  cancelled.delete(params.sessionId);
  session.prompts += 1;
  const before = [...session.history];
  session.history.push(sent);
  saveSession(params.sessionId, session);
  let text = session.then === undefined ? sent : `${sent}\n${session.then}`;
  session.then = undefined;
  const then = /\[\[then\]\]([\s\S]*?)\[\[\/then\]\]/.exec(text);
  if (then) {
    session.then = then[1];
    text = text.replace(then[0], "");
  }
  if (!text.includes("[[no-think]]")) update(params.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  const sleep = /\[\[sleep:(\d+)\]\]/.exec(text);
  if (sleep) await new Promise((resolve) => setTimeout(resolve, Number(sleep[1])));
  if (text.includes("[[crash]]")) process.exit(3);
  if (text.includes("[[refuse]]")) return reply(id, { stopReason: "refusal" });
  if (process.env.FAKE_CURSOR_PROMPT_ERROR) {
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.parse(process.env.FAKE_CURSOR_PROMPT_ERROR) } });
    return reply(id, { stopReason: "end_turn" });
  }
  const errorJson = /\[\[error-json:("(?:[^"\\]|\\.)*")\]\]/.exec(text);
  if (errorJson) {
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.parse(errorJson[1]) } });
    return reply(id, { stopReason: "end_turn" });
  }
  if (text.includes("[[error]]")) {
    // Like Cursor's failed turn: the error text is the one and only reply chunk, then a normal end.
    const failure = text.slice(text.indexOf("[[error]]") + "[[error]]".length);
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: failure } });
    return reply(id, { stopReason: "end_turn" });
  }
  if (text.includes("[[hang]]")) {
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (cancelled.has(params.sessionId)) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    });
    return reply(id, { stopReason: "cancelled" });
  }
  if (text.includes("[[mcp-call]]")) {
    const spec = JSON.parse(text.slice(text.indexOf("[[mcp-call]]") + "[[mcp-call]]".length).split("\n")[0].replace("[[quiet]]", "").replace("[[announce]]", ""));
    const controller = new AbortController();
    mcpAborts.set(params.sessionId, controller);
    const announce = text.includes("[[announce]]");
    const results = await Promise.all(
      (Array.isArray(spec) ? spec : [spec]).map(async (call, index) => {
        // Like cursor-agent 2026.11.11: a placeholder `tool_call` first, then the update that names the server and tool.
        const toolCallId = `mcp-${session.prompts}-${index}`;
        const server = mcpServers.get(params.sessionId)?.[0]?.name ?? "mcp";
        if (announce) {
          update(params.sessionId, { sessionUpdate: "tool_call", toolCallId, title: "MCP: tool", kind: "other", status: "pending" });
          update(params.sessionId, {
            sessionUpdate: "tool_call_update",
            toolCallId,
            title: `${server}: ${call.tool}`,
            kind: "other",
            status: "in_progress",
            rawInput: { providerIdentifier: server, toolName: call.tool, args: call.arguments ?? {} },
          });
        }
        const result = await mcpCall(params.sessionId, call, controller.signal);
        if (announce) update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: result.startsWith("mcp-") ? "failed" : "completed" });
        return result;
      }),
    );
    mcpAborts.delete(params.sessionId);
    if (controller.signal.aborted) return reply(id, { stopReason: "cancelled" });
    if (!text.includes("[[quiet]]")) update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: results.join("|") } });
    return reply(id, { stopReason: "end_turn", ...promptUsage(text) });
  }
  if (text.includes("[[updates]]")) {
    const items = JSON.parse(text.slice(text.indexOf("[[updates]]") + "[[updates]]".length));
    for (const item of items) {
      if (item.$ === "crash") process.exit(3);
      if (item.$ === "end") return reply(id, { stopReason: item.stopReason });
      if (item.$ === "wait") {
        await new Promise((resolve) => setTimeout(resolve, item.ms));
      } else if (item.$ === "hang") {
        await new Promise((resolve) => {
          const timer = setInterval(() => {
            if (cancelled.has(params.sessionId)) {
              clearInterval(timer);
              resolve();
            }
          }, 20);
        });
        return reply(id, { stopReason: "cancelled" });
      } else if (item.$ === "ask") {
        // A permission request for `item.toolCall`, answered before the next item is sent.
        const requestId = nextRequestId++;
        send({
          id: requestId,
          method: "session/request_permission",
          params: {
            sessionId: params.sessionId,
            toolCall: { status: "pending", ...item.toolCall },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        await new Promise((resolve) => waitingForClient.set(requestId, resolve));
      } else if (item.$ === "say") {
        update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: item.text } });
      } else {
        update(params.sessionId, item);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return reply(id, { stopReason: "end_turn" });
  }
  if (text.includes("[[ask-json]]")) {
    const spec = JSON.parse(text.slice(text.indexOf("[[ask-json]]") + "[[ask-json]]".length));
    if (spec.announce) {
      update(params.sessionId, { sessionUpdate: "tool_call", status: "pending", ...spec.announce });
    }
    const requestId = nextRequestId++;
    send({
      id: requestId,
      method: "session/request_permission",
      params: {
        sessionId: params.sessionId,
        toolCall: { status: "pending", ...spec.toolCall },
        options: spec.options ?? [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    const outcome = await new Promise((resolve) => waitingForClient.set(requestId, resolve));
    update(params.sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `permission:${JSON.stringify(outcome)}` },
    });
    return reply(id, { stopReason: "end_turn" });
  }
  if (text.includes("[[ask-permission]]")) {
    const requestId = nextRequestId++;
    send({
      id: requestId,
      method: "session/request_permission",
      params: {
        sessionId: params.sessionId,
        toolCall: { toolCallId: "call-1", title: "Run shell command", kind: "execute" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    const outcome = await new Promise((resolve) => waitingForClient.set(requestId, resolve));
    update(params.sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `permission:${JSON.stringify(outcome)}` },
    });
    return reply(id, { stopReason: "end_turn" });
  }
  if (text.includes("[[read-file]]")) {
    const toolCallId = `read-${session.prompts}`;
    update(params.sessionId, { sessionUpdate: "tool_call", toolCallId, title: "Read notes.txt", kind: "read", status: "pending", rawInput: { path: "notes.txt" } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    update(params.sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "notes" } }],
    });
  }
  const imageBlocks = params.prompt.filter((block) => block.type === "image");
  const say = text.includes("[[mode]]")
    ? `mode:${session.mode}`
    : text.includes("[[images]]")
      ? `images:${imageBlocks.length}:${imageBlocks.map((block) => `${block.mimeType}/${Buffer.from(block.data ?? "", "base64").length}`).join(",")}`
      : text.includes("[[recall]]")
      ? `recall:${before.join("|")}`
      : /say:(.*)/.exec(text)?.[1];
  const answer = say ?? `Hi from fake cursor (model ${session.model}, prompt ${session.prompts})`;
  for (const piece of answer.match(/.{1,12}/g) ?? [answer]) {
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: piece } });
  }
  return reply(id, { stopReason: "end_turn", ...promptUsage(text) });
}

/**
 * `FAKE_CURSOR_USAGE`: "1" reports a small ACP usage; a JSON object is reported as the usage itself. A prompt's
 * own `[[usage:<json>]]` wins for its turn; with several in the prompt, the last one.
 */
function promptUsage(text) {
  const own = [...text.matchAll(/\[\[usage:(\{.*?\})\]\]/g)].at(-1);
  if (own) return { usage: JSON.parse(own[1]) };
  const value = process.env.FAKE_CURSOR_USAGE?.trim();
  if (value === "1") return { usage: { totalTokens: 7, inputTokens: 3, outputTokens: 4 } };
  return value?.startsWith("{") ? { usage: JSON.parse(value) } : {};
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === undefined) {
    // A response to a request the agent sent.
    waitingForClient.get(message.id)?.(message.result?.outcome);
    waitingForClient.delete(message.id);
    return;
  }
  log({
    method: message.method,
    params: message.method === "session/prompt" ? summarizePrompt(message.params) : message.params,
    ...(message.method === "initialize"
      ? {
          pid: process.pid,
          argv: args,
          env: { CURSOR_CONFIG_DIR: process.env.CURSOR_CONFIG_DIR, CURSOR_DATA_DIR: process.env.CURSOR_DATA_DIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
          // Whether an API key reached the process, and a short hash to tell keys apart; never the key.
          keyed: Boolean(process.env.CURSOR_API_KEY?.trim()),
          ...(process.env.CURSOR_API_KEY?.trim() ? { keyHash: hashOf(process.env.CURSOR_API_KEY.trim()) } : {}),
          ...(process.env.FAKE_CURSOR_KEY_CACHE === "1" ? { cachedKeyHash: cachedKeyHash() ?? null } : {}),
        }
      : {}),
  });
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      if (process.env.FAKE_CURSOR_NO_INIT === "1") return;
      return reply(id, {
        protocolVersion: Number(process.env.FAKE_CURSOR_PROTOCOL ?? 1),
        // The shape real cursor-agent 2026.10.16 reports (no agentInfo).
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: true },
          promptCapabilities: { audio: false, embeddedContext: false, image: true },
          sessionCapabilities: { list: {} },
          ...(process.env.FAKE_CURSOR_CAPS ? JSON.parse(process.env.FAKE_CURSOR_CAPS) : {}),
        },
        authMethods: process.env.FAKE_CURSOR_AUTH_METHODS
          ? JSON.parse(process.env.FAKE_CURSOR_AUTH_METHODS)
          : [{ id: "cursor_login", name: "Cursor login" }],
      });
    case "authenticate":
      return reply(id, {});
    case "session/new": {
      if (process.env.FAKE_CURSOR_NEW_ERROR) {
        const error = JSON.parse(process.env.FAKE_CURSOR_NEW_ERROR);
        return fail(id, error.code, error.message, error.data);
      }
      // A unique ID per chat, with or without a store, like real Cursor: two processes never name two chats alike.
      const sessionId = process.env.FAKE_CURSOR_SESSION_ID ?? `fake-session-${randomUUID().slice(0, 8)}`;
      const session = { model: process.env.FAKE_CURSOR_DEFAULT_MODEL ?? "default[]", mode: process.env.FAKE_CURSOR_START_MODE ?? "agent", prompts: 0, history: [] };
      sessions.set(sessionId, session);
      mcpServers.set(sessionId, params.mcpServers ?? []);
      saveSession(sessionId, session);
      if (process.env.FAKE_CURSOR_WORKER === "1") startWorker();
      // Like real Cursor: every ACP session leaves a directory in the config dir.
      if (process.env.CURSOR_CONFIG_DIR) mkdirSync(join(process.env.CURSOR_CONFIG_DIR, "acp-sessions", sessionId), { recursive: true });
      return reply(id, { sessionId, modes: modes(), configOptions: configOptions(session), ...modelFields(session) });
    }
    case "session/load": {
      if (process.env.FAKE_CURSOR_LOAD_CRASH === "1") process.exit(3);
      if (process.env.FAKE_CURSOR_LOAD_ERROR) {
        const error = JSON.parse(process.env.FAKE_CURSOR_LOAD_ERROR);
        return fail(id, error.code, error.message, error.data);
      }
      // Like real Cursor: bare "Invalid params" with the reason in `data`.
      if (storeDir && !existsSync(storeFile(params.sessionId))) {
        return fail(id, -32602, "Invalid params", { message: `Session "${params.sessionId}" not found` });
      }
      const history = storeDir ? JSON.parse(readFileSync(storeFile(params.sessionId), "utf8")).history : [];
      const session = { model: process.env.FAKE_CURSOR_DEFAULT_MODEL ?? "default[]", mode: process.env.FAKE_CURSOR_START_MODE ?? "agent", prompts: 0, history, loaded: true };
      const moved = process.env.FAKE_CURSOR_LOAD_RENAMES === "1" ? `${params.sessionId}-moved` : undefined;
      sessions.set(moved ?? params.sessionId, session);
      mcpServers.set(moved ?? params.sessionId, params.mcpServers ?? []);
      if (moved) saveSession(moved, session);
      // Like session/new: the chat it moved to has its own directory in the config dir.
      if (moved && process.env.CURSOR_CONFIG_DIR) mkdirSync(join(process.env.CURSOR_CONFIG_DIR, "acp-sessions", moved), { recursive: true });
      // Like a real agent, replay history as updates before answering.
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "HISTORY" } });
      return reply(id, {
        ...(moved ? { sessionId: moved } : {}),
        modes: modes(),
        configOptions: configOptions(session),
        ...modelFields(session),
      });
    }
    case "session/set_mode":
      sessions.get(params.sessionId).mode = params.modeId;
      return reply(id, {});
    case "session/set_model":
      if (noModels || surface === "options" || !knownModel(params.modelId)) {
        return fail(id, -32602, "Invalid params");
      }
      sessions.get(params.sessionId).model = params.modelId;
      return reply(id, {});
    case "session/set_config_option":
      if (params.configId === "model") {
        if (!knownModel(params.value)) return fail(id, -32602, `Invalid model value: ${params.value}`);
        sessions.get(params.sessionId).model = params.value;
      }
      return reply(id, { configOptions: configOptions(sessions.get(params.sessionId)) });
    case "session/prompt":
      return void runPrompt(id, params).then(() => {
        if (process.env.FAKE_CURSOR_LOG_END === "1") log({ method: "prompt/end", params: { sessionId: params.sessionId } });
      });
    case "session/cancel":
      if (process.env.FAKE_CURSOR_IGNORE_CANCEL !== "1") {
        cancelled.add(params.sessionId);
        mcpAborts.get(params.sessionId)?.abort();
      }
      return;
    default:
      if (id !== undefined) fail(id, -32601, `method not found: ${method}`);
  }
});
rl.on("close", () => {
  if (process.env.FAKE_CURSOR_IGNORE_STDIN_EOF !== "1") process.exit(0);
});
