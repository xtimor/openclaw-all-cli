import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { afterAll, describe } from "vitest";
import type { LiveSessionCapability, LiveSessionHandle } from "../../src/core/sdk-types.ts";
import { MOCK_API_SCRIPT } from "../fixtures/paths.ts";

/**
 * Live tests drive the real `cursor-agent` through the isolated OpenClaw. They run only with
 * `OPENCLAW_ALL_CLI_LIVE=1`, on a host with a Cursor login, outside any sandbox that hides it.
 * One live test per parity row (AD, conventions): name the row in the `describeLive` title.
 */
/** Per-test timeout for live tests: a cold OpenClaw start plus a real model turn. */
export const LIVE_TIMEOUT_MS = 300_000;

export const LIVE = process.env.OPENCLAW_ALL_CLI_LIVE === "1";

/** One process a live test started: a Gateway (`startGateway`) or a mock API server (`startMockApi`). */
type Running = { what: string; stop(): Promise<void>; killNow(): void };

/** What this test process started and has not seen exit (backlog 47). */
const running = new Set<Running>();

/**
 * Stops every Gateway and mock API server this test process started and has not stopped, and returns what it stopped.
 * A test stops its own; this catches what a failed try or test left behind. On OpenClaw 2026.11 a Gateway left
 * running owns the state root, so every later `agent --local` is refused ("requires exclusive offline state
 * ownership") and no other Gateway starts on it; a child that holds the test worker's stderr keeps Vitest from
 * ever closing that worker, so the run never exits (backlog 47).
 */
export async function stopLeftovers(): Promise<string[]> {
  const left = [...running];
  for (const item of left) await item.stop();
  return left.map((item) => item.what);
}

/** SIGKILL to everything in `running`, synchronously. */
const killAllNow = () => {
  for (const item of running) item.killNow();
};

/**
 * On SIGTERM (how Vitest's pool ends a worker it gives up on): kill what runs, then let the signal do what it would
 * have done without this handler; another SIGTERM listener, if one exists, decides instead.
 */
const onSigterm = () => {
  killAllNow();
  process.off("SIGTERM", onSigterm);
  if (process.listenerCount("SIGTERM") === 0) process.kill(process.pid, "SIGTERM");
};

let exitHooks = false;

/**
 * Adds `item` to `running`, and on the first call hooks the worker's end: a worker that exits normally or on an
 * uncaught error (`exit`) or is sent SIGTERM kills what is left, synchronously. Node runs no handler on SIGKILL: a
 * worker killed that way leaves its children to `scripts/run-bounded.sh`, which stops every process of the live run
 * (backlog 48).
 */
function track(item: Running): void {
  running.add(item);
  if (exitHooks) return;
  exitHooks = true;
  process.once("exit", killAllNow);
  process.on("SIGTERM", onSigterm);
}

/**
 * `describe` for a live group, skipped without `OPENCLAW_ALL_CLI_LIVE=1`. It registers one `afterAll` before the
 * group's own hooks, so it runs after them (Vitest runs `afterAll` hooks in reverse order): it stops whatever the group
 * left running (`stopLeftovers`) and names it on stderr. Only the plain form `describeLive(name, () => { ... })`: no
 * `.skip`, `.only`, `.each`, options or async factory.
 */
export const describeLive: (name: string, factory: () => void) => void = LIVE
  ? (name, factory) =>
      describe(name, () => {
        afterAll(async () => {
          const left = await stopLeftovers();
          if (left.length > 0) console.warn(`live harness: stopped what "${name}" left running: ${left.join(", ")}`);
        }, 120_000);
        factory();
      })
  : (name, factory) => describe.skip(name, factory);

const DEV_SCRIPT = fileURLToPath(new URL("../../scripts/dev-openclaw.sh", import.meta.url));

export type OpenClawResult = { status: number | null; stdout: string; stderr: string };

