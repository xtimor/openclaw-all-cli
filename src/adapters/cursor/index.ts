import { isDeepStrictEqual } from "node:util";
import { mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AcpSession } from "../../transports/acp/session.ts";
import { readJsonObject, writeJsonAtomic } from "../../transports/files.ts";
import { runCommand } from "../../transports/process.ts";
import {
  CliError,
  type AuthProbeParams,
  type AuthStatus,
  type CheckKeyParams,
  type CheckVersionParams,
  type CliAdapter,
  type CliErrorInfo,
  type CliModel,
  type CliSession,
  type CompleteParams,
  type ExecutionMode,
  type HomeEnv,
  type ListModelsParams,
  type McpServerSpec,
  type NormalizedEvent,
  type OpenParams,
} from "../../core/ports.ts";
import { CURSOR_MANAGED_INSTALL } from "./install.ts";
import { CURSOR_MIN_VERSION, cursorManifest } from "./manifest.ts";
import { buildCursorCatalog, cursorContextCeiling, selectCursorModel } from "./models.ts";
import { CURSOR_ALWAYS_ON_NATIVE_TOOLS, toCanonicalRequest } from "./permissions.ts";
import { classifyCursorReplyError } from "./errors.ts";
import { describeCursorToolCall } from "./tool-display.ts";
import { createCursorQuotaReader } from "./quota.ts";
import { createCursorUsageReader, USAGE_URL_ENV } from "./usage.ts";
import { cursorKeyCheckCache, type KeyCheckVerdict } from "./auth-probe-cache.ts";

const PROBE_TIMEOUT_MS = 5_000;

/** Longest a model listing may take: `cursor-agent acp` needs a few seconds to start a session. */
const LIST_MODELS_TIMEOUT_MS = 30_000;

/**
 * Env keys the host removes from a turn's env (AD-14): endpoint overrides, harness and debug
 * switches, and telemetry exporters that would redirect or change a turn (seen in the 2026.10.16
 * bundle). `CURSOR_API_KEY` and `CURSOR_AUTH_TOKEN` are logins (P2) and stay. `CURSOR_CONFIG_DIR`
 * and `CURSOR_DATA_DIR` go because the per-agent home sets them (AD-6).
 */
export const CURSOR_CLEAR_ENV: readonly string[] = [
  "CURSOR_API_BASE_URL",
  "CURSOR_API_ENDPOINT",
  "CURSOR_WEBSITE_URL",
  "CURSOR_CONVERSATION_ID",
  "CURSOR_REQUEST_ID",
  "CURSOR_AGENT_PERSIST_SESSION",
  "CURSOR_AGENT_DEBUG_PORT",
  "CURSOR_AGENT_DEBUG_LIVE_BG",
  "CURSOR_AGENT_COMPLETED_PATH",
  "CURSOR_AGENT_CLI_LOCAL_MODE",
  "CURSOR_AGENT_CLI_AUTHLESS_MODE",
  "CURSOR_LOCAL_AGENT_HEADERS",
  "CURSOR_STATSIG_OVERRIDES",
  "CURSOR_HARNESS_TEST_NAME",
  "CURSOR_HARNESS_RUN_ID",
  "CURSOR_HARNESS_PROMPT_CATEGORY",
  "CURSOR_ASKPASS_SOCKET",
  "CURSOR_ASKPASS_SECRET",
  "CURSOR_CLI",
  // Moves the usage ledger calls, which carry the API key (tests only): a Gateway env must not redirect it.
  USAGE_URL_ENV,
  "CURSOR_CONFIG_DIR",
  "CURSOR_DATA_DIR",
  "NODE_OPTIONS",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_HEADERS",
  "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
  "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_METRICS_HEADERS",
  "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
  "OTEL_LOGS_EXPORTER",
  "OTEL_METRICS_EXPORTER",
  "OTEL_SDK_DISABLED",
  "OTEL_TRACES_EXPORTER",
];

