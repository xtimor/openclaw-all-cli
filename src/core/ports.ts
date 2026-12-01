/**
 * Core ports: the only module adapters and transports may import from the core (AD-2).
 * It holds no OpenClaw import and names no CLI.
 */

// ---------------------------------------------------------------------------
// Events (AD-3)
// ---------------------------------------------------------------------------

/**
 * Token counts for one turn. Only the fields a CLI reports are set. The counts are sums over every
 * model request of the turn, as the CLI reports them; they are not a reading of the context size.
 */
export type NormalizedUsage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  total?: number;
  /**
   * Set by the core when the counts cannot be the turn's context size (they exceed the session's
   * `contextCeiling`, or the turn called a tool and so summed several requests): the host then keeps no context
   * reading from this turn. Adapters leave it unset.
   */
  contextUnknown?: true;
};

/**
 * The one event language every adapter speaks.
 * - `text` and `thinking` are deltas.
 * - `usage` is per turn.
 * - `sessionId` is the native session ID to resume.
 * - `result` closes the turn exactly once; `text` is the full reply.
 * - `error` closes the turn exactly once, instead of `result`.
 * - Native tool events are display-only: the host never treats them as tool execution.
 */
export type NormalizedEvent =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "toolStart"; toolCallId: string; name: string; args?: Record<string, unknown> }
  | { kind: "toolResult"; toolCallId: string; name?: string; isError?: boolean; result?: unknown }
  | { kind: "usage"; usage: NormalizedUsage }
  | { kind: "sessionId"; sessionId: string }
  | { kind: "result"; text: string; stopReason: string }
  | { kind: "error"; error: CliErrorInfo };

// ---------------------------------------------------------------------------
// Errors (AD-11)
// ---------------------------------------------------------------------------

/** OpenClaw's failover reasons, mirrored here so adapters need no OpenClaw import. */
export const FAILOVER_REASONS = [
  "auth",
  "auth_permanent",
  "format",
  "rate_limit",
  "overloaded",
  "billing",
  "server_error",
  "timeout",
  "tls_certificate",
  "context_overflow",
  "model_not_found",
  "session_expired",
  "empty_response",
  "no_error_details",
  "unclassified",
  "unknown",
] as const;
export type FailoverReason = (typeof FAILOVER_REASONS)[number];

/** Codes the architecture adds on top of the failover reasons (AD-10, AD-14, binary lookup). */
export const EXTRA_ERROR_CODES = ["capability_mismatch", "unsupported_version", "cli_not_found"] as const;

export type CliErrorCode = FailoverReason | (typeof EXTRA_ERROR_CODES)[number];

/** How each code reaches OpenClaw's failover logic. The extra codes map to the nearest reason. */
export const FAILOVER_REASON_BY_CODE: Record<CliErrorCode, FailoverReason> = {
  ...Object.fromEntries(FAILOVER_REASONS.map((reason) => [reason, reason])),
  capability_mismatch: "format",
  unsupported_version: "format",
  cli_not_found: "unclassified",
} as Record<CliErrorCode, FailoverReason>;

export type CliErrorInfo = {
  code: CliErrorCode;
  /** False once any tool call started in the turn: a retry could repeat a side effect. */
  retryable: boolean;
  message: string;
};

/** The only error adapters throw. */
export class CliError extends Error implements CliErrorInfo {
  readonly code: CliErrorCode;
  readonly retryable: boolean;

  constructor(info: { code: CliErrorCode; message: string; retryable?: boolean }, options?: { cause?: unknown }) {
    super(info.message, options);
    this.name = "CliError";
    this.code = info.code;
    this.retryable = info.retryable ?? false;
  }

  toInfo(): CliErrorInfo {
    return { code: this.code, retryable: this.retryable, message: this.message };
  }
}

// ---------------------------------------------------------------------------
// Capability manifest (AD-10)
// ---------------------------------------------------------------------------

/** The parity rows of `claude-cli-parity.md`. */
export const PARITY_ROWS = [
  "P1",
  "P2",
  "P3",
  "P4",
  "P5",
  "P6",
  "P7",
  "P8",
  "P9",
  "P10",
  "P11",
  "P12",
  "P13",
  "P14",
  "P15",
  "P16",
  "P17",
  "P18",
  "P19",
] as const;
export type ParityRowId = (typeof PARITY_ROWS)[number];

/** `match` and `approx` and `gap` are decisions; `spike` and `tbd` are open questions. */
export type ParityStatus = "match" | "approx" | "gap" | "spike" | "tbd";