/** Runs `openclaw <args>` in the isolated setup from `scripts/dev-openclaw.sh`. */
export function openclaw(
  args: string[],
  options: { timeoutMs?: number; env?: Record<string, string>; input?: string } = {},
): OpenClawResult {
  // OpenClaw mutes its output when it sees a test runner's variables.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST") && key !== "NODE_ENV")),
    ...options.env,
  };
  const result = spawnSync(DEV_SCRIPT, ["run", ...args], {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 180_000,
    env,
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * The `agents` object as the isolated config file itself holds it. `config get agents.entries` is no help here: it
 * reports the runtime default (`{"main": {}}`) when nothing is written. A missing file holds no agents; a file that
 * cannot be read or parsed throws with its path, so a check never mistakes it for one without entries.
 */
export function authoredAgents(): { entries?: Record<string, unknown>; ownership?: unknown } {
  let text: string;
  try {
    text = readFileSync(ISOLATED_CONFIG_PATH, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read the isolated OpenClaw config ${ISOLATED_CONFIG_PATH}: ${(error as Error).message}`);
  }
  try {
    return (JSON.parse(text) as { agents?: { entries?: Record<string, unknown>; ownership?: unknown } }).agents ?? {};
  } catch (error) {
    throw new Error(`Cannot parse the isolated OpenClaw config ${ISOLATED_CONFIG_PATH}: ${(error as Error).message}`);
  }
}

/**
 * Takes the config's `agents.entries` and `agents.ownership` as the file holds them and returns a function that puts
 * them back. Call it before `openclaw agents add` and the returned function after `agents delete`. OpenClaw 2026.12.1's
 * `agents add` also writes the main agent's entry, with the default workspace of that moment (and `agents.ownership:
 * "explicit"`), and `agents delete` keeps the entry. That entry overrides `agents.defaults.workspace`, so a later file
 * that sets its own workspace would run in the shared one (backlog 70).
 *
 * The restore throws when a `config set` or `unset` fails, or when the file does not hold the snapshot afterwards. Its
 * order is the one OpenClaw 2026.12.1 accepts: it declines removing `agents.entries` while `agents.ownership` is set
 * ("must contain at least one configured agent"), and `unset` of a key the file does not hold exits 1, so ownership
 * is removed first, entries next, and ownership set last; a key already absent is not unset.
 */
export function keepAgentEntries(): () => void {
  const snapshot = authoredAgents();
  const before = { entries: snapshot.entries, ownership: snapshot.ownership };
  const run = (args: string[]) => {
    const result = openclaw(args);
    if (result.status !== 0) {
      throw new Error(`openclaw ${args.slice(0, 3).join(" ")} exited ${result.status} while restoring the agent entries: ${(result.stderr || result.stdout).slice(-400)}`);
    }
  };
  const set = (key: string, value: unknown) => run(["config", "set", key, JSON.stringify(value), "--strict-json"]);
  return () => {
    if (before.ownership === undefined && authoredAgents().ownership !== undefined) run(["config", "unset", "agents.ownership"]);
    if (before.entries !== undefined) set("agents.entries", before.entries);
    else if (authoredAgents().entries !== undefined) run(["config", "unset", "agents.entries"]);
    if (before.ownership !== undefined) set("agents.ownership", before.ownership);
    const after = authoredAgents();
    if (!isDeepStrictEqual({ entries: after.entries, ownership: after.ownership }, before)) {
      throw new Error(`The agent entries were not restored: ${JSON.stringify({ entries: after.entries, ownership: after.ownership })}, expected ${JSON.stringify(before)}`);
    }
  };
}

/** Like `openclaw`, for calls that run at the same time as others or as the test. */
export function openclawAsync(
  args: string[],
  options: { timeoutMs?: number; env?: Record<string, string>; input?: string } = {},
): Promise<OpenClawResult> {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST") && key !== "NODE_ENV")),
    ...options.env,
  };
  return new Promise((resolve) => {
    const child = spawn(DEV_SCRIPT, ["run", ...args], { env });
    let stdout = "";
    let stderr = "";
    if (options.input !== undefined) child.stdin.end(options.input);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 180_000);
    child.once("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

/** Polls until `condition` holds or `timeoutMs` passes. Returns whether it held. */
export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs: number, stepMs = 200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

/** The reply lines of `openclaw agent` output: everything that is not a log line. */
export function replyLines(output: string): string[] {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  return plain
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("["));
}

/** The test process's env without the test runner's variables, for a spawned CLI. */
export function liveHostEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("VITEST")) env[key] = value;
  }
  return env;
}

/** The host's live-session capability, reduced to what `createExecute` uses. */
export function makeLiveSession(): LiveSessionCapability {
  let current: LiveSessionHandle | undefined;
  return {
    fingerprint: "live-fp",
    current: () => current,
    restart: async () => {
      current?.close("restart");
      current = undefined;
    },
    register: (handle) => {
      current = handle;
    },
    activate: () => {},
    remove: (handle) => {
      if (current === handle) current = undefined;
    },
  };
}

/** The launch flags OpenClaw adds for a run's MCP config file (`bundleMcpMode: "claude-config-file"`). */
export function hostMcpArgs(file: string): string[] {
  return ["--strict-mcp-config", "--mcp-config", file];
}

/** Writes the config file OpenClaw would write for a run: its loopback URL, token, and capture key. */
export function writeSettingsFile(dir: string, name: string, url: string, token: string, capture: string): string {
  const file = join(dir, `${name}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      mcp: { allowed: ["openclaw"] },
      mcpServers: {
        openclaw: { type: "http", url, headers: { Authorization: `Bearer ${token}`, "x-openclaw-cli-capture-key": capture } },
      },
    }),
  );
  return file;
}

/**
 * The isolated OpenClaw's folder: `SPIKE_DIR` when set (the live regression tier sets `.regression/openclaw-<version>`),
 * else `.spike/`, the same rule as `scripts/dev-openclaw.sh`.
 */
export const ISOLATED_DIR = process.env.SPIKE_DIR || fileURLToPath(new URL("../../.spike", import.meta.url));

/** The isolated OpenClaw's state directory (`<isolated>/state`), where agent homes live. */
export const ISOLATED_STATE_DIR = join(ISOLATED_DIR, "state");

/** The isolated OpenClaw's config file (`<isolated>/openclaw.json`). */
export const ISOLATED_CONFIG_PATH = join(ISOLATED_DIR, "openclaw.json");

/**
 * Records a number a live test measured (a latency) as one JSON line in `OAC_LIVE_MEASURE_FILE`, which
 * `scripts/regression.sh live` sets and copies into the tier's result as `measurements`. A no-op without it.
 */
export function recordMeasurement(name: string, value: number): void {
  const file = process.env.OAC_LIVE_MEASURE_FILE;
  if (!file) return;
  try {
    appendFileSync(file, `${JSON.stringify({ name, value, at: Date.now() })}\n`);
  } catch {
    // A measurement that cannot be written must not fail the test.
  }
}

let isolatedVersion: [number, number, number] | undefined;
let isolatedVersionText: string | undefined;
/** The isolated OpenClaw's version as `[year, month, patch]`: `OPENCLAW_VERSION` (the regression tiers export it), else `openclaw --version`. */
export function openclawVersion(): [number, number, number] {
  if (!isolatedVersion) {
    const text = process.env.OPENCLAW_VERSION || openclaw(["--version"], { timeoutMs: 60_000 }).stdout;
    const match = /(\d{4})\.(\d+)\.(\d+)(-[0-9A-Za-z.]+)?/.exec(text);
    isolatedVersion = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
    isolatedVersionText = match?.[0];
  }
  return isolatedVersion;
}

/**
 * The isolated OpenClaw's version as the plugin reads it from the host (`2026.12.1`, `2026.12.1-beta.2`), prerelease
 * tag included; undefined when it cannot be told. For checks that follow the plugin's own version rules.
 */
export function openclawVersionText(): string | undefined {
  openclawVersion();
  return isolatedVersionText;
}

/** Whether the isolated OpenClaw is 2026.11 or later. */
export function openclawAtLeast2026_11(): boolean {
  const [year, month] = openclawVersion();
  return year > 2026 || (year === 2026 && month >= 11);
}

/** Whether `version` (`[year, month, patch]`) is `from` (`"2026.12.1"`) or later. */
export function versionAtLeast(version: readonly [number, number, number], from: string): boolean {
  const floor = from.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const have = version[index]!;
    const need = floor[index] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

/**
 * The first OpenClaw that replays a session's transcript into a fresh CLI chat after a switch from an API model, with or
 * without a CLI auth profile (issues #144-#148). Its `admitCliHistoryAccount` refuses the history only when the session's
 * history boundary is `mixed` (two accounts wrote it); 2026.10 and 2026.11 (`prepareCliHistoryBoundary`) also refused a
 * session with no known account (`cli session history refused across auth boundary: reason=auth-unknown`). So from this
 * version on the host's history prompt carries the earlier turns, and a lost chat with no profile gets OpenClaw's fresh
 * retry with that prompt.
 */
export const REPLAYS_SWITCH_HISTORY_FROM = "2026.12.1";

/** Whether the isolated OpenClaw replays the history across a model switch (`REPLAYS_SWITCH_HISTORY_FROM`). */
export function openclawReplaysSwitchHistory(): boolean {
  return versionAtLeast(openclawVersion(), REPLAYS_SWITCH_HISTORY_FROM);
}

/** The first line of the host's history prompt (`buildCliSessionHistoryPrompt`). */
export const HOST_HISTORY_OPENER = "Continue this conversation using the OpenClaw transcript below as prior session history.";

/**
 * The host's replayed histories in one Cursor chat (`<home>/acp-sessions/<id>`): each text from HOST_HISTORY_OPENER to
 * the `</conversation_history>` after it, inside one record of the chat's store (`store.db`, a SQLite file whose
 * `blobs` rows hold the chat's messages whole; it is read from a copy, never in place). A fact found here came in the
 * prompt the host sent, not in the model's reply, which the same store also keeps.
 */
export function replayedHistories(chatDir: string): string[] {
  if (!existsSync(join(chatDir, "store.db"))) return [];
  const copy = mkdtempSync(join(tmpdir(), "oac-chat-store-"));
  try {
    for (const name of ["store.db", "store.db-wal"]) if (existsSync(join(chatDir, name))) copyFileSync(join(chatDir, name), join(copy, name));
    const db = new DatabaseSync(join(copy, "store.db"));
    try {
      const found: string[] = [];
      for (const row of db.prepare("SELECT data FROM blobs").all() as Array<{ data: Uint8Array | null }>) {
        if (!row.data) continue;
        const text = Buffer.from(row.data).toString("utf8");
        for (let start = text.indexOf(HOST_HISTORY_OPENER); start >= 0; start = text.indexOf(HOST_HISTORY_OPENER, start + 1)) {
          const end = text.indexOf("</conversation_history>", start);
          if (end >= 0) found.push(text.slice(start, end));
        }
      }
      return found;
    } finally {
      db.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * The entries OpenClaw itself may add to an agent's workspace, relative to it: on 2026.11 and later every CLI run (and
 * every `exec`) makes the run scratch `<workspace>/.openclaw/tmp` (`prepareAgentExecScratch`) and points the run's
 * TMPDIR there. That folder is the host's, not the plugin's (AD-7); the plugin keeps every CLI file out of it (backlog
 * bug 34). Only an exact, empty scratch counts: `.openclaw` holding nothing but an empty `tmp` folder. Anything else
 * (an older OpenClaw, a file in the scratch) gives none, so a workspace check still sees it.
 */
export function hostRunScratch(workspace: string): string[] {
  if (!openclawAtLeast2026_11()) return [];
  const dir = join(workspace, ".openclaw");
  try {
    if (!lstatSync(dir).isDirectory() || readdirSync(dir).join("/") !== "tmp") return [];
    const scratch = join(dir, "tmp");
    if (!lstatSync(scratch).isDirectory() || readdirSync(scratch).length > 0) return [];
    return [".openclaw", join(".openclaw", "tmp")];
  } catch {
    return [];
  }
}

/**
 * Tells the live tier's token reader (scripts/live-tokens.mjs) that the turns which ended between `from` and `to`
 * (epoch ms) failed on purpose before reaching a model, so Cursor's usage ledger has no event for them. Written to the
 * turn meter's log (`OAC_LIVE_TURN_LOG`); nothing outside the tier.
 */
export function markUnbilled(from: number, to: number): void {
  const log = process.env.OAC_LIVE_TURN_LOG;
  if (log) appendFileSync(log, `${JSON.stringify({ at: Date.now(), kind: "unbilled", from, to })}\n`);
}

/**
 * An empty folder at `path`, made fresh: what an earlier try of the test left there is removed first. The live tier
 * gives each test up to 3 tries in the same file state (Vitest `retry`), so a test that makes a fixed folder makes it
 * with this.
 */
export function freshDir(path: string): string {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  return path;
}

/** The folder the isolated Gateway writes its log files to: `$TMPDIR/openclaw` on OpenClaw 2026.10, `<state>/logs` from 2026.11. */
export function gatewayLogDir(): string {
  const [year, month] = openclawVersion();
  return year > 2026 || (year === 2026 && month >= 11) ? join(ISOLATED_STATE_DIR, "logs") : join(process.env.TMPDIR || "/tmp", "openclaw");
}

/** The Gateway's newest log file (`openclaw-<date>.log`, JSON lines, in `gatewayLogDir()`) and its size now. */
export function gatewayLogFile(): { file: string | undefined; offset: number } {
  const dir = gatewayLogDir();
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => /^openclaw-.*\.log$/.test(name)).sort() : [];
  const file = files.length > 0 ? join(dir, files.at(-1)!) : undefined;
  return { file, offset: file ? statSync(file).size : 0 };
}

export type TestGateway = {
  port: number;
  env: Record<string, string>;
  /** The Gateway process ID (the dev script execs into OpenClaw, so it is the same process). */
  pid: number;
  /** SIGTERM to the whole process group, then wait for the exit (15 s at most). */
  stop(): Promise<void>;
  /** SIGTERM to the Gateway process alone, not its group (a plain `kill <pid>`), then wait for the exit. */
  terminate(): Promise<void>;
  /** SIGINT to the Gateway process alone, not its group (Ctrl-C on the Gateway), then wait for the exit. */
  interrupt(): Promise<void>;
  /** SIGKILL to the Gateway process alone, not its group, then wait for the exit. */
  kill(): Promise<void>;
};

/**
 * Runs an isolated Gateway and waits until it answers. Chat commands reach it through
 * `OPENCLAW_GATEWAY_PORT`; `models list` and `/model` read the catalog it prepares. The plugin
 * loads at startup only when the config names it, for example as the default model
 * (OpenClaw #148584), so set `agents.defaults.model.primary` first. With `logFile`, the Gateway's
 * stdout and stderr (its console log) are appended to that file; otherwise they are dropped.
 *
 * Before it starts one, it stops a Gateway this test process started earlier on the same port and has not stopped (an
 * earlier try of the same test: up to 25 s, the plain stop's 15 s and 10 s after a SIGKILL to its group), then refuses
 * a port that still accepts connections (2 s probe). It throws when its Gateway exits, or fails to spawn, before it
 * answers, and stops it (up to 25 s) when it does not answer by `timeoutMs` (default 120 s, counted from the call,
 * those checks included; a health call in progress can overrun it by 15 s). Every Gateway it starts is kept for `stopLeftovers` (backlog 47).
 */
export async function startGateway(
  port: number,
  options: { timeoutMs?: number; env?: Record<string, string>; omitEnv?: string[]; logFile?: string } = {},
): Promise<TestGateway> {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && !entry[0].startsWith("VITEST") && entry[0] !== "NODE_ENV" && !(options.omitEnv ?? []).includes(entry[0]),
      ),
    ),
    ...options.env,
  };
  // An earlier try of the same test may still hold the port: stop it (backlog 47). Anything else there is not ours,
  // and its health answer would pass for this Gateway's: refuse.
  for (const item of running) if (item.what === gatewayName(port)) await item.stop();
  if (await portAnswers(port)) throw new Error(`Port ${port} is already in use (an isolated Gateway this test process did not start?): not starting a Gateway there.`);
  const log = options.logFile === undefined ? undefined : openSync(options.logFile, "a");
  const child = spawn(DEV_SCRIPT, ["run", "gateway", "run", "--allow-unconfigured", "--auth", "none", "--port", String(port)], {
    env,
    stdio: log === undefined ? "ignore" : ["ignore", log, log],
    // Its own process group, so one signal reaches every process the Gateway started.
    detached: true,
  });
  // The child holds its own copy of the descriptor.
  if (log !== undefined) closeSync(log);
  // A spawn that fails (EAGAIN, ENOENT, ...) emits `error` and never `exit`: it counts as exited.
  let spawnError: Error | undefined;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", (error) => {
      spawnError = error;
      resolve();
    });
  });
  const stop = async () => {
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))]);
  };
  const signalPid = (signal: NodeJS.Signals) => async () => {
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(child.pid, signal);
      } catch {
        // Already gone.
      }
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 30_000))]);
  };
  const kill = signalPid("SIGKILL");
  const terminate = signalPid("SIGTERM");
  const interrupt = signalPid("SIGINT");
  const killGroupNow = () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  // For `stopLeftovers`: the plain stop, then SIGKILL to the group when the Gateway outlived it.
  const entry: Running = {
    what: gatewayName(port),
    stop: async () => {
      await stop();
      killGroupNow();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
      running.delete(entry);
    },
    killNow: killGroupNow,
  };
  track(entry);
  void exited.then(() => running.delete(entry));
  const gone = () => spawnError !== undefined || child.exitCode !== null || child.signalCode !== null;
  while (Date.now() < deadline && !gone()) {
    const probe = openclaw(["gateway", "call", "health", "--port", String(port), "--json", "--timeout", "5000"], { timeoutMs: 15_000 });
    // The probe ran synchronously (spawnSync), so an exit during it is not seen yet: let the event loop deliver it.
    await new Promise((resolve) => setImmediate(resolve));
    // The answer counts only while this Gateway runs: anything else on the port is not it.
    if (probe.status === 0 && !gone()) return { port, env: { OPENCLAW_GATEWAY_PORT: String(port) }, pid: child.pid!, stop, terminate, interrupt, kill };
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  if (gone()) {
    running.delete(entry);
    throw new Error(`The isolated Gateway on port ${port} exited (${spawnError?.message ?? child.exitCode ?? child.signalCode}) before it answered.`);
  }
  await entry.stop();
  throw new Error(`The isolated Gateway did not answer on port ${port}.`);
}

