import { createHash } from "node:crypto";
import { attachSession, type AttachDeps } from "./attach-session.ts";
import { cliProcessEnv } from "./env.ts";
import type { AgentHome } from "./home.ts";
import { toRecord, type CoreRecord, type TurnSummary } from "./events.ts";
import { IMAGE_FRESHNESS_MS, takeHostImages } from "./images.ts";
import { TurnTimings } from "./turn-timings.ts";
import { createLiveEntry, liveEntries, type LiveEntry, type LiveEntryDeps, type OpenEntry } from "./live-entry.ts";
import { listToolNames, type McpProxy } from "./mcp-proxy.ts";
import { readTurnTarget, type TurnTarget } from "./mcp-target.ts";
import { requiredCapabilities } from "./manifest.ts";
import { addUsage, boundTurnUsage, contextReading, readTurnUsage } from "./usage.ts";
import { DeliveredPrompts, deliveredFileFor, planDelivery } from "./system-prompt.ts";
import { ProcessPool, type TurnSlot } from "./pool.ts";
import {
  CONTINUITY_NOTE,
  HOST_PROCESS_TOOL,
  HOST_SHELL_TOOL,
  HOST_STRUCTURED_TOOL,
  askToolsNote,
  composePrompt,
  modeOf,
  offersHostWrites,
  shellNote,
  showsStructuredOutputCall,
  splitHostShell,
  structuredFollowUp,
  structuredOutputNote,
} from "./turn-prompt.ts";
import { ToolLedger } from "./tool-ledger.ts";
import { CliError, sessionNotFound, type CliAdapter, type NormalizedEvent } from "./ports.ts";
import type { CliBackendExecute, ExecuteContext, LiveSessionCapability } from "./sdk-types.ts";

export { CONTINUITY_NOTE, CONTINUITY_NOTE_WITH_REPLAY, HOST_SHELL_ARG } from "./turn-prompt.ts";

/** AD-14: live processes close after 15 idle minutes. */
const DEFAULT_IDLE_MS = 15 * 60_000;
/** AD-11: after an abort, the process gets this long to stop before it is closed. */
const DEFAULT_ABORT_GRACE_MS = 5_000;

/** What goes between the reply of a turn's prompt and the reply of its follow-up, when both have text (#154). */
const REPLY_BREAK = "\n\n";

/** How long before the CLI's MCP timeout the proxy stops a call. */
const MCP_DEADLINE_MARGIN_MS = 5_000;

