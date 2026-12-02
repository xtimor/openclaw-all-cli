import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect } from "vitest";
import { FAKE_CURSOR_AGENT } from "../fixtures/paths.ts";
import {
  openclaw,
  openclawAsync,
  startGateway,
  waitFor,
  type OpenClawResult,
  type TestGateway,
} from "../live/harness.ts";

/**
 * The Gateway regression tier (epic-regression-gate): the packed plugin in a fresh OpenClaw of a chosen
 * version, a real Gateway, and `fake-cursor-agent` as the CLI. Run it with `scripts/regression.sh gateway`,
 * which prepares `.regression/openclaw-<version>` and sets `SPIKE_DIR` to it; the files run only with
 * `OPENCLAW_ALL_CLI_REGRESSION=1`, so `npm test` skips them and starts no Gateway.
 */
export const REGRESSION = process.env.OPENCLAW_ALL_CLI_REGRESSION === "1";

/** Per-test timeout: a Gateway start, the plugin's catalog load, and a few fake turns. */
export const REGRESSION_TIMEOUT_MS = 300_000;

/** The plugin's whole cursor-cli config entry: setting it replaces `command` and drops any `env` a case set. */
export const CURSOR_CONFIG_KEY = "plugins.entries.openclaw-all-cli.config.cursor-cli";

/** The plugin's config key for the CLI command. */
export const CURSOR_COMMAND_KEY = `${CURSOR_CONFIG_KEY}.command`;

/**
 * `describe` when the tier is enabled, `describe.skip` otherwise. Enabled, it refuses to run against any
 * OpenClaw but one under `.regression/`: the dev setup (`.spike/`) and `~/.openclaw` are never touched.
 */
export const describeRegression: typeof describe = REGRESSION ? guardedDescribe() : (describe.skip as typeof describe);

function guardedDescribe(): typeof describe {
  const spike = process.env.SPIKE_DIR ?? "";
  if (!spike.includes(`${sep}.regression${sep}`)) {
    throw new Error(`The Gateway regression tier runs only through scripts/regression.sh (SPIKE_DIR under .regression/, got '${spike}').`);
  }
  return describe;
}

let readVersion: [number, number, number] | undefined;
/**
 * The OpenClaw version under test as `[year, month, patch]`: `OPENCLAW_VERSION` (scripts/regression.sh exports it), else
 * `openclaw --version`. Throws with the text it read when that holds no version, so no check runs on a guessed one;
 * only a good reading is kept, so the next call reads again. (Not the live harness's `openclawVersion`: that one keeps a
 * failed reading as `[0, 0, 0]` for the rest of the run.)
 */
export function openclawVersion(): [number, number, number] {
  if (readVersion) return readVersion;
  const text = process.env.OPENCLAW_VERSION?.trim() || openclaw(["--version"], { timeoutMs: 60_000 }).stdout;
  const match = /\b(\d{4})\.(\d{1,2})\.(\d{1,3})\b(-[0-9A-Za-z.]+)?/.exec(text);
  if (!match) throw new Error(`Cannot tell the OpenClaw version from '${text.slice(0, 200)}' (OPENCLAW_VERSION is '${process.env.OPENCLAW_VERSION ?? ""}').`);
  readVersionText = match[0];
  return (readVersion = [Number(match[1]), Number(match[2]), Number(match[3])]);
}

let readVersionText: string | undefined;
/**
 * The OpenClaw version as the plugin reads it from the host (`2026.12.1`, `2026.12.1-beta.2`), prerelease tag
 * included. For checks that follow the plugin's own version rules.
 */
export function openclawVersionText(): string {
  openclawVersion();
  return readVersionText!;
}

/**
 * Whether the older catalog checks gated on it run on this version: true before 2026.11. Every version runs the
 * plugin's catalog offline now: 2026.10.x through the provider-catalog entry, 2026.11.x through the runtime provider
 * (before the plugin's fix for #123 that provider had no catalog, and 2026.11.x listed no cursor-cli model). The
 * `useRegressionGateway` files require the listing on every version (the `#123` scenario and #12/#46 among them). The
 * checks still gated on this (auth-setup's Test connection and #98, managed-cli, update-path, the UI tier) were
 * written for 2026.10.x and stay 2026.10-only until each is shown to hold on 2026.11.
 */
export function runsOfflineCatalog(): boolean {
  const [year, month] = openclawVersion();
  return year < 2026 || (year === 2026 && month < 11);
}

/** A free TCP port on the loopback interface. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export type FakeCommand = {
  /** The executable shim to set as `cursor-cli.command`. */
  command: string;
  /** The fake's request log (`FAKE_CURSOR_LOG`), one JSON line per request. */
  log: string;
  /** One line per process the shim started (its pid), so a test can stop what the Gateway left. */
  pids: string;
};

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * Writes an executable shim `<root>/<name>` that runs `fake-cursor-agent` with a request log and the
 * given `FAKE_CURSOR_*` knobs. The shim execs the fake, so the pid it records is the fake's own.
 */
export function fakeCommand(root: string, name: string, env: Record<string, string> = {}): FakeCommand {
  const command = join(root, name);
  const log = join(root, `${name}.jsonl`);
  const pids = join(root, `${name}.pids`);
  const exports = Object.entries({ ...env, FAKE_CURSOR_LOG: log })
    .map(([key, value]) => `export ${key}=${shellQuote(value)}\n`)
    .join("");
  writeFileSync(
    command,
    `#!/bin/sh\n${exports}echo $$ >> ${shellQuote(pids)}\nexec ${shellQuote(process.execPath)} ${shellQuote(FAKE_CURSOR_AGENT)} "$@"\n`,
  );
  chmodSync(command, 0o755);
  return { command, log, pids };
}

/** One request the fake logged, with the pid of the process that logged it. */
export type FakeLogEntry = { method?: string; params?: any; t: number; pid?: number; [key: string]: unknown };

/** The fake's request log, parsed; empty when the fake never ran. */
export function readFakeLog(file: string): FakeLogEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as FakeLogEntry);
}