/** The name `startGateway` keeps a Gateway under in the list of what runs. */
const gatewayName = (port: number) => `Gateway on port ${port}`;

/** Whether something accepts TCP connections on 127.0.0.1:`port` (within 2 s). */
function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(2_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export type MockApi = {
  /** The port the mock listens on (127.0.0.1). */
  port: number;
  /** SIGTERM, then wait for the exit (5 s at most, then SIGKILL and 5 s more). */
  stop(): Promise<void>;
};

/**
 * Starts the mock API model (`MOCK_API_SCRIPT`: an OpenAI-compatible API that answers every request with
 * `MOCK_API_REPLY`, or its default) logging requests to `requestLog`, and waits until it listens. Its stderr is piped
 * and copied, never inherited: a mock left running must not hold the test worker's stderr, or Vitest never closes the
 * worker (backlog 47). `stopLeftovers` stops one a test did not.
 */
export async function startMockApi(requestLog: string, env: Record<string, string> = {}): Promise<MockApi> {
  const child = spawn(process.execPath, [MOCK_API_SCRIPT, requestLog], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  child.stderr.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  // A spawn that fails (EAGAIN, EMFILE, ENOENT) emits `error` and never `exit`: it counts as exited.
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  const killNow = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const entry: Running = {
    what: "mock API server",
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      killNow();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      running.delete(entry);
    },
    killNow,
  };
  track(entry);
  void exited.then(() => running.delete(entry));
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => reject(new Error(`The mock API exited (${code ?? signal}) before it listened.`)));
      child.stdout.on("data", (chunk: Buffer) => {
        const match = /listening (\d+)/.exec(chunk.toString("utf8"));
        if (match) resolve(Number(match[1]));
      });
    });
    return { port, stop: entry.stop };
  } catch (error) {
    await entry.stop();
    throw error;
  }
}