/**
 * What a CLI session can report at open, in the core's own words (AD-2): the transport maps its
 * protocol's fields onto these names.
 */
export type CliCapability = "resumeSession" | "httpMcp" | "imagePrompts";

export type ParityRow = {
  status: ParityStatus;
  note: string;
  /**
   * Capabilities the CLI must report at open while the row is decided (`match` or `approx`).
   * The core fails the turn with `capability_mismatch` when one is missing (AD-10).
   */
  requires?: readonly CliCapability[];
};

export type CapabilityManifest = {
  /** Lowest CLI version the adapter supports. */
  minVersion: string;
  rows: Record<ParityRowId, ParityRow>;
};

const CAPABILITY_LABELS: Record<CliCapability, string> = {
  resumeSession: "session resume",
  httpMcp: "HTTP MCP servers",
  imagePrompts: "image prompts",
};

/** A capability a decided parity row needs from the CLI. */
export type RequiredCapability = { row: ParityRowId; capability: CliCapability };

/** The one `capability_mismatch` error, built by the core and by a transport that checks early (AD-10). */
export function capabilityMismatch(displayName: string, missing: readonly RequiredCapability[]): CliError {
  const what = missing.map((item) => `${CAPABILITY_LABELS[item.capability]} (parity row ${item.row})`).join(" and ");
  return new CliError({
    code: "capability_mismatch",
    message: `Capability mismatch: ${displayName} does not report ${what}, which the plugin's manifest needs. Update the CLI.`,
  });
}

/**
 * The one `session_expired` error for a resume of a chat the CLI does not have, built by the core (before it opens a
 * process) and by a transport whose load failed. The message names "session not found", the words the host classifies
 * the failure by. `detail`: what the CLI said, when it said anything.
 */
export function sessionNotFound(sessionId: string, detail?: string, options?: { cause?: unknown }): CliError {
  const message = `CLI session not found: the CLI does not know session "${sessionId}" in this agent's home (the chat belongs to another agent or was deleted), so it cannot resume.`;
  return new CliError({ code: "session_expired", message: detail ? `${message} ${detail}` : message }, options);
}

/** Builds a manifest where every row is undecided; an adapter overrides the rows it knows. */
export function createManifest(
  minVersion: string,
  overrides: Partial<Record<ParityRowId, ParityRow>>,
): CapabilityManifest {
  const rows = Object.fromEntries(
    PARITY_ROWS.map((id) => [id, overrides[id] ?? { status: "tbd", note: "not researched" }]),
  ) as CapabilityManifest["rows"];
  return { minVersion, rows };
}

// ---------------------------------------------------------------------------
// Adapter port (AD-11)
// ---------------------------------------------------------------------------

/**
 * A CLI permission request, already named in OpenClaw's terms by the adapter (AD-2). The core
 * hands `toolName` and `toolInput` to the host, which owns approval authority.
 */
export type PermissionRequest = {
  /** What the CLI wants to do, as the CLI names it. For logs and display only. */
  title: string;
  /** The CLI's tool kind, for example `execute` or `edit`. */
  kind?: string;
  toolCallId?: string;
  /**
   * The canonical OpenClaw tool name: `exec`, `write`, `edit`, `delete`, `web_fetch`, `web_search`,
   * `read`, `grep`, `glob`, or `mcp__<server>__<tool>` for an MCP tool. Absent when the adapter
   * cannot name the call; the core then rejects it without asking the host.
   */
  toolName?: string;
  /** The action's input, shaped like the input of OpenClaw's tool of that name. */
  toolInput?: Record<string, unknown>;
};

/** The core's answer to a CLI permission request. */
export type PermissionDecision = "allow_once" | "reject_once" | "cancelled";

/** An HTTP MCP server the CLI session is given. The core hands over only its own proxy (AD-12). */
export type McpServerSpec = {
  name: string;
  url: string;
  headers: Readonly<Record<string, string>>;
};

/**
 * What a turn is for. `agent` is the chat itself. `side-question` is a throwaway question beside
 * it: no OpenClaw tools, every permission request rejected, never resumed (parity row P18).
 */
export type ExecutionMode = "agent" | "side-question";

