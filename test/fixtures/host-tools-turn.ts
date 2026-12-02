import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExecute, HOST_SHELL_ARG } from "../../src/core/execute.ts";
import { createManifest, type CliAdapter, type CliSession, type McpServerSpec, type NormalizedEvent, type OpenParams } from "../../src/core/ports.ts";
import type { LiveSessionCapability, LiveSessionHandle } from "../../src/core/sdk-types.ts";
import { MCP_CONFIG_TEST_KEY, withHostMcp } from "./host-mcp.ts";

/** Turns against a fake host whose MCP tool list the test names: what each prompt the CLI got looked like. */
export const HOME = { dir: "/agent/openclaw-all-cli/acme-cli", env: { ACME_HOME: "/agent/openclaw-all-cli/acme-cli" } };

/**
 * A model that does what a run with an outputSchema asks: when `offersStructured()` (this turn's host tool list holds
 * `structured_output`), each prompt calls the tool through the session's MCP server before it replies, so the core sends
 * no follow-up (#154).
 */
async function callStructuredOutput(server: McpServerSpec | undefined): Promise<void> {
  if (!server) return;
  await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...server.headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "structured_output", arguments: { result: "ok" } } }),
  }).then((res) => res.arrayBuffer());
}

function adapterRecording(prompts: string[], opens: OpenParams[], offersStructured: () => boolean): CliAdapter {
  return {
    id: "acme", displayName: "Acme", command: "acme", launchArgs: ["serve"], defaultModel: "acme-cli/auto",
    manifest: createManifest("1", {}), alwaysOnNativeTools: ["read"], clearEnv: [],
    checkVersion: async () => "ok", probeAuth: async () => "available", listModels: async () => [],
    prepareHome: async (home) => ({ ACME_HOME: home }),
    open: async (params) => {
      opens.push(params);
      const session: CliSession = {
        sessionId: "native-1", alive: true,
        prompt: (text: string) => {
          prompts.push(text);
          return (async function* (): AsyncGenerator<NormalizedEvent> {
            if (offersStructured()) await callStructuredOutput(params.mcpServers?.[0]);
            yield { kind: "result", text: "ok", stopReason: "end_turn" };
          })();
        },
        cancel: async () => {}, close: async () => {}, waitForExit: () => new Promise<void>(() => {}),
      } as never;
      return session;
    },
  } as CliAdapter;
}

/** A host that lets the process live across turns: `current` holds the handle the core registered. */
function warmHost(): LiveSessionCapability {
  let current: LiveSessionHandle | undefined;
  return {
    fingerprint: "fp",
    current: () => current,
    restart: async () => {
      current?.close("restart");
      current = undefined;
    },
    register: (handle) => void (current = handle),
    activate: () => {},
    remove: (handle) => void (current === handle && (current = undefined)),
  } as LiveSessionCapability;
}

/**
 * `names` null: the host's tool list cannot be read; a function: the list for each turn (0-based), null for a turn
 * whose list cannot be read. `marker` false: the host did not flag a host shell. `ctx`: more turn context fields
 * (e.g. `executionMode`). `noTarget`: the turns whose MCP config file names no usable target (a missing file).
 * `continuity`: the core's continuity note for a fresh chat (`ExecuteOptions.continuity`). `complies`: the turns whose
 * model calls `structured_output` when the turn's list offers it (default: every turn).
 */
export async function turnWithHostTools(
  names: string[] | null | ((turn: number) => string[] | null),
  { marker = true, turns = 1, ctx: extra = {} as Record<string, unknown>, noTarget = (_turn: number): boolean => false, continuity = false, complies = (_turn: number): boolean => true } = {},
) {
  let turn = 0;
  const listFor = (at: number) => (typeof names === "function" ? names(at) : names);
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const list = listFor(turn);
      if (list === null) {
        res.writeHead(500);
        return void res.end();
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: list.map((name) => ({ name })) } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const dir = mkdtempSync(join(tmpdir(), "oac-triage-"));
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify({ mcpServers: { openclaw: { url, headers: {} } } }));
  const prompts: string[] = [];
  const opens: OpenParams[] = [];
  try {
    const hostFor = (configFile: string) => withHostMcp(marker ? ["serve", HOST_SHELL_ARG] : ["serve"], { PATH: "/bin", [MCP_CONFIG_TEST_KEY]: configFile });
    const liveSession = warmHost();
    const offersStructured = () => complies(turn) && !noTarget(turn) && (listFor(turn)?.includes("structured_output") ?? false);
    const execute = createExecute(adapterRecording(prompts, opens, offersStructured), { home: HOME, continuity });
    for (turn = 0; turn < turns; turn += 1) {
      const ctx = {
        command: "acme", cwd: "/work", prompt: `do it ${turn}`, modelId: "auto", systemPrompt: "", timeoutMs: 60_000,
        useResume: turn > 0, ...(turn > 0 ? { sessionId: "native-1" } : {}), liveSession,
        requestToolPermission: async () => ({ behavior: "deny", message: "no" }),
        requestUserInput: async () => ({ status: "cancelled", message: "no" }),
        ...hostFor(noTarget(turn) ? join(dir, "missing.json") : file),
        ...extra,
      } as never;
      for await (const r of execute(ctx)) void r;
    }
  } finally {
    server.close(); server.closeAllConnections();
  }
  return { prompts, opens };
}
