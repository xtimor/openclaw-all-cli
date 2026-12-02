import { isPluginSupplied, readStoredKey, resolveCliKey, type ReadStoredKey } from "./auth-store.ts";
import { capsOf, type BackendConfig } from "./config.ts";
import { parseJsonlEvent } from "./events.ts";
import { CONTINUITY_NOTE, CONTINUITY_NOTE_WITH_REPLAY, HOST_SHELL_ARG, createExecute, errorRecord, type ExecuteOptions } from "./execute.ts";
import { prepareAgentHome } from "./home.ts";
import { dropKeyCache, keyCacheEnvFor } from "./key-cache.ts";
import { deriveFlags } from "./manifest.ts";
import { selectNativeProfile } from "./permissions.ts";
import type { CliAdapter } from "./ports.ts";
import type { SweepOutcome, SweepTrigger } from "./managed-install.ts";
import { ProcessPool } from "./pool.ts";
import { SYSTEM_PROMPT_TRANSPORT_MARKER } from "./system-prompt.ts";
import type { CliBackendPlugin, PrepareExecutionContext } from "./sdk-types.ts";

/** The backend ID and model-ref prefix for an adapter (AD-1). */
export function backendIdFor(adapter: CliAdapter): string {
  return `${adapter.id}-cli`;
}

/**
 * The first OpenClaw version that keeps a CLI backend naming its own id as its model provider out of its CLI-runtime
 * provider list (`listCliRuntimeProviderIds` keeps only bindings whose runtime differs from the provider). Probed on
 * the published hosts: 2026.11.5-beta.1, 2026.11.5, 2026.11.6, 2026.11.9, 2026.11.10, 2026.11.11 do; 2026.10.3,
 * 2026.10.34, 2026.11.1, 2026.11.3, 2026.11.4 list every binding's runtime, so there the field makes the backend id a
 * runtime alias and the configure wizard's model picker hides that provider's models (bug 37, #110). A prerelease of
 * this version counts as this version.
 */
export const OWN_MODEL_PROVIDER_FROM = "2026.11.5";

/**
 * The first OpenClaw version that replays its transcript into a fresh CLI chat when the session has no known CLI
 * account, also across a switch from an API model (`admitCliHistoryAccount`; 2026.11.x refused it as `auth-unknown`).
 * From it on the continuity note must not say the earlier turns are missing (issues #144, #146). Unlike
 * OWN_MODEL_PROVIDER_FROM, a prerelease of this version does not count: nothing shows that a 2026.12.1 prerelease
 * replays history, so `2026.12.1-beta.N` keeps the older note and `2026.12.2-beta.N` gets the new one.
 */
export const REPLAYS_HISTORY_FROM = "2026.12.1";

/**
 * Whether `hostVersion` is `floor` or later; false when the version is unknown. A prerelease of `floor` itself
 * (`floor` followed by `-` and a tag) counts as `floor`, unless `releaseOnly` is set; a prerelease of a later version
 * always counts.
 */
function hostAtLeast(hostVersion: string | undefined, floor: string, releaseOnly = false): boolean {
  const parse = (text: string) => /^(\d+)\.(\d+)\.(\d+)(-[^\s+]+)?/.exec(text.trim());
  const found = hostVersion ? parse(hostVersion) : null;
  const least = parse(floor)!;
  if (!found) return false;
  for (let i = 1; i <= 3; i += 1) if (Number(found[i]) !== Number(least[i])) return Number(found[i]) > Number(least[i]);
  return !(releaseOnly && found[4] !== undefined);
}

/** Whether a backend may name its own id as its model provider on this OpenClaw version; false when the version is unknown. */
export function namesOwnModelProvider(hostVersion: string | undefined): boolean {
  return hostAtLeast(hostVersion, OWN_MODEL_PROVIDER_FROM);
}

/** The continuity note for this OpenClaw version: the older note when the version is unknown or a 2026.12.1 prerelease. */
export function continuityNoteFor(hostVersion: string | undefined): string {
  return hostAtLeast(hostVersion, REPLAYS_HISTORY_FROM, true) ? CONTINUITY_NOTE_WITH_REPLAY : CONTINUITY_NOTE;
}