/**
 * Reads `cursor-agent status` output: negations ("not ...", "logged out") first, then a degraded
 * line that claims a login but admits it could not confirm who it is (cursor-agent 2026.11.11:
 * "Logged in (unable to fetch user details)") -- not proof the credential works, so `unreadable`,
 * not `available` (issue #98) -- then a plain "logged in", "signed in", or "authenticated".
 */
export function parseStatusOutput(output: string): AuthStatus {
  if (/\bnot\b[^.\n]*\b(logged\s+in|authenticated|signed\s+in)\b/i.test(output)) return "missing";
  if (/\b(logged|signed)\s+out\b/i.test(output)) return "missing";
  if (/\b(logged\s+in|authenticated|signed\s+in)\b[^\n]*\((?:unable|cannot|could\s+not|failed)\b[^)]*\)/i.test(output)) return "unreadable";
  if (/\b(logged\s+in|authenticated|signed\s+in)\b/i.test(output)) return "available";
  return "unreadable";
}

/**
 * A present `CURSOR_API_KEY` is not a login by itself (issue #98): it is validated with `checkKey`
 * (a real `cursor-agent about`), cached briefly (`auth-probe-cache.ts`) so the ongoing auth probe
 * does not pay that cost on every call. A key the CLI confirms refuses is `missing` (not a working
 * credential); one it answers about without confirming is `unreadable`, same as an unclear `status`;
 * a check or `status` that did not finish in time is `unanswered` (nothing is known either way).
 */