/**
 * The pids of the plugin's model listings in a fake log, told apart by where they run: a listing opens its throwaway
 * session in the Gateway's temp dir (`cwd: tmpdir()` in `listModels`, src/adapters/cursor/index.ts), a chat in its
 * workspace. OpenClaw 2026.11 runs the provider catalog, so a Gateway lists the models on its own schedule (a
 * `models.list` refresh, a run's model resolution) beside the turns a scenario runs. `listingCwd` is that Gateway's
 * temp dir: the test's own unless the Gateway got another TMPDIR.
 */
export function listingPids(lines: readonly FakeLogEntry[], listingCwd: string = tmpdir()): Set<number> {
  const cwds = new Set([listingCwd, realpathOr(listingCwd)]);
  const pids = new Set<number>();
  for (const line of lines) {
    if (line.method !== "session/new" || line.pid === undefined) continue;
    const cwd = (line.params as { cwd?: unknown } | undefined)?.cwd;
    if (typeof cwd === "string" && (cwds.has(cwd) || cwds.has(realpathOr(cwd)))) pids.add(line.pid);
  }
  return pids;
}

/** `path` with its links resolved, or as given when it cannot be resolved. */
function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The text of a logged `session/prompt` (its text blocks, joined as the fake joins them). */
export function promptText(entry: FakeLogEntry): string {
  const blocks = (entry.params?.prompt ?? []) as Array<{ text?: string }>;
  return blocks.map((block) => block.text ?? "").join("\n");
}

/** A scenario file's own OpenClaw state; see `isolatedState`. */
export type IsolatedState = {
  /** The file's `SPIKE_DIR` (state and config), under `.regression/`. */
  dir: string;
  /**
   * Keeps the file's host logs (`<dir>/state/logs`, where OpenClaw 2026.11+ writes them, and each existing file of
   * `extraLogs`, such as the Gateway's console log) in the shared state's `state/logs/<basename of dir>/`, where CI's
   * failure-log step collects them, then points `SPIKE_DIR` back at the shared state and removes `dir`. Call it after
   * the file's Gateway stopped and before its temp dir is removed. Never throws for a log it cannot keep.
   */
  restore(extraLogs?: readonly string[]): void;
};

/**
 * Gives the calling scenario file an OpenClaw state and config of its own, for a scenario whose config must never reach
 * the tier's shared state (the config outlives the file: a second agent in `agents.entries` changes how every later
 * Gateway loads the plugin). The new `SPIKE_DIR` lies beside the shared one under `.regression/`, links the tier's
 * Node and OpenClaw, has `gateway.auth.mode none`, and gets the plugin the tier installed, packed again from the
 * shared state (so a `--tgz` run tests the same build). It sets `process.env.SPIKE_DIR`, which every harness call
 * passes on; Vitest runs each file in a worker of its own, so the other files keep the shared state.
 */
export function isolatedState(name: string): IsolatedState {
  const shared = process.env.SPIKE_DIR ?? "";
  if (!shared.includes(`${sep}.regression${sep}`)) throw new Error(`isolatedState needs the tier's SPIKE_DIR under .regression/, got '${shared}'.`);
  const dir = mkdtempSync(join(dirname(shared), `scenario-${name}-`));
  const restore = (extraLogs: readonly string[] = []) => {
    try {
      const kept = join(shared, "state", "logs", basename(dir));
      mkdirSync(kept, { recursive: true });
      const hostLogs = join(dir, "state", "logs");
      if (existsSync(hostLogs)) cpSync(hostLogs, join(kept, "state-logs"), { recursive: true });
      for (const file of extraLogs) if (existsSync(file)) copyFileSync(file, join(kept, basename(file)));
    } catch (error) {
      console.warn(`Could not keep the logs of ${dir}: ${String(error)}`);
    }
    process.env.SPIKE_DIR = shared;
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    for (const part of ["node", "openclaw"]) symlinkSync(join(shared, part), join(dir, part));
    // The tier's Node is first on PATH (scripts/regression.sh). The installed copy holds the packed files; its own
    // dependencies stay out of the pack, and the install below fetches them as the tier's install did.
    const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", dir, join(shared, "state", "extensions", "openclaw-all-cli")], {
      encoding: "utf8",
      timeout: 60_000,
    });
    const tarball = (packed.stdout ?? "").trim().split("\n").at(-1) ?? "";
    if (packed.status !== 0 || !tarball.endsWith(".tgz")) throw new Error(`npm pack of the installed plugin failed:\n${packed.stdout}${packed.stderr}`);
    process.env.SPIKE_DIR = dir;
    configure({ "gateway.auth.mode": "none" });
    const installed = openclaw(["plugins", "install", "--force", "--accept-capabilities", join(dir, tarball)], { timeoutMs: 180_000 });
    if (installed.status !== 0) throw new Error(`plugins install into ${dir} failed:\n${installed.stdout}${installed.stderr}`);
    return { dir, restore };
  } catch (error) {
    restore();
    throw error;
  }
}

/** Sets config values with `openclaw config set`: strings as they are, anything else as strict JSON. */
export function configure(entries: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(entries)) {
    const args =
      typeof value === "string" ? ["config", "set", key, value] : ["config", "set", key, JSON.stringify(value), "--strict-json"];
    const result = openclaw(args, { timeoutMs: 30_000 });
    if (result.status !== 0) throw new Error(`openclaw config set ${key} failed:\n${result.stdout}${result.stderr}`);
  }
}

type ProcessRow = { pid: number; ppid: number; pgid: number; args: string };

/** Every process on the host now (pid, parent, group, command line), from one `ps` snapshot. */
function processTable(): Map<number, ProcessRow> {
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,args="], { encoding: "utf8" });
  const table = new Map<number, ProcessRow>();
  for (const line of (listed.stdout ?? "").split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) table.set(Number(match[1]), { pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), args: match[4]! });
  }
  return table;
}

/** SIGKILL to one process, ignoring one that is already gone. */
function killPid(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone in between.
  }
}

/** The pids the shim recorded, read from its file. */
function recordedPids(fake: FakeCommand): number[] {
  if (!existsSync(fake.pids)) return [];
  return readFileSync(fake.pids, "utf8")
    .split(/\s+/)
    .map(Number)
    .filter((pid) => pid > 0);
}