/** Marker OpenClaw stores in place of a key when the CLI's own login counts as auth. */
export function nativeAuthMarkerFor(adapter: CliAdapter): string {
  return `openclaw:${backendIdFor(adapter)}-native-auth`;
}

export type BuildBackendOptions = {
  settings: BackendConfig;
  execute?: Pick<ExecuteOptions, "idleMs" | "abortGraceMs" | "callDeadlineMs" | "imageRoots">;
  /** Receives warnings, for example a turn that runs without OpenClaw tools. */
  warn?: (message: string) => void;
  /** Receives the debug log: one timing line per turn. Never pass it prompt text or a key. */
  debug?: (message: string) => void;
  /** The backend's limits (AD-14). Absent: a pool sized from `settings`. The registrar passes its own to close it on unload. */
  pool?: ProcessPool;
  /** Reads a key from OpenClaw's auth store (tests). Default: `readStoredKey`. */
  readKey?: ReadStoredKey;
  /** The Gateway's environment, for a key exported there (tests). Default: `process.env`. */
  gatewayEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * Started, never awaited, by a turn that has no key anywhere: removes a managed CLI the plugin
   * installed for a key that is gone (plan 27). Absent: nothing is swept.
   */
  sweep?: (trigger?: SweepTrigger) => Promise<SweepOutcome>;
  /** The OpenClaw version the backend registers with (`api.runtime.version`). Decides `modelProvider` and the continuity note. */
  hostVersion?: string;
};

/**
 * Builds the OpenClaw CLI backend for one adapter. Backend flags come from the adapter's
 * manifest alone (AD-10); everything CLI-specific stays in the adapter.
 */