export type ApprovalClient = {
  /** The pending exec approvals the Gateway holds. */
  list(): Promise<Array<{ id: string; request: { command?: string; [key: string]: unknown } }>>;
  resolve(id: string, decision: "allow-once" | "allow-always" | "deny"): Promise<void>;
  close(): void;
};

/**
 * An operator client that counts as an exec approval surface (`approvals` capability, admin scope).
 * With one connected, OpenClaw holds a command that needs approval as pending instead of denying it
 * as a headless run. Needs a Gateway started with `--auth none`, as `startGateway` does.
 */
export async function connectApprovalClient(port: number, timeoutMs = 15_000): Promise<ApprovalClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  let seq = 0;
  const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const send = (method: string, params: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = String(++seq);
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ type: "req", id, method, params }));
    });
  const connected = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The Gateway did not accept the approval client.")), timeoutMs);
    ws.onerror = () => reject(new Error("The approval client could not reach the Gateway."));
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { type: string; event?: string; id?: string; ok?: boolean; payload?: unknown; error?: unknown };
      if (message.type === "event" && message.event === "connect.challenge") {
        send("connect", {
          minProtocol: 4,
          maxProtocol: 4,
          client: { id: "gateway-client", version: "0", platform: "linux", mode: "backend" },
          role: "operator",
          scopes: ["operator.read", "operator.write", "operator.approvals", "operator.admin"],
          caps: ["approvals"],
          auth: {},
        }).then(
          () => {
            clearTimeout(timer);
            resolve();
          },
          reject,
        );
      } else if (message.type === "res" && message.id !== undefined) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.ok) waiting?.resolve(message.payload);
        else waiting?.reject(new Error(JSON.stringify(message.error)));
      }
    };
  });
  await connected;
  return {
    list: () => send("exec.approval.list", {}),
    resolve: async (id, decision) => {
      await send("exec.approval.resolve", { id, decision });
    },
    close: () => ws.close(),
  };
}