/**
 * The recorded pids that still run fake-cursor-agent. A pid whose command line no longer names the fake was
 * recycled by an unrelated process and is left alone.
 */
export function liveFakes(fake: FakeCommand): number[] {
  const table = processTable();
  return recordedPids(fake).filter((pid) => table.get(pid)?.args.includes(FAKE_CURSOR_AGENT) === true);
}

/** SIGKILL to every recorded process that is still the fake (see `liveFakes`), one process at a time. */
export function killFakes(fake: FakeCommand): void {
  for (const pid of liveFakes(fake)) killPid(pid);
}

/**
 * The end of a scenario file (its `afterAll`): stops the Gateway, waits a moment for the plugin to stop the fake's
 * processes, SIGKILLs any left (with a warning naming them), and removes the file's temp dir.
 */
export async function finishRegression(parts: { stop?: () => Promise<void>; fakes?: Array<FakeCommand | undefined>; root?: string }): Promise<void> {
  // The fakes are killed and the temp dir removed even when the stop throws; the stop's error still fails the hook.
  try {
    await parts.stop?.();
  } finally {
    for (const fake of parts.fakes ?? []) {
      if (!fake) continue;
      await waitFor(() => liveFakes(fake).length === 0, 10_000, 250);
      const leftover = liveFakes(fake);
      if (leftover.length > 0) console.warn(`fake cursor-agent processes left after the Gateway stopped: ${leftover.join(", ")}`);
      killFakes(fake);
    }
    if (parts.root) rmSync(parts.root, { recursive: true, force: true });
  }
}

/** The text of a chat message: a string, or the text parts of its `content` (string or parts), or its `text`. */
export function chatMessageText(message: any): string {
  if (typeof message === "string") return message;
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) return message.content.map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text : "")).join("");
  return typeof message?.text === "string" ? message.text : "";
}

/** A short random ID (8 hex characters) for the session IDs, replies and keys of one case. */
export const shortId = (): string => randomUUID().slice(0, 8);

/** The session key of `openclaw agent --session-id <sessionId>` (for `agent`, default `main`), as `chat.send` and `sessions.*` take it. */
export const explicitKey = (sessionId: string, agent = "main"): string => `agent:${agent}:explicit:${sessionId}`;

/** A finished command's exit code and whole output, for an assertion message. */
export const runOutput = (run: { status: number | null; stdout: string; stderr: string }): string =>
  `exit ${run.status}\n--- stdout\n${run.stdout}\n--- stderr\n${run.stderr}`;

/** The plugin's cursor-cli home for the main agent in the current state (`SPIKE_DIR`): its permission profiles, its chats. */
export const cursorHome = (): string => join(process.env.SPIKE_DIR ?? "", "state", "agents", "main", "agent", "openclaw-all-cli", "cursor-cli");

/** The fake's log lines, one per line (method, ACP session, pid, and whether a key reached it), for an assertion message. */
export const describeFakeLines = (lines: readonly FakeLogEntry[]): string =>
  lines
    .map((line) => `${line.method ?? line.event}${line.params?.sessionId ? ` ${line.params.sessionId}` : ""}${line.pid ? ` pid=${line.pid}` : ""}${line.keyed === undefined ? "" : ` keyed=${String(line.keyed)}`}`)
    .join("\n") || "(none)";

export type RegressionGateway = TestGateway & {
  /**
   * What the readiness wait saw: `cursor-cli` (the catalog listed a cursor-cli model) or `empty` (this
   * OpenClaw listed no model at all, so the catalog could not show readiness; see `startRegressionGateway`), or
   * `skipped` (the caller asked for no readiness wait: a Gateway that does not load the plugin at start).
   */
  catalog: "cursor-cli" | "empty" | "skipped";
  /** The file that holds the Gateway's console log (stdout and stderr), when one was asked for; see `gatewayLog`. */
  log?: string;
  /** Stops the Gateway's process group, then SIGKILLs every process of its tree that is still there. */
  stop(): Promise<void>;
};

/** The Gateway's process tree and process group (the Gateway included), from one snapshot. */
function gatewayProcesses(root: number): ProcessRow[] {
  const table = processTable();
  const found = new Map<number, ProcessRow>();
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    const row = table.get(pid);
    if (row && !found.has(pid)) found.set(pid, row);
    for (const child of table.values()) if (child.ppid === pid && !found.has(child.pid)) queue.push(child.pid);
  }
  for (const row of table.values()) if (row.pgid === root) found.set(row.pid, row);
  return [...found.values()];
}

/**
 * One `models.list` call: the IDs of the `cursor-cli` rows and the number of all rows, or why the call failed. A
 * cursor-cli row is listed only while the plugin's catalog says the CLI's login works (OpenClaw 2026.10.3).
 */
export function cursorCatalog(port: number): { cursor: string[]; all: number } | { error: string } {
  const listed = openclaw(["gateway", "call", "models.list", "--params", "{}", "--port", String(port), "--json", "--timeout", "10000"], {
    timeoutMs: 15_000,
  });
  if (listed.status !== 0) return { error: `exit ${listed.status}: ${listed.stdout}${listed.stderr}`.slice(0, 2_000) };
  try {
    const models = (JSON.parse(listed.stdout) as { models?: Array<{ provider?: string; id?: string }> }).models;
    if (!Array.isArray(models)) return { error: `no models array: ${listed.stdout.slice(0, 2_000)}` };
    return { cursor: models.filter((model) => model.provider === "cursor-cli").map((model) => String(model.id)), all: models.length };
  } catch {
    return { error: `not JSON: ${listed.stdout.slice(0, 2_000)}` };
  }
}

/** `cursorCatalog` in one shape: a failed call lists no cursor-cli row, counts `all` as -1, and keeps its `error`. */
export function catalogNow(port: number): { cursor: string[]; all: number; error: string | undefined } {
  const rows = cursorCatalog(port);
  return "error" in rows ? { cursor: [], all: -1, error: rows.error } : { ...rows, error: undefined };
}