async function probeAuth(params: AuthProbeParams): Promise<AuthStatus> {
  const key = params.env.CURSOR_API_KEY?.trim();
  if (key) {
    let verdict = cursorKeyCheckCache.get(params.command, key);
    if (verdict === undefined) {
      verdict = await checkKeyVerdict({ command: params.command, env: params.env, ...(params.signal ? { signal: params.signal } : {}) });
      cursorKeyCheckCache.set(params.command, key, verdict);
    }
    if (verdict === "valid") return "available";
    if (verdict === "unanswered") return "unanswered";
    return verdict === "invalid" ? "missing" : "unreadable";
  }
  const result = await runCommand(params.command, ["status"], {
    env: params.env,
    timeoutMs: PROBE_TIMEOUT_MS,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (result.kind === "spawn-error") return "missing";
  if (result.kind === "timeout") return "unanswered";
  if (result.code !== 0) return "missing";
  return parseStatusOutput(`${result.stdout}\n${result.stderr}`);
}

/** Longest `cursor-agent about` may take: it signs in with the key first. */
const KEY_CHECK_TIMEOUT_MS = 30_000;

/**
 * Reads `cursor-agent about` output. `User Email <address>` means the key works; `The provided API
 * key is invalid` (older builds) that Cursor refused it. Anything else is unknown: cursor-agent
 * 2026.11.11 prints `User Email  Not logged in` both for a refused key and on the first run in a
 * fresh home (live, 2026-11-12).
 */
export function parseAboutOutput(output: string): "valid" | "invalid" | "unknown" {
  if (/provided API key is invalid/i.test(output)) return "invalid";
  if (/^\s*User Email\s+(?!Not logged in)\S+@\S+/im.test(output)) return "valid";
  return "unknown";
}

/**
 * Checks a key before the API key method saves it: `cursor-agent about` with the key in the env
 * only (`status` ignores keys). It runs in a throwaway home: `about` answers from a login or key
 * already stored in `~/.config/cursor/auth.json` before the env key (live, cursor-agent
 * 2026.11.11), and a check must not write the key there either. A fresh home answers `Not logged
 * in` on its first run, so a second run in the same home decides. Nothing of the output is logged
 * or passed on. (macOS keeps the login in the Keychain, which a throwaway home does not hide.)
 */
async function checkKey(params: CheckKeyParams): Promise<"valid" | "invalid" | "unknown"> {
  const verdict = await checkKeyVerdict(params);
  return verdict === "unanswered" ? "unknown" : verdict;
}

/**
 * `checkKey` for the login probe: the same check, but an `about` that did not exit in time (a hung network, the 30 s
 * timeout) is `unanswered`, not `unknown`, so the catalog can tell "no answer" from "an answer that is no login". An
 * `about` that exits without a recognized line stays `unknown`: cursor-agent 2026.11.11 answers a refused key that way.
 */
async function checkKeyVerdict(params: CheckKeyParams): Promise<KeyCheckVerdict> {
  const home = await mkdtemp(join(tmpdir(), "oac-key-check-"));
  try {
    const env = { ...params.env, ...throwawayHomeEnv(home) };
    let verdict: KeyCheckVerdict = "unknown";
    for (let run = 0; run < 2 && verdict === "unknown"; run += 1) {
      const result = await runCommand(params.command, ["about"], {
        env,
        timeoutMs: KEY_CHECK_TIMEOUT_MS,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (result.kind === "timeout") return "unanswered";
      if (result.kind !== "exit") return "unknown";
      verdict = parseAboutOutput(`${result.stdout}\n${result.stderr}`);
    }
    return verdict;
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Env that points every place Cursor keeps state into `home`: `HOME`, `XDG_CONFIG_HOME`, its config,
 * chat store, and data, so neither a login nor a key in the user's `~/.config/cursor/auth.json` is
 * read or written.
 */
function throwawayHomeEnv(home: string): HomeEnv {
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    CURSOR_CONFIG_DIR: join(home, ".cursor"),
    CURSOR_DATA_DIR: join(home, ".cursor-data"),
  };
}

/** `YYYY.MM.DD` from `cursor-agent --version` (`2026.10.16-e3cb207`), as numbers. */
function parseVersion(text: string): [number, number, number] | undefined {
  const match = /\b(\d{4})\.(\d{1,2})\.(\d{1,2})\b/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * AD-14: runs `cursor-agent --version` and compares it with the manifest's floor. A missing binary
 * and a version below the floor fail the turn; a version that cannot be read only warns, because
 * the install may print something this check does not know.
 */
async function checkVersion(params: CheckVersionParams): Promise<"ok" | { warning: string }> {
  const result = await runCommand(params.command, ["--version"], {
    env: params.env,
    timeoutMs: PROBE_TIMEOUT_MS,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (result.kind === "spawn-error") {
    if (result.error.code === "ENOENT") {
      throw new CliError({
        code: "cli_not_found",
        message: `Could not find the CLI binary "${params.command}". Install it or set its path in the plugin config.`,
      });
    }
    return { warning: `Could not run "${params.command} --version" (${result.error.message}), so its version is not checked.` };
  }
  if (result.kind === "timeout") {
    return { warning: `"${params.command} --version" did not answer in time, so its version is not checked.` };
  }
  const output = `${result.stdout}\n${result.stderr}`;
  const found = result.code === 0 ? parseVersion(output) : undefined;
  if (!found) {
    return { warning: `Could not read the version of "${params.command}", so it is not checked against ${CURSOR_MIN_VERSION}.` };
  }
  const floor = parseVersion(CURSOR_MIN_VERSION)!;
  if (compareVersions(found, floor) < 0) {
    const text = found.map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, "0"))).join(".");
    throw new CliError({
      code: "unsupported_version",
      message: `cursor-agent ${text} is too old: this plugin needs ${CURSOR_MIN_VERSION} or newer. Run \`cursor-agent update\`.`,
    });
  }
  return "ok";
}

/** AD-9, `default` profile: the same for every agent. Native read, grep, and glob stay open; the MCP proxy is allowed. */
export const CURSOR_PERMISSIONS = {
  allow: ["Read(**)", "Mcp(openclaw:*)"],
  deny: ["Shell(*)", "Write(**)", "WebFetch(*)"],
} as const;

/** AD-9, `restricted` profile: one `Read(*)` deny closes native read, grep, and glob (cursor-agent 2026.10.22). The MCP proxy stays allowed. */
export const CURSOR_RESTRICTED_PERMISSIONS = {
  allow: ["Mcp(openclaw:*)"],
  deny: ["Read(*)", "Shell(*)", "Write(**)", "WebFetch(*)"],
} as const;

export const CURSOR_RESTRICTED_PROFILE = "restricted";

const CONFIG_FILE = "cli-config.json";
const CHAT_STORE = "acp-sessions";

/**
 * Writes `permissions` into `<dir>/cli-config.json`. Keys Cursor wrote stay; the file is rewritten
 * only when its permissions differ, and always by atomic rename so parallel turns never leave a
 * partial file.
 */
async function writePermissions(dir: string, permissions: object): Promise<void> {
  const file = join(dir, CONFIG_FILE);
  // Only a missing or invalid file starts fresh; an unreadable one must not drop Cursor's keys.
  const existing =
    (await readJsonObject(file).catch((error: unknown) => {
      throw new CliError(
        {
          code: "unclassified",
          message: `Could not read "${file}": ${error instanceof Error ? error.message : String(error)}`,
        },
        { cause: error },
      );
    })) ?? {};
  if (!isDeepStrictEqual(existing.permissions, permissions)) {
    await writeJsonAtomic(file, { ...existing, permissions });
  }
}

/**
 * Points the restricted profile's chat store at the default profile's, so a chat resumes under
 * either profile. An existing link or directory is left alone (parallel turns race here).
 */
async function linkChatStore(home: string, configDir: string): Promise<void> {
  const target = join(home, CHAT_STORE);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await symlink(target, join(configDir, CHAT_STORE), "dir").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
}

/**
 * Points Cursor's config and chat store at the per-agent home (AD-6) and writes the static
 * permissions of the run's profile. `restricted` has its own config dir under the home, whose chat
 * store is the home's; `CURSOR_DATA_DIR` is the home's in both.
 */
async function prepareHome(home: string, profile?: string): Promise<HomeEnv> {
  const data = join(home, "data");
  if (profile === CURSOR_RESTRICTED_PROFILE) {
    const configDir = join(home, "profiles", CURSOR_RESTRICTED_PROFILE);
    await linkChatStore(home, configDir);
    await writePermissions(configDir, CURSOR_RESTRICTED_PERMISSIONS);
    return { CURSOR_CONFIG_DIR: configDir, CURSOR_DATA_DIR: data };
  }
  await writePermissions(home, CURSOR_PERMISSIONS);
  return { CURSOR_CONFIG_DIR: home, CURSOR_DATA_DIR: data };
}

/** The ACP `McpServer` shape for an HTTP server: headers are a name/value list. */
function toAcpMcpServer(server: McpServerSpec) {
  return {
    type: "http" as const,
    name: server.name,
    url: server.url,
    headers: Object.entries(server.headers).map(([name, value]) => ({ name, value })),
  };
}

/**
 * The Cursor mode for a turn. `agent` when OpenClaw's `exec` is actually offered to the model in this turn
 * (`hostShell`: the core read it from the host's tool list, after all tool policy): in `ask` mode the model refuses
 * any command that changes files, even through OpenClaw's `exec` (live: 2 of 3 refused). Also `agent` when there is
 * no `exec` but the list holds an OpenClaw tool that changes files or records (`hostWrites`: `write`, `edit`,
 * `file_write`, ...): Cursor's `ask` mode tells the model it is read-only, and it refused every such write whatever
 * the prompt said, naming Ask mode as the reason (issue #102; live, 2026-11-28, with the core's `askToolsNote`: 0 of
 * 12 written, 3 of them in a restricted chat offered OpenClaw `write` and `edit`; in `agent` mode 3 of 3 wrote through
 * OpenClaw `write`). Everything else stays in `ask`, which has no edit
 * tool: a side question, and a run with neither (no OpenClaw tool that changes anything, or a tool list the core
 * could not read). `agent` mode makes the model more eager (a trivial turn used about 105k tokens in one probe), the
 * same cost every ordinary chat with `exec` already pays.
 *
 * `agent` is safe because both static profiles block the native shell, write, edit and delete without asking
 * (`Shell(*)`, `Write(**)`; checked live in `agent` mode for the default profile, and for the restricted one, whose
 * deny list holds the same rules plus `Read(*)`). `WebFetch(*)` has no effect: a native web fetch asks the host in
 * either mode, and OpenClaw's tool policy decides.
 */
function modeFor(executionMode: ExecutionMode, hostShell: boolean, hostWrites: boolean): string {
  return executionMode === "agent" && (hostShell || hostWrites) ? "agent" : "ask";
}

const DISPLAY_NAME = "Cursor CLI";
// Distinct from the older `@jeehou/openclaw-cursor-cli` plugin, which is also listed as "Cursor CLI".
const PROVIDER_LABEL = "OAC / Cursor-CLI";

function open(params: OpenParams): Promise<CliSession> {
  const executionMode = params.executionMode ?? "agent";
  // The core already hands a side question neither; the adapter does not rely on it.
  const sideQuestion = executionMode === "side-question";
  return AcpSession.open({
    command: params.command,
    args: params.args,
    cwd: params.cwd,
    env: params.env,
    // With an API key Cursor needs no login step; `authenticate{cursor_login}` would try a browser login and fail.
    ...authMethodFor(params.env),
    // Cursor applies native edits without asking in agent mode, so only the per-agent `Write(**)`
    // deny stops them (checked against cursor-agent 2026.10.16). `ask` mode has no edit tool and is
    // the second lock whenever the host serves neither `exec` nor a tool that changes files.
    requiredModeId: modeFor(executionMode, params.hostShell === true, params.hostWrites === true),
    displayName: DISPLAY_NAME,
    ...(params.requiredCapabilities?.length ? { requiredCapabilities: params.requiredCapabilities } : {}),
    // The turn's model name maps onto the exact ID Cursor reports (brackets and commas included).
    selectModel: (offered) => {
      const id = selectCursorModel(params.modelId, offered, params.thinkingLevel);
      // Name the model in the error: the transport only knows the agent's IDs.
      if (id === undefined && offered.length > 0) {
        throw new CliError({
          code: "model_not_found",
          message: `Cursor has no model "${params.modelId}" for this account. List the models with \`openclaw models list --provider cursor-cli\`.`,
        });
      }
      return id;
    },
    contextCeilingOf: cursorContextCeiling,
    ...(params.onProcessStart ? { onProcessStart: params.onProcessStart } : {}),
    ...(params.onPhase ? { onPhase: params.onPhase } : {}),
    ...(params.resumeSessionId && !sideQuestion ? { resumeSessionId: params.resumeSessionId } : {}),
    ...(params.mcpServers?.length && !sideQuestion ? { mcpServers: params.mcpServers.map(toAcpMcpServer) } : {}),
    describeToolCall: describeCursorToolCall,
    // Cursor reports a failed turn as its last reply chunk (see errors.ts).
    classifyReplyError: classifyCursorReplyError,
    // A request the mapping cannot name goes to the core unnamed: the core rejects it after its
    // turn check, so a late one is `cancelled`.
    onPermissionRequest: async (request) =>
      params.onPermissionRequest(
        toCanonicalRequest(request) ?? {
          title: request.title,
          ...(request.kind ? { kind: request.kind } : {}),
          toolCallId: request.toolCallId,
        },
      ),
    ...(params.signal ? { signal: params.signal } : {}),
  }).catch((error: unknown) => {
    // A refused key fails here as a plain `server_error` (issue #98 AC4; see
    // `invalidateKeyCacheIfAuthRefusal`), not only from the one-shot `complete()` path.
    invalidateKeyCacheIfAuthRefusal(error);
    throw error;
  });
}

/** The ACP `authenticate` step is needed only without an API key: with one, the login would open a browser. */
function authMethodFor(env: Record<string, string | undefined>): { authMethodId?: string } {
  return env.CURSOR_API_KEY?.trim() ? {} : { authMethodId: "cursor_login" };
}

/**
 * Lists the account's models from a throwaway ACP session: `session/new` reports them, and no
 * prompt is sent, so no model runs and no tokens are spent. The session starts in the temp
 * directory so it never touches a project (AD-7).
 */
async function listModels(params: ListModelsParams): Promise<readonly CliModel[]> {
  const timeout = AbortSignal.timeout(params.timeoutMs ?? LIST_MODELS_TIMEOUT_MS);
  const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
  let session: CliSession | undefined;
  let sessionId: string | undefined;
  try {
    const opened = await AcpSession.open({
      command: params.command,
      args: params.args,
      cwd: tmpdir(),
      env: params.env,
      ...authMethodFor(params.env),
      classifyReplyError: classifyCursorReplyError,
      onPermissionRequest: async () => "cancelled",
      ...(params.onProcessStart ? { onProcessStart: params.onProcessStart } : {}),
      signal,
    });
    session = opened;
    sessionId = opened.sessionId;
    return buildCursorCatalog(opened.models);
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (timeout.aborted && !params.signal?.aborted) {
      throw new CliError({ code: "timeout", message: "Listing the Cursor models timed out.", retryable: true }, { cause: error });
    }
    throw error;
  } finally {
    await session?.close();
    if (sessionId) await removeListingSession(params.env, sessionId);
  }
}

/**
 * Cursor stores every ACP session under `<config dir>/acp-sessions/<id>`. A throwaway session (a
 * listing's, or a new chat the core refused) would pile up there, so its directory, and only that
 * one, is removed.
 * Failures are ignored: a leftover directory is harmless.
 */
async function removeListingSession(env: Record<string, string | undefined>, sessionId: string): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sessionId)) return;
  await rm(join(chatStoreOf(env), sessionId), { recursive: true, force: true }).catch(() => {});
}

/** Where Cursor keeps its ACP chats, one folder per session id, for the home the env names. */
function chatStoreOf(env: Record<string, string | undefined>): string {
  const configDir = env.CURSOR_CONFIG_DIR?.trim() || join(env.HOME?.trim() || homedir(), ".cursor");
  return join(configDir, "acp-sessions");
}

/**
 * Whether Cursor has the chat: its folder in the chat store. `undefined` when there is no store at all (a Cursor that
 * keeps chats elsewhere, or a home that never held one), so only a store without the chat counts as a lost chat.
 */
async function chatStored(env: Record<string, string | undefined>, sessionId: string): Promise<boolean | undefined> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sessionId)) return undefined;
  const store = chatStoreOf(env);
  const isDir = (path: string) => stat(path).then((info) => info.isDirectory(), () => undefined);
  if ((await isDir(store)) !== true) return undefined;
  return (await isDir(join(store, sessionId))) === true;
}