export type ExecuteOptions = {
  /** The agent's CLI home (AD-6). Every process the execute opens runs in it. */
  home: AgentHome;
  idleMs?: number;
  abortGraceMs?: number;
  /** Receives warnings. Never pass it a token, an auth header, or prompt text. */
  warn?: (message: string) => void;
  /** Receives the debug log: one timing line per turn (issue #44). Never pass it prompt text or a key. */
  debug?: (message: string) => void;
  /**
   * Whether OpenClaw's tools reach the CLI through the MCP proxy (parity row P7). When false the
   * core starts no proxy, hands the CLI no MCP server, and reads no MCP config file. Default true.
   */
  mcp?: boolean;
  /**
   * Whether the CLI's permission requests go to the host (parity row P9). When false every request
   * is rejected like a side question's and the host is never asked. Default true.
   */
  approvals?: boolean;
  /**
   * Whether the core asks the adapter for a turn's usage when the CLI reports none (parity row
   * P16). Default true.
   */
  usage?: boolean;
  /**
   * The auth profile the host picked for the run (`prepareExecution` knows it, `execute` does
   * not). It is part of the reuse key: a process never serves another profile (AD-13).
   */
  authProfileId?: string;
  /**
   * OpenClaw's thinking level for the run (`prepareExecution` knows it, `execute` does not). It is
   * part of the reuse key: the adapter picks the model's effort variant when it opens the session.
   */
  thinkingLevel?: string;
  /** Deadline for one MCP tool call through the proxy, in ms. Default: the adapter's `mcpCallTimeoutMs` minus 5 s, or none. Tests inject a small one. */
  callDeadlineMs?: number;
  /**
   * The backend's limits (AD-14): the turn cap, the process cap, the version check memo, and
   * close-all on unload. Absent: a private pool without limits.
   */
  pool?: ProcessPool;
  /**
   * Parity row P15: the first prompt of a fresh agent chat that has the MCP proxy starts with a
   * note that points the model to OpenClaw's `sessions_history`. Default false.
   */
  continuity?: boolean;
  /** The continuity note's text, by what the host does with history (`continuityNoteFor`). Default: CONTINUITY_NOTE. */
  continuityNote?: string;
  /**
   * Parity row P12: the host's system prompt (`ctx.systemPrompt`) goes in a marked block at the
   * start of a chat's first prompt, and again whenever it changes (AD-15). Default false.
   */
  systemPrompt?: boolean;
  /**
   * Parity row P13: the host's image paths at the end of `ctx.prompt` are taken off the text and the
   * images go to the CLI as image blocks (AD-16). Off: the prompt goes through unchanged. Default false.
   */
  images?: boolean;
  /** The allowed `openclaw-cli-images` directories for P13. Default: the host's cache under the temp dir. Tests inject one. */
  imageRoots?: readonly string[];
  /** The Gateway's own environment, whose temp dir a CLI process gets when the host's lies in the workspace (AD-7). Default: `process.env`. Tests inject one. */
  gatewayEnv?: Readonly<Record<string, string | undefined>>;
};

/**
 * A short hash of the API key the CLI process gets (the turn's env, then the home's, which carries a
 * key from OpenClaw's auth store), so a changed key starts a new process. Never the key itself.
 */
function keyFingerprint(adapter: CliAdapter, ctx: ExecuteContext, home: AgentHome): string | null {
  const keyVar = adapter.apiKeyEnvVar;
  const key = keyVar ? (home.env[keyVar] ?? ctx.env?.[keyVar])?.trim() : undefined;
  return key ? createHash("sha256").update(key).digest("hex").slice(0, 16) : null;
}

/** AD-13: model, mode, working directory, home, permission profile, auth profile, API key, and thinking level. The native session ID is checked on the session. */
function reuseKey(ctx: ExecuteContext, home: AgentHome, authProfileId: string | undefined, hostShell: boolean, thinkingLevel: string | undefined, key: string | null): string {
  return JSON.stringify([ctx.modelId, modeOf(ctx), hostShell, ctx.cwd, home.dir, home.profile ?? null, authProfileId ?? null, key, thinkingLevel ?? null]);
}

/** The error's core code, for the timing line. */
function codeOf(error: unknown): string {
  return error instanceof CliError ? error.code : "unknown";
}

export function errorRecord(error: unknown): CoreRecord {
  const info =
    error instanceof CliError
      ? error.toInfo()
      : {
          code: "unknown" as const,
          retryable: false,
          message: error instanceof Error ? error.message : String(error),
        };
  return toRecord({ kind: "error", error: info });
}

/**
 * The one execution seam (AD-3). It finds or opens the adapter's process, sends the prompt, and
 * yields core records. The host owns timers and per-session queueing (AD-8, AD-11); the core
 * adds only the abort grace and the idle close.
 */