/** Polls `catalogNow` every 2 s until a successful call's cursor-cli IDs satisfy `holds` or `timeoutMs` passes; returns the last reading. */
export async function waitCatalog(port: number, holds: (ids: string[]) => boolean, timeoutMs = 60_000): Promise<ReturnType<typeof catalogNow>> {
  let last = catalogNow(port);
  await waitFor(() => holds((last = catalogNow(port)).cursor) && last.error === undefined, timeoutMs, 2_000);
  return last;
}

/** A cursor-cli row of the Gateway's `models.list`, the fields the scenarios read. */
export type CursorRow = { id?: string; provider?: string; contextWindow?: number; available?: boolean; unavailableReason?: string };

/**
 * The Gateway's cursor-cli rows from `models.list` with `refresh: true`, asked every 2 s until `holds` is true of their
 * IDs; returns those rows. Throws when `timeoutMs` passes first, naming the last rows and the last failed call's error.
 * OpenClaw 2026.11 keeps the prepared model catalog in its state database and serves it at the next start, so a plain
 * read right after a start can show the rows an earlier Gateway on the same state listed (another scenario file's fake,
 * seen on 2026.11.13); `refresh` runs the provider catalogs again, the plugin's listing of this file's fake among them.
 */
export async function refreshedCursorRows(port: number, holds: (ids: string[]) => boolean, timeoutMs = 60_000): Promise<CursorRow[]> {
  let rows: CursorRow[] = [];
  let lastError: string | undefined;
  const read = () => {
    try {
      const listed = gatewayCall(port, "models.list", { refresh: true }, 30_000) as { models?: CursorRow[] };
      rows = (listed.models ?? []).filter((row) => row.provider === "cursor-cli");
    } catch (error) {
      rows = [];
      lastError = error instanceof Error ? error.message : String(error);
    }
    return holds(rows.map((row) => String(row.id)));
  };
  if (await waitFor(read, timeoutMs, 2_000)) return rows;
  throw new Error(
    `The Gateway on port ${port} did not list the expected cursor-cli rows in ${timeoutMs} ms (models.list with refresh). ` +
      `Last rows: ${JSON.stringify(rows.map((row) => row.id))}. Last failed call: ${lastError ?? "none"}`,
  );
}

/** The whole of a `startRegressionGateway` call (health, catalog and startup waits): see its Budget note. */
export const GATEWAY_START_BUDGET_MS = 180_000;

/** How long an empty `models.list` ends the catalog wait once the Gateway logged that its catalog fetch failed. */
const CATALOG_FAILED_EMPTY_MS = 5_000;

/** The Gateway's own report that it could not fetch its model catalog (OpenClaw 2026.11+ takes it from catalog.openclaw.ai). */
const CATALOG_FETCH_FAILED = "remote model catalog refresh failed";

/**
 * `startGateway`, then a wait until the Gateway's catalog lists a `cursor-cli/` model: the plugin's catalog
 * loads several seconds after the port opens (about 12 s on OpenClaw 2026.10.3), and a turn before it sees no
 * plugin rows. Throws (after stopping the Gateway) when other providers are listed but cursor-cli never is, or
 * when `models.list` keeps failing.
 *
 * Unless `requireCatalog`, an OpenClaw whose successful `models.list` calls list no model at all for `emptyMs` (default
 * 30 s) ends the wait with `catalog: "empty"`, and the turns themselves are the check. On 2026.11+ offline that is a
 * Gateway whose plugin lists no row (no login, a refused key): the other providers' catalog comes from
 * catalog.openclaw.ai, so nothing else is listed. (Before the plugin's fix for #123 it was every 2026.11 Gateway: the
 * host dropped the plugin's provider for having no catalog hook.) On 2026.11+ (`runsOfflineCatalog()` false) the wait
 * ends after 5 s instead once the Gateway itself logs `remote model catalog refresh failed` (read from `logFile` or from a log the start keeps itself); 2026.10.x logs that line too, but lists the
 * plugin's rows about 12 s after the port opens. A caller's own `emptyMs` is used as given. On 2026.11 a cursor-cli row
 * can be one an earlier Gateway on the same state stored, so the wait can end before this Gateway's listing; a check of
 * the rows reads `refreshedCursorRows`. Then (and with `waitForCatalog: false` too) it
 * waits until the Gateway has started its sidecars (`waitStartupSidecars`), so the first turn is not refused as sent
 * during startup.
 *
 * Budget: one deadline, `timeoutMs` (default `GATEWAY_START_BUDGET_MS`, 180 s) after the call, for `startGateway`'s
 * checks before the spawn (stopping an earlier Gateway this process left on the port: up to 25 s; the busy-port probe:
 * 2 s), the health wait, the catalog wait and the startup wait together. A wait in progress at the deadline can overrun
 * it by one call (a health or `models.list` call: 15 s at most; a `/readyz` read: 5 s), and a failed start then stops
 * the Gateway (up to 25 s when the health wait failed: the plain stop's 15 s, then 10 s after a SIGKILL to its group;
 * 15 s after a later wait), so the start's own error comes within about 220 s: before the 300 s hook (`REGRESSION_TIMEOUT_MS`), with room for
 * what the hook does before and after it (config writes, `launchBrowser`: 30 s at most). `onStarted` gets the stop
 * function as soon as the Gateway answers, so a caller's `afterAll` can stop it even when a wait is cut short.
 * `waitForCatalog: false` skips the catalog wait (`catalog: "skipped"`), for a Gateway whose config does not make it
 * load the plugin at start.
 */