export type OpenParams = {
  /** The CLI binary, absolute or on PATH. */
  command: string;
  /** The adapter's `launchArgs`, as OpenClaw passes them back. */
  args: readonly string[];
  /** Working directory of the turn. OpenClaw's. */
  cwd: string;
  env: Record<string, string>;
  modelId: string;
  /**
   * OpenClaw's thinking level for the turn (`off`, `low`, `medium`, `high`, ...). With no level set,
   * OpenClaw 2026.10.3 sends its own default (`medium` for a reasoning row, `off` otherwise), so it is
   * absent only when the host gives none. An adapter whose model has an effort setting picks the
   * matching variant at open.
   */
  thinkingLevel?: string;
  /** Defaults to `agent`. A side question has no `resumeSessionId` and no `mcpServers`. */
  executionMode?: ExecutionMode;
  /**
   * Whether the host really offers its own shell tool (`exec`) to the model in this turn (read from its tool list). When it does
   * not, the CLI has no shell at all, and an adapter should keep its most restrictive mode.
   */
  hostShell?: boolean;
  /**
   * The host serves no shell in this turn, but its tool list holds an OpenClaw tool that changes files or records
   * (`write`, `edit`, ...). An adapter whose restrictive mode makes the model refuse every change should open in its
   * acting mode then, as long as the CLI's own shell and write stay denied by its permissions (issue #102).
   */
  hostWrites?: boolean;
  /** The native session ID to resume. Set only when OpenClaw says to resume. */
  resumeSessionId?: string;
  /** MCP servers for the native session, given at both new and resumed sessions. */
  mcpServers?: readonly McpServerSpec[];
  /**
   * What the manifest's decided rows need from the CLI (AD-10). A transport that learns the CLI's
   * capabilities before it creates a session should fail with `capabilityMismatch` right then.
   * The core checks the session's report again after the open, for transports that do not.
   */
  requiredCapabilities?: readonly RequiredCapability[];
  /** Answers a CLI permission request. */
  onPermissionRequest: (request: PermissionRequest) => Promise<PermissionDecision>;
  /**
   * Called once with the process ID as soon as the process exists, before any handshake, so the
   * core can record it (AD-14). Not called when the process could not be started. `info` says how
   * the process is stopped; an adapter that does not pass it leaves the core with the pid alone.
   */
  onProcessStart?: (pid: number, info?: ProcessStartInfo) => void;
  /**
   * Called when an open phase ends, with the milliseconds it took (at least 1). Only phases that
   * ran are reported, and a phase that failed is reported too. For the turn's timing line; an
   * observer that throws is ignored.
   */
  onPhase?: (phase: OpenPhase, ms: number) => void;
  signal?: AbortSignal;
};

/**
 * The phases of opening a process that a transport can time: `spawn` (the call until the process
 * exists), `initialize` (the request until its answer, so a slow process boot lands here), `login`,
 * `new_session` or `load_session` (whichever ran), `set_mode`, and `set_model` (only the request
 * that switches the model).
 */
export type OpenPhase = "spawn" | "initialize" | "login" | "new_session" | "load_session" | "set_mode" | "set_model";

/**
 * What a transport tells the core about a process it started. `processGroup`: the process leads
 * its own process group (POSIX), and the transport stops the whole group wherever it stops the
 * process, so children the CLI starts (a worker, language servers) go with it.
 */
export type ProcessStartInfo = { processGroup: boolean };

/** One image for a prompt (parity row P13): its type from the file's first bytes, and its bytes in base64. Never logged. */
export type PromptImage = { mimeType: string; data: string };

/** One live conversation with a CLI process. */
export interface CliSession {
  /** The native session ID. */
  readonly sessionId: string;
  /** The OS process ID, when the session runs in its own process. */
  readonly pid?: number;
  /** False once the process exited or the session was closed. */
  readonly alive: boolean;
  /** What the CLI reported at open. Absent: the session reports nothing and is not checked. */
  readonly capabilities?: ReadonlySet<CliCapability>;
  /**
   * The most tokens one model request of this session can hold, when the adapter knows it: the
   * model's context window, or a ceiling the adapter picks for a model without one. A turn's usage
   * whose context reading exceeds it is a sum over several requests, not a context size.
   * Absent: unknown, usage is passed on as reported.
   */
  readonly contextCeiling?: number;
  /**
   * Sends one prompt and yields the turn's events. The last event is `result` or `error`. The images
   * follow the text in the CLI's protocol; an empty text sends no text.
   */
  prompt(text: string, images?: readonly PromptImage[]): AsyncIterable<NormalizedEvent>;
  /** Asks the CLI to stop the running turn and answers pending permission requests `cancelled`. */
  cancel(): Promise<void>;
  /** Ends the process. Safe to call twice. */
  close(): Promise<void>;
  /** Resolves when the process has exited. */
  waitForExit(): Promise<void>;
}