/** ACP's `auth_required` JSON-RPC error code. */
const ACP_AUTH_REQUIRED = -32000;
/** Cursor's words for a refused or missing login at session start. */
const AUTH_REFUSAL = /\b(api key is invalid|invalid api key|authentication required|unauthori[sz]ed|unauthenticated|not logged in)\b/i;

/**
 * A credential the server itself refused invalidates the cached `checkKey` verdict (issue #98
 * AC4), on any path, so the next probe re-validates instead of serving a stale `available`.
 * Catches both an already-reclassified `auth`/`auth_permanent` error and a refused login at
 * session start on an ongoing chat turn, which `handshake.ts` throws as a plain `server_error`
 * (the transport stays CLI-agnostic, so it does not reclassify it; this adapter-layer check does).
 */
function invalidateKeyCacheIfAuthRefusal(error: unknown): void {
  const info: CliErrorInfo =
    error instanceof CliError ? error.toInfo() : { code: "unknown", retryable: false, message: error instanceof Error ? error.message : String(error) };
  if (info.code === "auth" || info.code === "auth_permanent") {
    cursorKeyCheckCache.invalidate();
    return;
  }
  if (info.code !== "server_error") return;
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  if (cause?.code === ACP_AUTH_REQUIRED || AUTH_REFUSAL.test(info.message)) cursorKeyCheckCache.invalidate();
}