export async function startRegressionGateway(
  port: number,
  options: {
    timeoutMs?: number;
    emptyMs?: number;
    logFile?: string;
    waitForCatalog?: boolean;
    /**
     * The caller's checks need the catalog's cursor-cli rows (the caller decides, not what the start saw; the
     * `useRegressionGateway` files always, the gated files `runsOfflineCatalog()`): no empty list ends the wait, and a
     * start that never lists cursor-cli throws instead of ending `empty`.
     */
    requireCatalog?: boolean;
    onStarted?: (stop: () => Promise<void>) => void;
    /** Extra variables for the Gateway's own environment (such as its TMPDIR). */
    env?: Record<string, string>;
  } = {},
): Promise<RegressionGateway> {
  const { requireCatalog = false, logFile, timeoutMs = GATEWAY_START_BUDGET_MS } = options;
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(0, deadline - Date.now());
  // The catalog wait reads the Gateway's log: without a caller's log file, the start keeps one of its own.
  const ownLogDir = logFile === undefined ? mkdtempSync(join(tmpdir(), "oac-regression-gateway-log-")) : undefined;
  const logPath = logFile ?? join(ownLogDir!, "gateway.log");
  const dropOwnLog = () => {
    if (ownLogDir) rmSync(ownLogDir, { recursive: true, force: true });
  };
  let gateway: TestGateway;
  try {
    // No secret reaches the tier: the fake CLI needs no key, and a real one must not leak into a fresh state.
    gateway = await startGateway(port, {
      timeoutMs,
      omitEnv: ["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"],
      ...(options.env ? { env: options.env } : {}),
      logFile: logPath,
    });
  } catch (error) {
    dropOwnLog();
    throw error;
  }
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      try {
        // OpenClaw starts workers (and the plugin its CLIs) in process groups of their own: note the tree first.
        const before = gatewayProcesses(gateway.pid);
        await gateway.stop();
        const now = processTable();
        // Only a pid that still runs the same command line is ours; a recycled pid is left alone.
        for (const row of before) if (now.get(row.pid)?.args === row.args) killPid(row.pid);
      } finally {
        dropOwnLog();
      }
    })());
  options.onStarted?.(stop);
  const started = (catalog: RegressionGateway["catalog"]): RegressionGateway => ({ ...gateway, catalog, stop, ...(logFile === undefined ? {} : { log: logFile }) });
  if (options.waitForCatalog === false) {
    try {
      await waitStartupSidecars(port, left());
    } catch (error) {
      await stop();
      throw error;
    }
    return started("skipped");
  }
  try {
    const emptyMs = options.emptyMs ?? 30_000;
    const shortEmpty = options.emptyMs === undefined && !runsOfflineCatalog();
    // eslint-disable-next-line no-control-regex
    const fetchFailed = () => existsSync(logPath) && readFileSync(logPath, "utf8").replace(/\u001b\[[0-9;]*m/g, "").includes(CATALOG_FETCH_FAILED);
    const waitStarted = Date.now();
    let sawModels = false;
    let lastError: string | undefined;
    let catalog: RegressionGateway["catalog"] | undefined;
    while (catalog === undefined && left() > 0) {
      const rows = cursorCatalog(port);
      const quiet = Date.now() - waitStarted;
      if ("error" in rows) lastError = rows.error;
      else if (rows.cursor.length > 0) catalog = "cursor-cli";
      else if (rows.all > 0) sawModels = true;
      else if (!sawModels && !requireCatalog && (quiet >= emptyMs || (shortEmpty && quiet >= CATALOG_FAILED_EMPTY_MS && fetchFailed()))) catalog = "empty";
      if (catalog === undefined && left() > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(2_000, left())));
    }
    if (catalog === undefined) {
      if (requireCatalog && !sawModels && lastError === undefined) {
        throw new Error(`The catalog is required, but the Gateway on port ${port} (OpenClaw ${process.env.OPENCLAW_VERSION}) listed no cursor-cli model in ${timeoutMs} ms.`);
      }
      throw new Error(
        sawModels
          ? `The Gateway on port ${port} never listed a cursor-cli model: the plugin's catalog did not load.`
          : `The Gateway on port ${port} gave no usable models.list answer. Last failure: ${lastError ?? "none"}`,
      );
    }
    await waitStartupSidecars(port, left());
    if (catalog === "empty") console.warn(`The Gateway on port ${port} lists no model at all; the turns alone show whether the plugin works.`);
    return started(catalog);
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * Waits while the Gateway's `/readyz` names `startup-sidecars` as failing. Until then OpenClaw refuses `chat.send`,
 * `agent` and its other startup methods ("chat.send unavailable during gateway startup"); `health` and `models.list`
 * already answer. On OpenClaw 2026.11.11 that lasts about 5 s after `health` answers, about as long as the empty-catalog
 * wait, so a loaded machine could send the first turn inside it. An answer without that name (ready, another failing check,
 * no such route) ends the wait; still pending after `timeoutMs` throws.
 *
 * The request goes through `node:http` on a connection of its own (`agent: false`), never `fetch`: `fetch` and the global
 * `WebSocket` share undici's connection pool, and after a `fetch` here a later `authLogin` socket failed at once ("could
 * not reach the Gateway", every run of auth-setup on 2026.10.3).
 */
async function waitStartupSidecars(port: number, timeoutMs: number): Promise<void> {
  const readyz = () =>
    new Promise<string>((resolve, reject) => {
      const request = httpGet({ host: "127.0.0.1", port, path: "/readyz", agent: false, timeout: 5_000 }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => resolve(text));
        response.on("error", reject);
      });
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", reject);
    });
  const started = Date.now();
  let last = "";
  // At least one read, also with no time left.
  do {
    try {
      last = await readyz();
      const body: unknown = JSON.parse(last);
      const failing = (body as { failing?: unknown }).failing;
      if (!Array.isArray(failing) || !failing.includes("startup-sidecars")) return;
    } catch {
      // Not JSON (no such route) is no startup signal; a failed request is tried again.
      if (last !== "" && !last.trimStart().startsWith("{")) return;
    }
    if (Date.now() - started < timeoutMs) await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() - started < timeoutMs);
  throw new Error(`The Gateway on port ${port} was still starting its sidecars after ${timeoutMs} ms. Last /readyz: ${last.slice(0, 300)}`);
}