/** Environment variables an adapter adds so its CLI keeps its state in the per-agent home. */
export type HomeEnv = Readonly<Record<string, string>>;

/**
 * What a login probe found. `available`: a working login. `missing`: none (logged out, a refused key, no CLI to ask).
 * `unreadable`: the CLI answered, but not with a login it could confirm (a degraded `status`, an unclear key check).
 * `unanswered`: the CLI gave no answer in time (it timed out or did not exit), so nothing is known either way.
 */
export type AuthStatus = "available" | "missing" | "unreadable" | "unanswered";

export type AuthProbeParams = {
  command: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
};

/** One model the CLI offers the account, as the plugin names it. */
export type CliModel = {
  /** The stable, readable name: `<backendId>/<name>` is the model ref the user types. */
  name: string;
  /** What `/model` shows. */
  label: string;
  /** The CLI's exact ID for the model (it may hold brackets and commas). The adapter maps `name` onto it. */
  id: string;
  /** True when the CLI shows the model has a reasoning-effort setting. Absent: it does not. */
  reasoning?: boolean;
  /** The model's context window in tokens, when the CLI states it or the adapter knows it. Absent: unknown, the host's default applies. */
  contextWindow?: number;
};

export type ListModelsParams = {
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  /** Longest the listing may take. */
  timeoutMs?: number;
  /** As `OpenParams.onProcessStart`: lets the core record the listing's process (AD-14). */
  onProcessStart?: (pid: number, info?: ProcessStartInfo) => void;
  signal?: AbortSignal;
};

export type CheckVersionParams = {
  command: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
};

/** What the core tells an adapter about a finished turn, to look up its usage (times are epoch ms). */
export type UsageQuery = {
  /** The native session id the turn ran in. */
  sessionId: string;
  /** Just before the prompt was sent. */
  startedAt: number;
  /** When the CLI reported the turn's result. */
  endedAt: number;
  /** The turn's env: the host's plus the per-agent home's. */
  env: Readonly<Record<string, string | undefined>>;
  /** Aborts when the host cancels the turn; the wait ends at once. */
  signal?: AbortSignal;
};

/** `usage` is absent when the adapter has none; `warning` is a short log line (no secrets, no response bodies). */
export type UsageReport = { usage?: NormalizedUsage; warning?: string };

/** One quota window a CLI reports: the share used (0 to 100) and when it resets (epoch ms). */
export type QuotaWindow = { label: string; usedPercent: number; resetAt?: number };

/** What a CLI reported about the account's plan quota. Only reported values: the plugin estimates nothing. */
export type QuotaSnapshot = {
  /** Plan name as the CLI's vendor shows it. */
  plan?: string;
  /** Limits the vendor reports. Empty when it reports none. */
  windows: QuotaWindow[];
  /** One plain line, such as spend against the spend limit, for what no window can show. */
  summary?: string;
  /** Set when this is an earlier reading, because the vendor could not be asked now: epoch ms of that reading. */
  staleSince?: number;
};

/** What the core asks of an adapter for a quota reading. */
export type QuotaQuery = {
  /** The account's API key. Never logged. */
  apiKey: string;
  /** Aborts when the caller stops waiting; a request that other callers share goes on. */
  signal?: AbortSignal;
};

/** `snapshot` is absent when the adapter has nothing to show; `warning` is a short log line (no secrets, no response bodies). */
export type QuotaReport = { snapshot?: QuotaSnapshot; warning?: string };

/** A host the core can install a managed CLI on: `<os>-<arch>`, Linux with glibc only. */
export type ManagedPlatform = "linux-x64" | "linux-arm64" | "darwin-x64" | "darwin-arm64";

/** One pinned package of a managed install. */
export type ManagedPackage = {
  /** HTTPS URL under the spec's `origin`. */
  url: string;
  /** Lowercase hex sha256 of the package file. */
  sha256: string;
  /** The package file's size. */
  bytes: number;
  /** The total size of the files it unpacks to (the unpack limit and the disk need). */
  unpackedBytes: number;
};

/**
 * Adapter data for a CLI the plugin may install itself into its own folder (AD-17). The core
 * downloads, checks, and unpacks; it never runs an install script or a shell.
 */