export function buildCliBackend(adapter: CliAdapter, options: BuildBackendOptions): CliBackendPlugin {
  const flags = deriveFlags(adapter.manifest);
  const command = options.settings.command ?? adapter.command;
  const args = [...adapter.launchArgs];
  const pool = options.pool ?? new ProcessPool(capsOf(options.settings));
  return {
    id: backendIdFor(adapter),
    // The canonical model provider of the backend's models: its own (they are listed as `<id>/<model>`; a CLI
    // like this one runs models of many vendors, so no API provider fits). OpenClaw warns about a backend without one
    // from 2026.10.9 on (`plugins inspect --runtime`, `plugins doctor`; on 2026.11 also the Gateway log; #51,
    // openclaw/openclaw#172969) and skips its provider-to-runtime binding. Only on a host that keeps such a self
    // binding out of its runtime alias list (OWN_MODEL_PROVIDER_FROM, 2026.11.5): an older one would hide the models
    // (bug 37).
    ...(namesOwnModelProvider(options.hostVersion) ? { modelProvider: backendIdFor(adapter) } : {}),
    // P19: the host's live-test defaults, read only by its own tests, never at runtime.
    ...(flags.liveTest
      ? {
          liveTest: {
            defaultModelRef: adapter.defaultModel,
            defaultImageProbe: flags.images,
            defaultMcpProbe: flags.mcp,
          },
        }
      : {}),
    // P10: the host selects native tools per run through `ctx.toolAvailability`. Like claude-cli, the
    // backend declares `execution-args`: `resolveExecutionArgs` confirms only a selection the adapter
    // enforces (nullish makes the host fail the run), and the host then serves its own tools (P8).
    ...(flags.toolPolicy
      ? {
          nativeToolMode: "selectable" as const,
          toolAvailabilityEnforcement: "execution-args" as const,
          // The launch args stay the host's `baseArgs`; when the host serves its `exec` for this run, a
          // marker rides along for `execute` to read and strip (see `HOST_SHELL_ARG`).
          resolveExecutionArgs: resolveExecutionArgsFor(adapter),
        }
      : { nativeToolMode: "always-on" as const }),
    ...(flags.mcp
      ? {
          // P7: the host writes the turn's loopback URL and headers to a config file named by
          // `--mcp-config`, and the MCP proxy (AD-12) reads it. The file is the only reason these
          // flags are set; `execute` strips them before the launch. The mode matters for P4: the
          // host's live-session fingerprint ignores that flag's value (as for `claude-cli`), while the
          // `gemini-system-settings` mode puts a new file path into the env, which restarts the
          // process every turn.
          bundleMcp: true,
          bundleMcpMode: "claude-config-file" as const,
        }
      : {}),
    // P8: the host serves its own exec tools in place of the CLI's native shell. It does so only for
    // `execution-args` (P10) and over its MCP loopback (P7), so all three rows must be decided.
    ...(flags.hostTools && flags.toolPolicy && flags.mcp ? { hostOwnedTools: ["exec", "process"] } : {}),
    // P18: the host runs a side question (`executionMode: "side-question"`) without OpenClaw's
    // tools; the adapter opens it in its read-only mode with no MCP server and rejects every
    // permission request. Native readers the CLI keeps open stay (see the P18 row).
    ...(flags.sideQuestion ? { sideQuestionToolMode: "disabled" as const } : {}),
    config: {
      command,
      args,
      // OpenClaw resumes only when `resumeArgs` is set; the adapter resumes by ID itself.
      ...(flags.resume
        ? {
            resumeArgs: args,
            // P5: a resume the CLI refuses is a `session_expired` error. The host then starts a
            // fresh chat with its own history only when the error proves the chat is gone.
            freshSessionRecovery: "invalidated-only" as const,
          }
        : {}),
      // A safety list, applied whenever the adapter declares one (not gated by a row): the host deletes these keys from the Gateway's env before a turn; the core applies the same list to its own probes.
      clearEnv: [...adapter.clearEnv],
      // The plugin config's `env`: the host gives it to the CLI process only, not to host tools like `exec`.
      ...(options.settings.env && Object.keys(options.settings.env).length > 0 ? { env: { ...options.settings.env } } : {}),
      // P12: the plugin delivers the system prompt itself (AD-15). The marker makes the host keep a
      // chat whose system prompt drifts; it never reaches a plugin-owned execute's launch.
      ...(flags.systemPrompt
        ? { systemPromptArg: SYSTEM_PROMPT_TRANSPORT_MARKER, systemPromptWhen: "always" as const }
        : {}),
      output: "jsonl",
      input: "stdin",
      ...(flags.liveSession ? { liveSession: "claude-stdio" as const } : {}),
      // P15: lets the host retry a lost chat with its own history (same as `claude-cli`).
      ...(flags.history ? { reseedFromRawTranscriptWhenUncompacted: true } : {}),
      sessionMode: "existing",
      // P1: the adapter's own spellings of its models.
      ...(flags.models && adapter.modelAliases ? { modelAliases: { ...adapter.modelAliases } } : {}),
    },
    parseJsonlEvent: (line) => parseJsonlEvent(line),
    prepareExecution: prepareExecutionFor(adapter, flags, pool, options),
  };
}

/**
 * `resolveExecutionArgs` for one backend. A selection that lists native `exec` is accepted although
 * the CLI can never run it (`Shell(*)` is denied): over-restrictive, not a bypass. Refusing it would
 * break runs that select every native tool.
 */
function resolveExecutionArgsFor(adapter: CliAdapter): NonNullable<CliBackendPlugin["resolveExecutionArgs"]> {
  const enforceableSelection = (availability: PrepareExecutionContext["toolAvailability"]): boolean =>
    selectNativeProfile(availability, adapter.alwaysOnNativeTools, adapter.restrictedProfileId).blocked.length === 0;
  return (ctx) =>
    !enforceableSelection(ctx.toolAvailability)
      ? undefined
      : ctx.hostOwnedTools?.includes("exec")
        ? [...ctx.baseArgs, HOST_SHELL_ARG]
        : ctx.baseArgs;
}