/** The Gateway's console log so far (see `startRegressionGateway`'s `logFile`), without color codes; empty when there is none. */
export function gatewayLog(gateway: RegressionGateway): string {
  if (gateway.log === undefined || !existsSync(gateway.log)) return "";
  // eslint-disable-next-line no-control-regex
  return readFileSync(gateway.log, "utf8").replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * One Gateway RPC with `openclaw gateway call <method> --json`: the parsed answer, or a thrown error that carries
 * the CLI's output. `timeoutMs` is the call's own limit (default 15 s; `models.probe` runs a CLI turn and needs more).
 */
export function gatewayCall(port: number, method: string, params: unknown = {}, timeoutMs = 15_000): any {
  const called = openclaw(["gateway", "call", method, "--params", JSON.stringify(params), "--port", String(port), "--json", "--timeout", String(timeoutMs)], {
    timeoutMs: timeoutMs + 15_000,
  });
  const output = `openclaw gateway call ${method} ${JSON.stringify(params)}: exit ${called.status}\n--- stdout\n${called.stdout}\n--- stderr\n${called.stderr}`;
  if (called.status !== 0) throw new Error(output.slice(0, 4_000));
  try {
    return JSON.parse(called.stdout);
  } catch {
    throw new Error(`not JSON: ${output.slice(0, 4_000)}`);
  }
}

/**
 * The tool IDs the Gateway's `tools.effective` gives a session (every group), or the failed call's error. The session
 * must exist (an unknown key is an error; `sessions.patch` creates one). It reads the Gateway's runtime config, so it
 * shows whether a `tools.deny` change written with `configure` is applied yet: on OpenClaw 2026.10.3 `config set` only
 * writes the file, and the Gateway applies it on its own after its watcher's debounce, about 0.3-0.4 s after
 * `config set` returned (issue #136). It does not show `tools.fs.workspaceOnly`, which narrows a CLI turn's tools only
 * when the turn starts: wait for that one with `waitConfigApplied`.
 */
export function effectiveToolIds(port: number, sessionKey: string): { ids: string[]; error: string | undefined } {
  try {
    const answer = gatewayCall(port, "tools.effective", { sessionKey }) as { groups?: Array<{ tools?: Array<{ id?: string }> }> };
    return { ids: (answer.groups ?? []).flatMap((group) => (group.tools ?? []).map((tool) => tool.id ?? "")).filter(Boolean), error: undefined };
  } catch (error) {
    return { ids: [], error: String(error).slice(0, 1_000) };
  }
}

/**
 * Polls `effectiveToolIds` until a successful answer satisfies `holds` or `timeoutMs` passes; returns the last answer
 * and whether it held. A scenario that changes `tools.deny` waits for it before a turn that depends on it. Each poll is
 * one `openclaw gateway call` (a CLI process, with `gatewayCall`'s own limits: 15 s for the call, 15 s more for the
 * process), and the deadline is checked between polls, 500 ms apart: a poll that hangs makes the wait longer than
 * `timeoutMs`, by up to one call's limits.
 */
export async function waitEffectiveTools(
  port: number,
  sessionKey: string,
  holds: (ids: string[]) => boolean,
  timeoutMs = 30_000,
): Promise<{ ids: string[]; error: string | undefined; held: boolean }> {
  let last = effectiveToolIds(port, sessionKey);
  const deadline = Date.now() + timeoutMs;
  while (!(last.error === undefined && holds(last.ids)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    last = effectiveToolIds(port, sessionKey);
  }
  return { ...last, held: last.error === undefined && holds(last.ids) };
}

/**
 * Waits until the Gateway's log, after offset `from` (a `gatewayLog(gateway).length` taken before the change), says it
 * applied a config change at `key` ("[reload] config hot reload applied (tools.fs.workspaceOnly)"; OpenClaw 2026.10.3
 * names the parent, "(tools.fs)", when the key is new). On 2026.10.3 `config set` only writes the file and the Gateway
 * applies it about 0.4 s later; on 2026.10.34 and 2026.11.13 `config set` goes through the Gateway, which has applied it
 * when the command returns (issue #136). Needs a Gateway started with `logFile`. Reads the log every 100 ms until
 * `timeoutMs`; returns whether the line came and the log's reload lines after `from`, for a failure message.
 */
export async function waitConfigApplied(
  gateway: RegressionGateway,
  from: number,
  key: string,
  timeoutMs = 30_000,
): Promise<{ held: boolean; lines: string }> {
  const applied = (text: string) =>
    [...text.matchAll(/config hot reload applied \(([^)]*)\)/g)].some((match) =>
      match[1]!.split(/,\s*/).some((path) => path === key || key.startsWith(`${path}.`) || path.startsWith(`${key}.`)),
    );
  const deadline = Date.now() + timeoutMs;
  let after = gatewayLog(gateway).slice(from);
  while (!applied(after) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    after = gatewayLog(gateway).slice(from);
  }
  const lines = after
    .split("\n")
    .filter((line) => /\[reload\]|config\.patch/.test(line))
    .join("\n");
  return { held: applied(after), lines: gateway.log === undefined ? "the Gateway has no log file (start it with logFile)" : lines.slice(-2_000) };
}

/**
 * The auth store's cursor-cli profiles, as Test connection (`models.probe`, which probes auth-store profiles only) lists
 * them, with the answer for evidence. Fails the test when the probe answers no results list.
 */
export function authStoreProfiles(port: number): { ids: Array<string | undefined>; text: string } {
  const probed = gatewayCall(port, "models.probe", { provider: "cursor-cli", timeoutMs: 60_000 }, 90_000);
  expect(Array.isArray(probed?.results), `models.probe answered no results list: ${JSON.stringify(probed).slice(0, 1_500)}`).toBe(true);
  return { ids: (probed.results as Array<{ profileId?: string }>).map((result) => result.profileId), text: JSON.stringify(probed).slice(0, 1_500) };
}

/**
 * The pids of the chat processes in these log lines: the processes that received a `session/prompt` (whose text
 * holds `marker`, when given), each once, in the order of their first prompt. A process that never got a prompt,
 * such as the catalog's model listing (it opens ACP sessions of its own, with `initialize` and `session/new`), is
 * not one.
 */
export function chatPids(lines: readonly FakeLogEntry[], marker?: string): number[] {
  const pids = lines
    .filter((line) => line.method === "session/prompt" && typeof line.pid === "number")
    .filter((line) => marker === undefined || promptText(line).includes(marker))
    .map((line) => line.pid as number);
  return [...new Set(pids)];
}

/** The log lines of one process (by the pid the fake logs on every line). */
export function linesOf(lines: readonly FakeLogEntry[], pid: number): FakeLogEntry[] {
  return lines.filter((line) => line.pid === pid);
}

/** Whether `pid` still runs fake-cursor-agent (a recycled pid that runs something else counts as gone). */
export function fakeAlive(pid: number): boolean {
  return processTable().get(pid)?.args.includes(FAKE_CURSOR_AGENT) === true;
}

/**
 * One turn through the Gateway with `openclaw agent` (the CLI reaches it through `OPENCLAW_GATEWAY_PORT`; up to 180 s),
 * for the agent `options.agent` when given (`--agent`), else the one the host routes to.
 */
export function gatewayAgentTurn(port: number, sessionId: string, message: string, options: { agent?: string } = {}): Promise<OpenClawResult> {
  const { agent } = options;
  return openclawAsync(["agent", ...(agent === undefined ? [] : ["--agent", agent]), "--session-id", sessionId, "--message", message], {
    timeoutMs: 180_000,
    env: { OPENCLAW_GATEWAY_PORT: String(port) },
  });
}

/** One frame from the Gateway's WebSocket. */
type GatewayFrame = { type: string; event?: string; id?: string; ok?: boolean; payload?: any; error?: unknown };

/**
 * One operator WebSocket session on the Gateway on `port`, the way the Control UI connects: it answers the Gateway's
 * `connect.challenge` with a `connect` as an operator client (scopes read, write, admin; protocol 4), then calls
 * `connected` with the socket and `finish`, and hands every later frame to `frame`. Resolves when `finish()` is called,
 * rejects on `finish(error)`, when the socket fails, or when the Gateway refuses the client (`who` names the client in
 * those errors). After `timeoutMs`, `timedOut` says how it ends: an error rejects, undefined resolves. The socket is
 * closed either way. Needs a Gateway started with `--auth none`.
 */
async function operatorSession(
  port: number,
  who: string,
  timeoutMs: number,
  timedOut: () => Error | undefined,
  handlers: { connected(ws: WebSocket, finish: (error?: Error) => void): void; frame(frame: GatewayFrame, finish: (error?: Error) => void): void },
): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = timedOut();
        if (error) reject(error);
        else resolve();
      }, timeoutMs);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      ws.onerror = () => finish(new Error(`The ${who} client could not reach the Gateway.`));
      ws.onmessage = (event) => {
        const frame = JSON.parse(String(event.data)) as GatewayFrame;
        if (frame.type === "event" && frame.event === "connect.challenge") {
          ws.send(
            JSON.stringify({
              type: "req",
              id: "connect",
              method: "connect",
              params: {
                minProtocol: 4,
                maxProtocol: 4,
                client: { id: "gateway-client", version: "0", platform: "linux", mode: "backend" },
                role: "operator",
                scopes: ["operator.read", "operator.write", "operator.admin"],
                caps: [],
                auth: {},
              },
            }),
          );
        } else if (frame.type === "res" && frame.id === "connect") {
          if (!frame.ok) return finish(new Error(`The Gateway refused the ${who} client: ${JSON.stringify(frame.error)}`));
          handlers.connected(ws, finish);
        } else {
          handlers.frame(frame, finish);
        }
      };
    });
  } finally {
    ws.close();
  }
}