export function createExecute(adapter: CliAdapter, options: ExecuteOptions): CliBackendExecute {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const abortGraceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  const { home } = options;
  const warn = options.warn ?? (() => {});
  const debug = options.debug;
  const mcp = options.mcp ?? true;
  // The proxy stops a tool call a little before the CLI's own MCP client gives up on it.
  const callDeadlineMs = options.callDeadlineMs ?? (adapter.mcpCallTimeoutMs ? Math.max(1_000, adapter.mcpCallTimeoutMs - MCP_DEADLINE_MARGIN_MS) : undefined);
  const continuity = options.continuity ?? false;
  const continuityNote = options.continuityNote ?? CONTINUITY_NOTE;
  const deliversSystemPrompt = options.systemPrompt ?? false;
  const deliversImages = options.images ?? false;
  // AD-15: what each chat of this home last received (hashes only), kept in the home so a restart or a `--local` run does not resend.
  const delivered = deliversSystemPrompt ? new DeliveredPrompts(deliveredFileFor(home.dir)) : undefined;
  const approvals = options.approvals ?? true;
  const readsUsage = options.usage ?? true;
  const required = requiredCapabilities(adapter.manifest);
  const { authProfileId, thinkingLevel } = options;
  const pool = options.pool ?? new ProcessPool({ maxTurns: Infinity, maxProcesses: Infinity });

  // Every process the core starts for a turn gets the same env (AD-6, AD-7).
  const processEnv = (ctx: ExecuteContext) => cliProcessEnv(ctx, home.env, options.gatewayEnv);
  const attachDeps: AttachDeps = { adapter, home, warn, approvals, continuity, required, abortGraceMs, processEnv, ...(thinkingLevel ? { thinkingLevel } : {}) };
  const liveEntryDeps: LiveEntryDeps = { pool, callDeadlineMs };

  function reusable(ctx: ExecuteContext, live: LiveSessionCapability | undefined, hostShell: boolean): OpenEntry | undefined {
    const current = live?.current();
    if (!live || !current || current.fingerprint !== live.fingerprint) return undefined;
    const entry = liveEntries.get(current);
    if (!entry?.session || entry.busy || entry.degraded || !entry.session.alive) return undefined;
    if (!ctx.useResume || ctx.sessionId !== entry.session.sessionId) return undefined;
    return entry.key === reuseKey(ctx, home, authProfileId, hostShell, thinkingLevel, keyFingerprint(adapter, ctx, home)) ? (entry as OpenEntry) : undefined;
  }

  /**
   * Points the proxy at a turn's target. A turn whose config file has no usable target runs without
   * OpenClaw tools.
   */
  function pointProxy(entry: LiveEntry, proxy: McpProxy, turnTarget: TurnTarget): void {
    if (turnTarget.ok) {
      proxy.setTarget(turnTarget.target);
      entry.target ??= turnTarget.target;
    } else {
      proxy.clearTarget();
      warn(`OpenClaw tools are unavailable in this turn: ${turnTarget.reason}.`);
    }
  }

  /**
   * A warm process keeps the target it opened with. The host mints a new bearer and capture key per
   * run, but its live-session `activate` moves the later run's grant onto the process's own bearer
   * and capture key (`adoptProcessToken`, `beginCapture`): the later file's credentials are not the
   * ones the host accepts for this process. The later file still has to be usable, or the turn
   * runs without tools like any other.
   */
  function pointWarmProxy(entry: OpenEntry, proxy: McpProxy, turnTarget: TurnTarget): void {
    if (turnTarget.ok && entry.target) proxy.setTarget(entry.target);
    else pointProxy(entry, proxy, turnTarget);
  }

  /**
   * AD-14: the first process of a backend and command waits for the CLI's version check. A pass is
   * remembered; a CLI whose version cannot be read runs with a warning and is checked again.
   */
  async function ensureVersion(ctx: ExecuteContext): Promise<void> {
    // The run is shared by simultaneous turns, so it takes no caller's signal (the adapter times it
    // out itself); each caller stops waiting on its own abort.
    const shared = pool.checkVersionOnce(ctx.command, () =>
      adapter.checkVersion({ command: ctx.command, env: processEnv(ctx) }),
    );
    const signal = ctx.abortSignal;
    let onAbort: (() => void) | undefined;
    const result = await (signal
      ? Promise.race([
          shared,
          new Promise<never>((_resolve, reject) => {
            signal.throwIfAborted();
            onAbort = () => reject(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
          }),
        ]).finally(() => onAbort && signal.removeEventListener("abort", onAbort))
      : shared);
    signal?.throwIfAborted();
    if (result !== "ok") warn(result.warning);
  }

  /**
   * A resume of a chat the CLI no longer has fails here, as `session_expired`, before the ACP process starts (no
   * `session/load`) and before anything is registered with the host (P15, bug 36). Only the version check
   * (`--version`, its own short process, once per command) runs before it. Failing later, at `session/load`, closes the
   * registered handle, and the host then revokes the run's MCP grant, which its fresh retry (the same run, with its
   * history prompt) needs. The error is the transport's own load error (`sessionNotFound`). A chat the adapter cannot
   * vouch for either way, and an adapter that throws or rejects, goes on to the load, as before.
   */
  async function ensureChatStored(ctx: ExecuteContext): Promise<void> {
    const sessionId = modeOf(ctx) === "agent" && ctx.useResume ? ctx.sessionId : undefined;
    if (!sessionId || !adapter.sessionStored) return;
    let stored: boolean | undefined;
    try {
      stored = await adapter.sessionStored({ env: processEnv(ctx), sessionId });
    } catch {
      stored = undefined;
    }
    if (stored === false) throw sessionNotFound(sessionId);
  }

  /** A process opened for this turn, or the record that says why it could not be. */
  type Fresh = { entry: OpenEntry } | { record: CoreRecord };

  /** Opens a process for a turn that found none to reuse: version check, handle, registration, proxy, session. */
  async function openFresh(
    ctx: ExecuteContext,
    live: LiveSessionCapability | undefined,
    withMcp: boolean,
    turnTarget: TurnTarget,
    shell: ReturnType<typeof splitHostShell>,
    timings: TurnTimings,
  ): Promise<Fresh> {
    let fresh: LiveEntry;
    try {
      await ensureVersion(ctx);
      await ensureChatStored(ctx);
      fresh = await createLiveEntry(liveEntryDeps, reuseKey(ctx, home, authProfileId, shell.hostShell, thinkingLevel, keyFingerprint(adapter, ctx, home)), ctx, live, withMcp);
    } catch (error) {
      if (ctx.abortSignal?.aborted) throw error;
      // A superseded run must throw, not turn into an error record.
      ctx.assertCurrent?.();
      timings.markFailed(codeOf(error));
      return { record: errorRecord(error) };
    }
    try {
      ctx.assertCurrent?.();
    } catch (error) {
      fresh.handle.close("abort");
      throw error;
    }
    // Closed while the proxy started (unload): never hand the host a closed handle.
    if (fresh.closed) {
      timings.markFailed("server_error");
      return { record: errorRecord(new CliError({ code: "server_error", message: "The plugin is shutting down.", retryable: true })) };
    }
    // A host that tracks live sessions must know the process and activate its MCP grant before
    // the CLI connects: a CLI connects to its MCP servers while it opens the session, and one
    // rejected connection drops the server for good. So register and activate first. Host
    // errors keep propagating as throws, not error records.
    try {
      live?.register(fresh.handle);
    } catch (error) {
      fresh.handle.close("abort");
      throw error;
    }
    try {
      live?.activate(fresh.handle);
    } catch (error) {
      // The host holds the registered handle: close removes it and stops the proxy.
      fresh.handle.close("abort");
      throw error;
    }
    try {
      ctx.abortSignal?.throwIfAborted();
      fresh.turn = { ctx, ended: false };
      if (fresh.proxy) {
        pointProxy(fresh, fresh.proxy, turnTarget);
        fresh.degraded = !turnTarget.ok;
      }
      // The marker only says the host MAY serve exec: its tool policy can still drop the tool. The
      // tool list the CLI is about to read is the truth; if it cannot be read, assume no exec.
      const marked = shell.hostShell && turnTarget.ok;
      // The list is read for every turn that has a target: `structured_output` needs no marker.
      const listed = turnTarget.ok ? await listToolNames(turnTarget.target, ctx.abortSignal) : undefined;
      const hostShell = marked && listed?.includes(HOST_SHELL_TOOL) === true;
      const backgroundTool = hostShell && listed?.includes(HOST_PROCESS_TOOL) === true;
      // The call deadline's tool error advises the background only when `process` can poll it (issue #150).
      fresh.proxy?.setBackgroundTool(backgroundTool);
      if (hostShell) fresh.shellNote = shellNote(backgroundTool);
      else {
        fresh.withoutHostShell = true;
        if (listed) {
          fresh.askToolsNote = askToolsNote(listed);
          // A no-exec turn offered OpenClaw tools that change files opens in the CLI's acting mode (issue #102).
          if (offersHostWrites(listed)) fresh.hostWrites = true;
        }
      }
      if (listed?.includes(HOST_STRUCTURED_TOOL)) fresh.structuredNote = structuredOutputNote();
      // The list could not be read (an error, a cold cache): this process opened in the restrictive mode, without the
      // exec it may be served or the acting mode a writer in the list asks for (#102). Never reuse it, so the next turn
      // reads the list again and opens in the right mode.
      if (turnTarget.ok && listed === undefined) fresh.degraded = true;
      ctx.abortSignal?.throwIfAborted();
      const opening = attachSession(attachDeps, fresh, ctx, hostShell, shell.args, (phase, ms) => timings.recordOpen(phase, ms));
      fresh.opening = opening;
      return { entry: await opening };
    } catch (error) {
      fresh.handle.close("abort");
      if (ctx.abortSignal?.aborted) throw error;
      // A newer run's restart closes the handle during the open: that run is superseded.
      ctx.assertCurrent?.();
      timings.markFailed(codeOf(error));
      return { record: errorRecord(error) };
    }
  }

  /** What one turn's helpers share. */
  type TurnArgs = {
    ctx: ExecuteContext;
    live: LiveSessionCapability | undefined;
    turnTarget: TurnTarget;
    /** The process was opened for this turn: it is already registered, activated, and pointed. */
    opened: boolean;
    turnStart: number;
    sideQuestion: boolean;
    timings: TurnTimings;
  };

  async function* run(ctx: ExecuteContext, turnStart: number, timings: TurnTimings): ReturnType<CliBackendExecute> {
    ctx.assertCurrent?.();
    ctx.abortSignal?.throwIfAborted();
    const sideQuestion = modeOf(ctx) === "side-question";
    // The host gives a side question no live session; if it ever did, the side question must not
    // restart or replace the chat's process.
    const live = sideQuestion ? undefined : ctx.liveSession;
    // A side question gets no OpenClaw tools: no proxy, no MCP server, no config file read.
    const withMcp = mcp && !sideQuestion;
    const shell = splitHostShell(ctx);

    const turnTarget: TurnTarget = withMcp ? await readTurnTarget(shell.mcpConfigPath) : { ok: false, reason: "MCP is off" };
    ctx.abortSignal?.throwIfAborted();
    let entry = reusable(ctx, live, shell.hostShell);
    if (!entry && live) await live.restart();
    // A superseded run must throw, not turn into an error record.
    ctx.assertCurrent?.();
    const opened = !entry;
    if (entry) timings.markReused();
    if (!entry) {
      const fresh = await openFresh(ctx, live, withMcp, turnTarget, shell, timings);
      if ("record" in fresh) {
        yield fresh.record;
        return;
      }
      entry = fresh.entry;
    }
    yield* runTurn({ ctx, live, turnTarget, opened, turnStart, sideQuestion, timings }, entry);
  }

  /** The turn on an open process: abort handling, the prompt, and the cleanup that decides whether the process lives on. */
  async function* runTurn(turnArgs: TurnArgs, active: OpenEntry): ReturnType<CliBackendExecute> {
    const { ctx, live, turnTarget, opened } = turnArgs;
    clearTimeout(active.idleTimer);
    active.busy = true;
    active.turn ??= { ctx, ended: false };
    const turn = active.turn;

    let graceTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      void active.session.cancel();
      graceTimer = setTimeout(() => active.handle.close("abort"), abortGraceMs);
      graceTimer.unref();
    };
    ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });

    const state = { failed: false };
    const tools = new ToolLedger();
    try {
      // A process opened for this turn is already registered, activated, and pointed.
      if (!opened) {
        live?.activate(active.handle);
        ctx.abortSignal?.throwIfAborted();
        if (active.proxy) pointWarmProxy(active, active.proxy, turnTarget);
      }
      ctx.abortSignal?.throwIfAborted();
      yield* promptTurn(turnArgs, active, tools, state);
    } catch (error) {
      state.failed = true;
      if (ctx.abortSignal?.aborted) throw error;
      turnArgs.timings.markFailed(codeOf(error));
      for (const record of tools.closeOpen()) yield record;
      yield errorRecord(error);
    } finally {
      ctx.abortSignal?.removeEventListener("abort", onAbort);
      clearTimeout(graceTimer);
      // A request that arrives from now on belongs to no turn.
      turn.ended = true;
      active.turn = undefined;
      active.proxy?.clearTarget();
      active.busy = false;
      active.member.lastUsed = Date.now();
      if (state.failed || active.degraded || !live || !active.session.alive || ctx.abortSignal?.aborted) {
        active.handle.close("abort");
      } else {
        active.idleTimer = setTimeout(() => active.handle.close("idle"), idleMs);
        active.idleTimer.unref();
      }
    }
  }

  /** The prompt of a turn and its events as host records. `state.failed` is set when the turn did not end well. */
  async function* promptTurn(
    { ctx, turnStart, sideQuestion, timings, turnTarget, opened }: TurnArgs,
    active: OpenEntry,
    tools: ToolLedger,
    state: { failed: boolean },
  ): ReturnType<CliBackendExecute> {
    // AD-16: the host's image paths leave the text and the images go as blocks. Nothing is written. Read
    // first: an abort here must leave the chat's fresh-chat mark and the continuity note untouched.
    const host = deliversImages
      ? await takeHostImages(ctx.prompt, {
          ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}),
          warn,
          notBefore: turnStart - IMAGE_FRESHNESS_MS,
          ...(options.imageRoots ? { roots: options.imageRoots } : {}),
        })
      : undefined;
    ctx.abortSignal?.throwIfAborted();

    // The host binds the chat to the id the CLI ended up with, so every turn names it, also when
    // `session/load` returned another one. A side question's chat is thrown away: no id.
    const summary: TurnSummary = sideQuestion ? {} : { sessionId: active.session.sessionId };
    if (!sideQuestion) yield toRecord({ kind: "sessionId", sessionId: active.session.sessionId });

    let closed = false;
    // Each event goes to the host as it arrives; nothing waits for the turn to end.
    // The note goes once, on the first prompt of a fresh chat; it is not part of the host's transcript.
    // The shell sentence goes the same way: once per process, after the continuity note. The ask-mode tools sentence
    // (no `exec`) takes the shell sentence's place and goes with every prompt of the process (issue #102).
    // The `structured_output` sentence ends the prompt, once per process (Decision, ticket 24; bug 40): a warm process
    // whose first prompt lacked it reads the tool list again until the tool shows up, then sends it once. A process
    // without `exec` whose list named no write tool at open reads it again the same way; once a write tool shows up it
    // gets the sentence and is not reused, since it opened in the CLI's read-only mode (#102: the next turn opens in
    // the acting mode). A list unreadable at open never gets here: that process is not reused.
    const wantsStructured = !active.structuredNote && !active.structuredSent;
    const wantsAskTools = active.withoutHostShell === true && active.askToolsNote === undefined;
    // A warm process that the host serves `exec` reads the list on every turn too: the call deadline's tool error
    // advises the background only while this turn's list offers `process` (issue #150).
    const wantsBackground = active.proxy !== undefined && active.withoutHostShell !== true;
    // A process that sent the `structured_output` sentence reads the list on every warm turn too: the follow-up below
    // goes only to a turn whose own list offers the tool (#154).
    const checksStructured = active.structuredSent === true;
    // This turn's host tool list offers `structured_output`, so the run has an outputSchema. A process opened for this
    // turn read the list at open, and its pending sentence says whether the tool was in it.
    let offersStructured = opened && active.structuredNote !== undefined;
    if (!opened && (wantsStructured || wantsAskTools || wantsBackground || checksStructured) && turnTarget.ok) {
      const target = active.target ?? turnTarget.target;
      const listed = await listToolNames(target, ctx.abortSignal);
      if (wantsBackground) active.proxy!.setBackgroundTool(listed?.includes(HOST_PROCESS_TOOL) === true);
      offersStructured = listed?.includes(HOST_STRUCTURED_TOOL) === true;
      if (wantsStructured && offersStructured) active.structuredNote = structuredOutputNote();
      if (wantsAskTools && listed) {
        active.askToolsNote = askToolsNote(listed);
        if (offersHostWrites(listed) && !active.hostWrites) active.degraded = true;
      }
      ctx.abortSignal?.throwIfAborted();
    }
    // The ask-mode sentence promises usable OpenClaw tools: not in a turn whose proxy has no target.
    const askNote = turnTarget.ok ? active.askToolsNote : undefined;
    const note = [active.freshChat ? continuityNote : undefined, active.shellNote, askNote].filter(Boolean).join("\n\n") || undefined;
    // Last in the prompt, after the host's appended context (bug 40).
    const tail = active.structuredNote;
    active.freshChat = false;
    active.shellNote = undefined;
    if (active.structuredNote) active.structuredSent = true;
    active.structuredNote = undefined;
    const delivery = planDelivery({
      enabled: deliversSystemPrompt,
      systemPrompt: ctx.systemPrompt,
      sideQuestion,
      sessionId: active.session.sessionId,
      useResume: ctx.useResume,
      resumedId: ctx.sessionId,
      delivered,
    });
    const startedAt = Date.now();
    const promptText = composePrompt(ctx, note, delivery.lead, deliversSystemPrompt, host?.text ?? ctx.prompt, tail);
    ctx.abortSignal?.throwIfAborted();
    // The session sends the prompt when the loop below takes its first event.
    timings.markPromptSent();
    // Each tool call adds a model request to the turn's usage sum (issue #132), and so does a follow-up prompt.
    let toolCalls = 0;
    // The turn has reply text, its tool events show a `structured_output` call, and the follow-up prompts it sent (at
    // most one, #154).
    let replied = false;
    let calledStructured = false;
    let followUps = 0;
    // The reply of the prompt a follow-up came after (its result is not passed on), and whether a paragraph break is
    // still owed before the follow-up's first text: both replies non-empty are two paragraphs, not one glued word.
    let earlierReply = "";
    let breakOwed = false;
    let sending: string | undefined = promptText;
    let images = host?.images;
    while (sending !== undefined) {
      const text = sending;
      sending = undefined;
      for await (let event of active.session.prompt(text, images)) {
        timings.markEvent(event.kind);
        if (event.kind === "toolStart") toolCalls += 1;
        if (event.kind === "usage") {
          // A follow-up's usage adds to the prompt's: the turn's usage covers both.
          summary.usage = summary.usage ? addUsage(summary.usage, event.usage) : event.usage;
          continue;
        }
        if (!tools.admit(event)) continue;
        if (event.kind === "toolStart" && showsStructuredOutputCall(event.name)) calledStructured = true;
        if (event.kind === "text" && event.text.trim()) replied = true;
        if (event.kind === "text" && event.text && breakOwed) {
          breakOwed = false;
          yield toRecord({ kind: "text", text: REPLY_BREAK });
        }
        if (event.kind === "result") {
          delivery.recordResult();
          if (event.text.trim()) replied = true;
          // A run with an outputSchema that is about to fail (no `structured_output` call, or the call and no reply text)
          // gets one follow-up prompt in the same turn (#154). The host sees one turn: this result is not passed on.
          const followUp =
            offersStructured && followUps === 0 && !ctx.abortSignal?.aborted
              ? structuredFollowUp(calledStructured, replied)
              : undefined;
          if (followUp) {
            followUps += 1;
            sending = followUp;
            earlierReply = event.text;
            breakOwed = earlierReply !== "";
            continue;
          }
        }
        // The closing result carries the whole turn's reply, as the text events the host already got: the prompt's
        // reply, then the follow-up's.
        if (event.kind === "result" && earlierReply) event = { ...event, text: event.text ? `${earlierReply}${REPLY_BREAK}${event.text}` : earlierReply };
        if (event.kind === "error") state.failed = true;
        if (event.kind === "result" || event.kind === "error") {
          closed = true;
          if (event.kind === "result") timings.markEnd("ok");
          else timings.markEnd("error", event.error.code);
          for (const record of tools.closeOpen()) yield record;
        }
        if (event.kind === "result" && readsUsage && !summary.usage) {
          summary.usage = await readTurnUsage(
            adapter,
            {
              sessionId: active.session.sessionId,
              startedAt,
              endedAt: Date.now(),
              env: processEnv(ctx),
              ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}),
            },
            warn,
          );
        }
        // Either source sums the turn's requests; a sum no request could hold is not a context size
        // (issue #40), neither is a sum lower than one already shown for this process (issue #97), and neither is the
        // sum of a turn that called a tool or sent a follow-up (issues #132, #154).
        if (event.kind === "result" && summary.usage) {
          const bounded = boundTurnUsage(summary.usage, active.session.contextCeiling, active.highestAcceptedContextReading, toolCalls + followUps);
          if (!bounded.contextUnknown) active.highestAcceptedContextReading = contextReading(bounded);
          summary.usage = bounded;
        }
        yield toRecord(event satisfies NormalizedEvent, summary);
      }
      // The images went with the turn's prompt; a follow-up is text only.
      images = undefined;
      if (sending !== undefined) ctx.abortSignal?.throwIfAborted();
    }
    ctx.abortSignal?.throwIfAborted();
    if (!closed) {
      state.failed = true;
      timings.markFailed("empty_response");
      for (const record of tools.closeOpen()) yield record;
      yield errorRecord(new CliError({ code: "empty_response", message: "The CLI ended the turn without a result." }));
    }
  }

  /** One debug line per turn; a failing log never fails the turn. */
  function logTimings(ctx: ExecuteContext, timings: TurnTimings): void {
    try {
      debug?.(timings.line(adapter.id, ctx.modelId));
    } catch {
      // The line is only a log.
    }
  }

  return async function* execute(ctx) {
    // The host wrote the turn's image files just before it called us; the wait for a slot may be long.
    const turnStart = Date.now();
    const timings = new TurnTimings();
    ctx.abortSignal?.throwIfAborted();
    // AD-14: the turn slot comes first and is held for the whole turn. The wait has no timer of
    // its own (AD-11): it ends on a free slot or on the host's abort.
    let slot: TurnSlot;
    try {
      slot = await pool.acquireTurn(ctx.abortSignal);
    } catch (error) {
      if (ctx.abortSignal?.aborted) throw error;
      // A superseded run must throw, not turn into an error record.
      ctx.assertCurrent?.();
      timings.markFailed(codeOf(error));
      logTimings(ctx, timings);
      yield errorRecord(error);
      return;
    }
    try {
      yield* run(ctx, turnStart, timings);
    } catch (error) {
      if (!ctx.abortSignal?.aborted) timings.markFailed(codeOf(error));
      throw error;
    } finally {
      slot.release();
      logTimings(ctx, timings);
    }
  };
}