/** One `event` frame a Gateway sent to a watching client. */
export type GatewayFrame = {
  /** The receive order, from 1: a later frame has a higher number even when the clock tick is the same. */
  order: number;
  /** `Date.now()` when the frame arrived. */
  at: number;
  event: string;
  payload: any;
};

export type GatewayEventWatcher = {
  /** Every event frame received so far, in receive order. */
  frames: GatewayFrame[];
  close(): void;
};

/**
 * A plain operator client (scopes read, write, admin; no capabilities) that records every `event` frame
 * the Gateway sends it, in receive order. It is the streaming evidence: the Gateway's `chat` frames
 * (`payload.state` `delta` or `final`, with the run's `runId` and `sessionKey`) reach such a client
 * while a turn runs, whatever the CLI is. Needs a Gateway started with `--auth none`, as `startGateway` does.
 */
export async function watchGatewayEvents(port: number, timeoutMs = 15_000): Promise<GatewayEventWatcher> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const frames: GatewayFrame[] = [];
  let order = 0;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The Gateway did not accept the event watcher.")), timeoutMs);
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("The event watcher could not reach the Gateway."));
    };
    ws.onmessage = (message) => {
      const frame = JSON.parse(String(message.data)) as { type: string; event?: string; id?: string; ok?: boolean; payload?: unknown; error?: unknown };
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
        clearTimeout(timer);
        if (frame.ok) resolve();
        else reject(new Error(`The Gateway refused the event watcher: ${JSON.stringify(frame.error)}`));
      } else if (frame.type === "event" && frame.event !== undefined) {
        order += 1;
        frames.push({ order, at: Date.now(), event: frame.event, payload: frame.payload });
      }
    };
  });
  return { frames, close: () => ws.close() };
}