/** One `event` frame from the Gateway. */
export type ChatFrame = { event: string; payload: any };

export type ChatSendResult = {
  /** The `chat.send` response payload (it carries the run's `runId`). */
  response: any;
  runId: string | undefined;
  /** Every `chat` frame of this run, in receive order. */
  frames: ChatFrame[];
  /** Every event frame the client saw while the run went on, for failure messages. */
  seen: ChatFrame[];
};

/**
 * Sends one message the way the Control UI does: an operator ws client (`operatorSession`) calls `chat.send`
 * `{sessionKey, message, idempotencyKey}` and collects the run's `chat` frames until one with `state` `final`, `error`, or
 * `aborted` (plus 2 s, to catch a second final), or until 180 s pass (then it resolves with what it saw).
 */
export async function chatSend(port: number, sessionKey: string, message: string): Promise<ChatSendResult> {
  const seen: ChatFrame[] = [];
  const result: ChatSendResult = { response: undefined, runId: undefined, frames: [], seen };
  const sendId = "chat-send";
  const ofRun = (frame: ChatFrame) =>
    frame.event === "chat" &&
    (result.runId === undefined ? frame.payload?.sessionKey === sessionKey : frame.payload?.runId === result.runId);
  const ended = (frames: ChatFrame[]) => frames.some((frame) => ["final", "error", "aborted"].includes(frame.payload?.state));
  let settle: ReturnType<typeof setTimeout> | undefined;
  try {
    await operatorSession(port, "chat", 180_000, () => undefined, {
      connected: (ws) =>
        ws.send(
          JSON.stringify({
            type: "req",
            id: sendId,
            method: "chat.send",
            params: { sessionKey, message, idempotencyKey: `regression-${Date.now()}-${Math.random().toString(36).slice(2)}` },
          }),
        ),
      frame: (frame, finish) => {
        const endSoon = () => {
          settle ??= setTimeout(() => finish(), 2_000);
        };
        if (frame.type === "res" && frame.id === sendId) {
          if (!frame.ok) return finish(new Error(`chat.send failed: ${JSON.stringify(frame.error)}`));
          result.response = frame.payload;
          if (typeof frame.payload?.runId === "string") {
            result.runId = frame.payload.runId;
            // Frames that came before the response belong to the run only when they carry its id.
            result.frames = result.frames.filter((item) => item.payload?.runId === result.runId);
          }
          if (ended(result.frames)) endSoon();
        } else if (frame.type === "event" && frame.event !== undefined) {
          const item = { event: frame.event, payload: frame.payload };
          seen.push(item);
          if (ofRun(item)) result.frames.push(item);
          if (result.response !== undefined && ended(result.frames)) endSoon();
        }
      },
    });
  } finally {
    clearTimeout(settle);
  }
  return result;
}