export type ManagedInstallSpec = {
  /** The pinned version; the launcher's `--version` must print it. */
  version: string;
  /** The only origin downloads come from, for example `https://downloads.example.com`. */
  origin: string;
  /** The packages per supported host. A host missing here gets the manual path. */
  platforms: Partial<Record<ManagedPlatform, ManagedPackage>>;
  /** Leading path parts to drop when unpacking, like `tar --strip-components`. */
  stripComponents: number;
  /** The launcher's path inside the unpacked folder. */
  launcher: string;
  /** The manual install instructions, linked whenever the plugin does not install. */
  docsUrl: string;
};

export type CheckKeyParams = {
  command: string;
  /** The env for the check; the key is in it under `apiKeyEnvVar`, never in an argument. */
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
};

/**
 * A one-shot text turn the host asks for outside a chat (a connection check, a skill review): one
 * prompt in, the reply's text out, no tools, no images, no session to resume.
 */
export type CompleteParams = {
  /** The CLI binary, absolute or on PATH. */
  command: string;
  /** The adapter's `launchArgs`. */
  args: readonly string[];
  /**
   * The env for the process: the Gateway's without `clearEnv`, the plugin config's `env`, and the
   * key under `apiKeyEnvVar` when there is one. Never logged.
   */
  env: Record<string, string>;
  /** The model the host asked for, as the plugin names it. */
  modelId: string;
  /** The whole request as one text. */
  prompt: string;
  /** Aborts the turn: the process is stopped. */
  signal?: AbortSignal;
};