/**
 * A failure of a one-shot turn as an event; a refused login at session start is `auth`, not a
 * server error.
 */
function completeError(error: unknown): CliErrorInfo {
  const info: CliErrorInfo =
    error instanceof CliError ? error.toInfo() : { code: "unknown", retryable: false, message: error instanceof Error ? error.message : String(error) };
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const result: CliErrorInfo =
    info.code === "server_error" && (cause?.code === ACP_AUTH_REQUIRED || AUTH_REFUSAL.test(info.message))
      ? { code: "auth", retryable: false, message: `Cursor authentication failed (unauthorized): ${info.message}` }
      : info;
  invalidateKeyCacheIfAuthRefusal(error);
  return result;
}

/**
 * One text-only turn for a host request outside a chat (a connection check): `open` as a side
 * question (`ask` mode, no MCP server, no resume), every permission request rejected, in a temp
 * `cwd` and a throwaway home (see `throwawayHomeEnv`) that also gets the restricted static
 * permissions. The key reaches the process through the env only. Abort stops the process. The home,
 * with the ACP session, is removed afterwards.
 */
async function* complete(params: CompleteParams): AsyncGenerator<NormalizedEvent> {
  const home = await mkdtemp(join(tmpdir(), "oac-complete-"));
  const env = { ...params.env, ...throwawayHomeEnv(home) };
  let session: CliSession | undefined;
  // `open` stops the process on abort itself; after it, a running turn is stopped here.
  const stop = () => void session?.close();
  params.signal?.addEventListener("abort", stop, { once: true });
  try {
    const cwd = join(home, "work");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await writePermissions(env.CURSOR_CONFIG_DIR!, CURSOR_RESTRICTED_PERMISSIONS);
    try {
      session = await open({
        command: params.command,
        args: params.args,
        cwd,
        env,
        modelId: params.modelId,
        executionMode: "side-question",
        onPermissionRequest: async () => "cancelled",
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } catch (error) {
      yield { kind: "error", error: completeError(error) };
      return;
    }
    if (params.signal?.aborted) {
      yield { kind: "error", error: { code: "unknown", retryable: false, message: "The request was aborted." } };
      return;
    }
    for await (const event of session.prompt(params.prompt)) yield event;
  } finally {
    params.signal?.removeEventListener("abort", stop);
    await session?.close();
    if (session) await removeListingSession(env, session.sessionId);
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

/** One reader per plugin: its token cache and cooldowns outlive a turn. */
const usageReader = createCursorUsageReader();
/** One quota reader per plugin: its cache, token, and back-off outlive a request. */
const quotaReader = createCursorQuotaReader();

export const cursorAdapter: CliAdapter = {
  id: "cursor",
  displayName: DISPLAY_NAME,
  providerLabel: PROVIDER_LABEL,
  command: "cursor-agent",
  launchArgs: ["acp"],
  defaultModel: "cursor-cli/auto",
  // Cursor's own spellings of Auto. Every other name comes from the account's model list.
  modelAliases: { "default[]": "auto", default: "auto" },
  manifest: cursorManifest,
  alwaysOnNativeTools: CURSOR_ALWAYS_ON_NATIVE_TOOLS,
  restrictedProfileId: CURSOR_RESTRICTED_PROFILE,
  // Cursor's MCP client gives up on a tool call after 60 s and never hangs up (live probe).
  mcpCallTimeoutMs: 60_000,
  clearEnv: CURSOR_CLEAR_ENV,
  apiKeyEnvVar: "CURSOR_API_KEY",
  loginCommand: "cursor-agent login",
  keyCopyPath: "~/.config/cursor/auth.json",
  logoutCommand: "cursor-agent logout",
  // A run with `CURSOR_API_KEY` writes the key and its tokens to `$XDG_CONFIG_HOME/cursor/auth.json`,
  // and later keyless runs then count as logged in. `CURSOR_CONFIG_DIR` does not move that file;
  // `XDG_CONFIG_HOME` does, and `cli-config.json` stays in `CURSOR_CONFIG_DIR` (live, cursor-agent 2026.11.11).
  keyCacheEnv: (dir) => ({ XDG_CONFIG_HOME: dir }),
  managedInstall: CURSOR_MANAGED_INSTALL,
  checkKey,
  checkVersion,
  probeAuth,
  prepareHome,
  open,
  listModels,
  complete,
  discardSession: ({ env, sessionId }) => removeListingSession(env, sessionId),
  sessionStored: ({ env, sessionId }) => chatStored(env, sessionId),
  readUsage: usageReader.read,
  readQuota: quotaReader.read,
};