/** One step a setup wizard showed, as `wizard.next` returned it. */
export type WizardStep = { id?: string; type?: string; message?: string; title?: string; sensitive?: boolean; [key: string]: unknown };

export type AuthLoginResult = {
  /** The `models.authLogin` response (`ok`, `payload` or `error`). */
  start: any;
  /** Every step the wizard showed, in order. */
  steps: WizardStep[];
  /** The last `wizard.next` payload (`done`, `status`, `error` when the method failed). */
  final: any;
};

/**
 * Runs a provider login the way the Control UI's Connect provider dialog does: an operator ws client (`operatorSession`)
 * calls `models.authLogin` `{sessionId, authChoice}`, then `wizard.next` until the wizard is done (up to 120 s, else it
 * throws). A text step gets `text` (the key: give a dummy, never a real one), a confirm step "no", any other step is
 * acknowledged.
 */
export async function authLogin(port: number, authChoice: string, text: string): Promise<AuthLoginResult> {
  const timeoutMs = 120_000;
  const pending = new Map<string, (frame: any) => void>();
  let seq = 0;
  const result: AuthLoginResult = { start: undefined, steps: [], final: undefined };
  await operatorSession(port, "login", timeoutMs, () => new Error(`The login did not finish within ${timeoutMs} ms: ${JSON.stringify(result).slice(0, 2_000)}`), {
    connected: (ws, finish) => {
      const call = (method: string, params: unknown) =>
        new Promise<any>((resolve) => {
          const id = `auth-${++seq}`;
          pending.set(id, resolve);
          ws.send(JSON.stringify({ type: "req", id, method, params }));
        });
      void (async () => {
        const sessionId = `regression-login-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        result.start = await call("models.authLogin", { sessionId, authChoice });
        if (!result.start?.ok) return finish();
        let answer: { stepId: string; value: unknown } | undefined;
        for (let round = 0; round < 20; round += 1) {
          const next = await call("wizard.next", { sessionId, ...(answer ? { answer } : {}) });
          result.final = next?.ok ? next.payload : next;
          const step = next?.payload?.step as WizardStep | undefined;
          if (!next?.ok || next.payload?.done || !step?.id) return finish();
          result.steps.push(step);
          answer = { stepId: step.id, value: step.type === "text" ? text : step.type === "confirm" ? false : true };
        }
        finish(new Error(`The login wizard did not end after 20 steps: ${JSON.stringify(result.steps).slice(0, 2_000)}`));
      })().catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
    },
    frame: (frame) => {
      if (frame.type === "res" && frame.id !== undefined) {
        pending.get(frame.id)?.(frame);
        pending.delete(frame.id);
      }
    },
  });
  return result;
}

/** What `useRegressionGateway` gives a scenario file once its `beforeAll` ran. */
export type RegressionFile = {
  /** The file's temp dir (the fake's shim, log, chat store, and the Gateway's console log). */
  readonly root: string;
  /** The fake CLI `cursor-cli.command` points at. */
  readonly fake: FakeCommand;
  readonly gateway: RegressionGateway;
  /** The fake's log lines from line `from` on. */
  fakeLines(from?: number): FakeLogEntry[];
};

/**
 * The common setup of a scenario file with one Gateway, registered as the describe block's `beforeAll` and `afterAll`:
 * a temp dir `oac-regression-<name>-*`, a chat store in it (`store: false` leaves it out), a fake CLI there with the
 * store and `fakeEnv`, the config `cursor-cli.command` = that fake, `agents.defaults.model.primary` = `cursor-cli/<model>`
 * (default `auto`), and a Gateway (its console log in `<root>/gateway.log` with `logFile: true`; `gatewayEnv(root)` for
 * its environment). `prepare` runs after the config and before the Gateway starts. `afterAll` stops the Gateway, ends
 * the fake's processes, and removes the temp dir (`finishRegression`). Call it in the describe body; its getters throw
 * before the `beforeAll` ran.
 */
export function useRegressionGateway(
  name: string,
  options: {
    store?: boolean;
    fakeEnv?: Record<string, string>;
    model?: string;
    logFile?: boolean;
    gatewayEnv?: (root: string) => Record<string, string>;
    prepare?: (root: string) => void | Promise<void>;
  } = {},
): RegressionFile {
  let root: string | undefined;
  let fake: FakeCommand | undefined;
  let gateway: RegressionGateway | undefined;
  let stop: (() => Promise<void>) | undefined;
  const ready = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`useRegressionGateway(${name}): no ${what} before beforeAll ran`);
    return value;
  };

  beforeAll(async () => {
    // Made here, not in the describe body: vitest runs that body even when the tier is skipped.
    root = mkdtempSync(join(tmpdir(), `oac-regression-${name}-`));
    const store: Record<string, string> = options.store === false ? {} : { FAKE_CURSOR_STORE: join(root, "store") };
    if (options.store !== false) mkdirSync(join(root, "store"));
    fake = fakeCommand(root, "cursor-agent", { ...store, ...options.fakeEnv });
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": `cursor-cli/${options.model ?? "auto"}` });
    await options.prepare?.(root);
    // The file's fake has a working login, so its listing must reach the catalog on every version (#123).
    gateway = await startRegressionGateway(await freePort(), {
      ...(options.logFile ? { logFile: join(root, "gateway.log") } : {}),
      ...(options.gatewayEnv ? { env: options.gatewayEnv(root) } : {}),
      requireCatalog: true,
      onStarted: (started) => (stop = started),
    });
  }, REGRESSION_TIMEOUT_MS);

  afterAll(() => finishRegression({ stop, fakes: [fake], root }), 120_000);

  return {
    get root() {
      return ready(root, "temp dir");
    },
    get fake() {
      return ready(fake, "fake");
    },
    get gateway() {
      return ready(gateway, "Gateway");
    },
    fakeLines: (from = 0) => readFakeLog(ready(fake, "fake").log).slice(from),
  };
}