export type ToggleProxy = {
  /** `http://127.0.0.1:<port>`, for `HTTPS_PROXY`. */
  url: string;
  /** Answer `403 Forbidden` to every CONNECT to a matching host from now on. */
  block(): void;
  /** Tunnel every CONNECT again. */
  allow(): void;
  /** The `host:port` of each CONNECT it saw, and whether it let it through. */
  seen: Array<{ target: string; blocked: boolean }>;
  close(): Promise<void>;
};

/**
 * A CONNECT proxy for a CLI's HTTPS traffic that a test can switch to failing midway. It chains to the
 * environment's own `HTTPS_PROXY` (a sandbox's egress proxy) when there is one, else connects direct.
 * `blockedHost` picks what `block()` refuses. The default is the host of the model turn
 * (`agentn.*.cursor.sh`): `session/new` talks to other hosts, so blocking it fails the turn after the
 * session started, which is when Cursor reports an error as a reply chunk (cursor-agent 2026.10.19).
 */
export async function startToggleProxy(blockedHost: RegExp = /^agentn\..*\.cursor\.sh$/): Promise<ToggleProxy> {
  let blocked = false;
  const seen: ToggleProxy["seen"] = [];
  const upstream = process.env.HTTPS_PROXY || process.env.https_proxy;
  const tunnels = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    // Only CONNECT tunnels are served; note anything else so a CLI that does not tunnel shows up.
    seen.push({ target: `${req.method} ${req.url}`, blocked: false });
    res.writeHead(405).end();
  });
  server.on("connect", (req, client: Socket, head) => {
    const target = req.url ?? "";
    const host = target.replace(/:\d+$/, "");
    const refuse = blocked && blockedHost.test(host);
    seen.push({ target, blocked: refuse });
    client.on("error", () => {});
    tunnels.add(client);
    client.on("close", () => tunnels.delete(client));
    if (refuse) {
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const finish = (remote: Socket, leftover?: Buffer) => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (leftover?.length) client.write(leftover);
      if (head.length) remote.write(head);
      remote.pipe(client);
      client.pipe(remote);
    };
    if (!upstream) {
      const [name, port] = [host, Number(target.slice(host.length + 1)) || 443];
      const remote = connect(port, name, () => finish(remote));
      remote.on("error", () => client.destroy());
      client.on("close", () => remote.destroy());
      return;
    }
    const proxy = new URL(upstream);
    const remote = connect(Number(proxy.port) || 80, proxy.hostname, () => {
      const auth = proxy.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}\r\n`
        : "";
      remote.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
    });
    remote.on("error", () => client.destroy());
    client.on("close", () => remote.destroy());
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) return;
      remote.off("data", onData);
      remote.pause();
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(buffered.subarray(0, end).toString("latin1"))?.[1];
      if (status === "200") {
        finish(remote, buffered.subarray(end + 4));
        remote.resume();
      } else {
        client.end(`HTTP/1.1 ${status ?? "502"} Upstream proxy refused\r\nContent-Length: 0\r\n\r\n`);
        remote.destroy();
      }
    };
    remote.on("data", onData);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    block: () => {
      blocked = true;
    },
    allow: () => {
      blocked = false;
    },
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        // A CONNECT socket leaves the HTTP server's care: close the tunnels ourselves.
        for (const tunnel of tunnels) tunnel.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