/**
 * The home with the run's API key from OpenClaw's auth store (plan 27): the profile the host picked
 * (`ctx.authProfileId`), else `<backendId>:default`. The key goes into the home's env, which only the
 * CLI process, its version check, and the usage reader get; never the Gateway's env or `exec`. A
 * profile wins over a key in the plugin config or the Gateway's env; with none of them the CLI's own
 * login runs the turn (a store that cannot be read counts as none).
 *
 * A run with a key from the plugin (the profile or the plugin config) caches it in the home's key
 * cache, never in the user's own CLI config. When the plugin has no key for the run (and the store
 * said so), that cache is deleted, so a removed key does not keep working through a cached copy.
 * A turn with no key anywhere starts the sweep of a managed CLI whose key is gone, without waiting.
 */
async function withProfileKey(
  adapter: CliAdapter,
  home: Awaited<ReturnType<typeof prepareAgentHome>>,
  ctx: PrepareExecutionContext,
  options: BuildBackendOptions,
): Promise<Awaited<ReturnType<typeof prepareAgentHome>>> {
  const keyVar = adapter.apiKeyEnvVar;
  if (!keyVar) return home;
  const resolved = await resolveCliKey({
    readKey: options.readKey ?? readStoredKey,
    keyVar,
    provider: backendIdFor(adapter),
    agentDir: ctx.agentDir,
    profileId: ctx.authProfileId,
    pluginEnv: options.settings.env,
    env: options.gatewayEnv ?? process.env,
  });
  if (resolved.key && isPluginSupplied(resolved)) {
    const cache = await keyCacheEnvFor(adapter, home.dir);
    return { ...home, env: { ...home.env, ...cache, ...(resolved.source === "store" ? { [keyVar]: resolved.key } : {}) } };
  }
  if (!resolved.storeUnreadable) await dropKeyCache(home.dir);
  if (!resolved.key && options.sweep) {
    // Never blocks the turn: a removal shows on the next one (its command is gone or unset).
    void options.sweep({ fromTurn: true }).catch(() => {});
  }
  return home;
}

/**
 * `prepareExecution` for one backend: refuses a tool selection the adapter cannot enforce, prepares
 * the agent's home with the run's key, and returns the run's `execute`.
 */
function prepareExecutionFor(
  adapter: CliAdapter,
  flags: ReturnType<typeof deriveFlags>,
  pool: ProcessPool,
  options: BuildBackendOptions,
): NonNullable<CliBackendPlugin["prepareExecution"]> {
  return async (ctx) => {
    // The run's native selection must be one a permission profile enforces: the full one, or none
    // when the adapter has a restricted profile. Refuse before any process starts (AD-9).
    const { profile, blocked } = selectNativeProfile(
      ctx.toolAvailability,
      adapter.alwaysOnNativeTools,
      adapter.restrictedProfileId,
    );
    if (blocked.length > 0) {
      throw new Error(
        `${backendIdFor(adapter)} keeps native ${blocked.join(", ")} on in every turn and cannot switch ${blocked.length > 1 ? "them" : "it"} off for this run. ` +
          "Select those native tools or run this turn on another model. OpenClaw did not start the run.",
      );
    }
    try {
      const prepared = await prepareAgentHome(adapter, backendIdFor(adapter), ctx.agentDir, options.warn, profile);
      const home = await withProfileKey(adapter, prepared, ctx, options);
      return {
        execute: createExecute(adapter, {
          ...options.execute,
          home,
          pool,
          mcp: flags.mcp,
          approvals: flags.approvals,
          usage: flags.usage,
          continuity: flags.history && flags.mcp,
          continuityNote: continuityNoteFor(options.hostVersion),
          systemPrompt: flags.systemPrompt,
          images: flags.images,
          ...(ctx.authProfileId ? { authProfileId: ctx.authProfileId } : {}),
          ...(ctx.thinkingLevel ? { thinkingLevel: ctx.thinkingLevel } : {}),
          ...(options.warn ? { warn: options.warn } : {}),
          ...(options.debug ? { debug: options.debug } : {}),
        }),
      };
    } catch (error) {
      // Fail the turn the way an open failure does: an error record, never a shared home.
      const record = errorRecord(error);
      return {
        execute: async function* () {
          yield record;
        },
      };
    }
  };
}