/** What one CLI provider supplies to the core. Adapters import only this module and transports. */
export interface CliAdapter {
  /** Short CLI name, for example `acme`. The backend ID is `<id>-cli`. */
  readonly id: string;
  readonly displayName: string;
  /** Provider name in OpenClaw's lists (provider label, Connect group). Defaults to `displayName`. */
  readonly providerLabel?: string;
  /** Default binary name. */
  readonly command: string;
  /** Arguments that start the CLI in its session mode, for example `["acp"]`. */
  readonly launchArgs: readonly string[];
  /** The model ref to use for a quick check, for example `acme-cli/auto`. */
  readonly defaultModel: string;
  /** Maps an OpenClaw model ID onto a CLI model ID where they differ. */
  readonly modelAliases?: Readonly<Record<string, string>>;
  readonly manifest: CapabilityManifest;
  /**
   * Native tools (canonical names, see `PermissionRequest.toolName`) the CLI keeps available in
   * every turn and the adapter cannot switch off per turn, for example a reader its permission
   * file allows. The core claims exact tool-availability enforcement only for a run whose native
   * selection contains all of them.
   */
  readonly alwaysOnNativeTools: readonly string[];
  /**
   * Optional. Id of a second static permission profile that closes all `alwaysOnNativeTools`. The
   * core passes it to `prepareHome` for a run whose native selection contains none of them. Without
   * it such a run is refused.
   */
  readonly restrictedProfileId?: string;
  /**
   * How long the CLI's MCP client waits for one tool call before it gives up without hanging up, in
   * ms. When set, the core's proxy stops a call 5 s before that (see `StartMcpProxyOptions`).
   */
  readonly mcpCallTimeoutMs?: number;
  /**
   * Env keys the host removes from the Gateway's env before a turn, and the core removes before
   * it lists models or probes the login: endpoint overrides, harness and debug switches. Never a
   * key that carries the CLI's login.
   */
  readonly clearEnv: readonly string[];
  /**
   * Optional. Name of the env var that carries the CLI's API key, for example `ACME_API_KEY`.
   * When set, the provider offers a method that saves a key as an OpenClaw auth profile, and the
   * core hands that key to the CLI process under this name.
   */
  readonly apiKeyEnvVar?: string;
  /** Optional. The command line that logs the CLI in, shown when the login is missing. Default `<command> login`. */
  readonly loginCommand?: string;
  /**
   * Optional. Where the CLI itself keeps a copy of a key it ran with, for the remove method's note,
   * for example `~/.config/acme/auth.json`.
   */
  readonly keyCopyPath?: string;
  /** Optional. The command line that removes the CLI's own copy in `keyCopyPath` (it logs the CLI out). */
  readonly logoutCommand?: string;
  /**
   * Optional. Env that makes the CLI keep what it caches about a key it was given (a copy of the
   * key, tokens) under `dir` instead of the user's own config. The core sets it for every run that
   * gets a key from the plugin (an auth profile or the plugin config), in a folder it owns and
   * deletes when that key is gone, so a removed key stops working and never reads as the CLI's own
   * login. Absent: the CLI caches wherever it does.
   */
  keyCacheEnv?(dir: string): HomeEnv;
  /**
   * Optional. The pinned package the provider's Connect methods may install when the CLI is
   * missing or too old (AD-17). Absent: they only point at the manual install.
   */
  readonly managedInstall?: ManagedInstallSpec;
  /**
   * Optional. Asks the CLI whether the key in `params.env` works, before the API key method saves
   * it: `valid`, `invalid` (the CLI refused it), or `unknown` (no clear answer). It never logs or
   * echoes the key. By contract it does not throw; the core treats a throw as `unknown`.
   */
  checkKey?(params: CheckKeyParams): Promise<"valid" | "invalid" | "unknown">;
  /**
   * Checks the installed CLI against `manifest.minVersion` (AD-14). Resolves `"ok"`, or a
   * warning when the version cannot be read (the turn still runs). Throws `CliError`:
   * `unsupported_version` for a version below the floor, `cli_not_found` for a missing binary.
   */
  checkVersion(params: CheckVersionParams): Promise<"ok" | { warning: string }>;
  /** Asks the CLI whether its own login works, without reading token material. */
  probeAuth(params: AuthProbeParams): Promise<AuthStatus>;
  /**
   * Sets up the per-agent home (AD-6): the directory is the core's choice, the CLI's variable
   * names and file format are the adapter's. Writes only static permissions (AD-9), safe to call
   * for the same home from parallel turns. `profile` is `restrictedProfileId` or unset (default). Returns the env additions that point the CLI at it.
   */
  prepareHome(home: string, profile?: string): Promise<HomeEnv>;
  /** Starts the process and the native session. Throws `CliError` only. */
  open(params: OpenParams): Promise<CliSession>;
  /**
   * Lists the account's models from the CLI itself, without spending tokens or running a turn.
   * `name` is unique and stable; `open` accepts it as `OpenParams.modelId`. Throws `CliError` only.
   * It settles only after the process it started has exited (the core releases the process's lock
   * then), also when `signal` aborts.
   */
  listModels(params: ListModelsParams): Promise<readonly CliModel[]>;
  /**
   * Optional. Runs one text-only turn in a throwaway process and home: read-only mode, no MCP
   * server, every permission request rejected, nothing kept afterwards. Yields the turn's events;
   * the last one is `result` or `error` (failures, a missing CLI included, arrive as `error`). It
   * settles only after the process has exited, also when `signal` aborts. Absent: the host's own
   * requests for this provider (a connection check) cannot run.
   */
  complete?(params: CompleteParams): AsyncIterable<NormalizedEvent>;
  /**
   * Optional. Looks up the turn's token usage for a CLI that does not report it in-session. The
   * core calls it once per turn that ended with `result` and has no `usage` event, after the
   * closing tool records. The adapter bounds its own time (AD-11) and answers `{}` when it has no
   * usage; by contract it does not throw, and the core treats a throw as no usage.
   */
  readUsage?(query: UsageQuery): Promise<UsageReport>;
  /**
   * Optional. Reads the account's plan quota for OpenClaw's usage surfaces. It is never called from
   * a turn. The adapter caches, merges concurrent calls, backs off after a failure, and answers
   * the last snapshot marked `staleSince` (or none) then; by contract it does not throw, and the
   * core treats a throw as no snapshot. Absent: the provider offers no quota.
   */
  readQuota?(query: QuotaQuery): Promise<QuotaReport>;
  /**
   * Optional. Removes what the CLI stored for a throwaway native session: one that was created and
   * then refused (a capability mismatch the transport could not see earlier), and a side
   * question's, once its process has exited. The core calls it only for a session it opened as a
   * new chat, never for a resumed one. Failures are ignored.
   */
  discardSession?(params: { env: Record<string, string>; sessionId: string }): Promise<void>;
  /**
   * Optional. Whether the CLI has a native chat stored under this id in the home the env names: `false` only when
   * the store is there and the chat is not (deleted, or another home's), `undefined` when the adapter cannot tell.
   * The core asks it before a resume opens a CLI process or registers the turn with the host: a lost chat then fails
   * as `session_expired` before the run's MCP grant is used, so the host's fresh retry can still register it (P15).
   * Should never throw; the core counts a throw or a rejection as "cannot tell".
   */
  sessionStored?(params: { env: Record<string, string>; sessionId: string }): Promise<boolean | undefined>;
}
