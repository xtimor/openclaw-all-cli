import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { cursorAdapter } from "../src/adapters/cursor/index.ts";
import { buildCliBackend } from "../src/core/backend.ts";
import { structuredFollowUp, structuredOutputNote } from "../src/core/turn-prompt.ts";
import { STUB_STRUCTURED_TOOL, startStubMcpHost } from "./fixtures/stub-mcp-host.ts";
import { FAKE_CURSOR_AGENT, fakeEnv } from "./fixtures/paths.ts";
import { MCP_CONFIG_TEST_KEY, withHostMcp } from "./fixtures/host-mcp.ts";

/**
 * Issue #154 (backlog 72): a run with an outputSchema fails when its turn ends without a `structured_output` call (#75)
 * or with the call and an empty final message (the host's "CLI backend returned an empty response"); gpt-5.5 did the
 * latter on OpenClaw 2026.12.1. Such a turn gets one follow-up prompt in the same turn. End to end without Cursor: the
 * real backend and MCP proxy, the fake `cursor-agent` scripted like the model (its MCP calls announced as Cursor shows
 * them: "openclaw: structured_output"), and a stand-in for the host's endpoint that offers `structured_output`. The core
 * learns of the call from the turn's tool events, never from the proxy (AD-12).
 */
describe("structured_output follow-up (#154)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "oac-structured-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const hosts: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.close()));
  });

  let counter = 0;
  async function startHost(structuredTool = true) {
    const host = await startStubMcpHost({ structuredTool });
    hosts.push(host);
    return host;
  }

  /** One turn of the real backend; the prompt steers the fake agent. What each prompt was, and the host's view. */
  async function turn(host: Awaited<ReturnType<typeof startStubMcpHost>>, prompt: string, env: Record<string, string> = {}) {
    const n = counter++;
    const settings = join(scratch, `settings-${n}.json`);
    writeFileSync(settings, JSON.stringify({ mcpServers: { openclaw: { type: "http", url: host.url, headers: { Authorization: "Bearer turn-token" } } } }));
    const log = join(scratch, `agent-${n}.jsonl`);
    const backend = buildCliBackend(cursorAdapter, { settings: {} });
    const prepared = await backend.prepareExecution!({ agentDir: join(scratch, `agent-${n}`) } as never);
    const records: Array<Record<string, any>> = [];
    for await (const record of prepared!.execute!({
      command: FAKE_CURSOR_AGENT,
      ...withHostMcp(["acp"], fakeEnv({ [MCP_CONFIG_TEST_KEY]: settings, FAKE_CURSOR_LOG: log, ...env })),
      cwd: scratch,
      prompt,
      modelId: "auto",
      systemPrompt: "",
      useResume: false,
      timeoutMs: 20_000,
      requestToolPermission: (async () => ({ behavior: "deny", message: "no" })) as never,
      requestUserInput: async () => ({ status: "cancelled", message: "no" }),
    } as never)) {
      records.push(record as Record<string, any>);
    }
    const parse = backend.parseJsonlEvent!;
    const events = records.map((record) => parse(JSON.stringify(record), {} as never) as { kind?: string; text?: string; name?: string; usage?: Record<string, unknown> } | null);
    const results = events.filter((event) => event?.kind === "result");
    const deltas = events.flatMap((event) => (event?.kind === "text" ? [event.text ?? ""] : [])).join("");
    const prompts = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { method?: string; params?: { prompt?: Array<{ text?: string }> } })
      .filter((entry) => entry.method === "session/prompt")
      .map((entry) => (entry.params?.prompt ?? []).map((block) => block.text ?? "").join("\n"));
    const toolStarts = events.flatMap((event) => (event?.kind === "toolStart" ? [event.name ?? ""] : []));
    return { results, deltas, prompts, toolStarts, structuredCalls: () => host.toolCalls().filter((call) => call.rpc?.params?.name === STUB_STRUCTURED_TOOL) };
  }

  const structuredCall = `[[mcp-call]]${JSON.stringify({ tool: STUB_STRUCTURED_TOOL, arguments: { result: { reply: "ok" } } })}[[announce]]`;

  it("sends no follow-up when the model calls structured_output and replies", async () => {
    const host = await startHost();
    const { results, prompts, structuredCalls, toolStarts } = await turn(host, structuredCall);
    expect(prompts).toHaveLength(1);
    expect(toolStarts).toEqual(["mcp__openclaw__structured_output"]);
    expect(prompts[0]!.endsWith(structuredOutputNote())).toBe(true);
    expect(structuredCalls()).toHaveLength(1);
    expect(results).toHaveLength(1);
    expect(results[0]!.text).toBe('{"status":"recorded"}');
  });

  it("asks once for the call when the turn answered in prose without it (#75 symptom), in the same turn", async () => {
    const host = await startHost();
    const { results, deltas, prompts, structuredCalls } = await turn(host, `say:ok[[then]]${structuredCall}[[quiet]][[/then]]`);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(structuredFollowUp(false, true));
    expect(prompts[1]).toMatch(/did not call the OpenClaw `structured_output` tool/);
    expect(structuredCalls()).toHaveLength(1);
    // One turn for the host: one result, carrying the reply the model gave.
    expect(results).toHaveLength(1);
    expect(results[0]!.text).toBe("ok");
    expect(deltas).toBe("ok");
  });

  it("asks once for the reply when the turn called structured_output and ended with an empty message (gpt-5.5, 2026.12.1)", async () => {
    const host = await startHost();
    const { results, deltas, prompts, structuredCalls } = await turn(host, `${structuredCall}[[quiet]][[then]]say:ok[[/then]]`);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(structuredFollowUp(true, false));
    expect(prompts[1]).toMatch(/final message was empty/);
    expect(structuredCalls()).toHaveLength(1);
    expect(results).toHaveLength(1);
    expect(results[0]!.text).toBe("ok");
    expect(deltas).toBe("ok");
  });

  it("asks for both when the turn has neither (a call of another OpenClaw tool does not count)", async () => {
    const host = await startHost();
    const { prompts, toolStarts } = await turn(host, `${structuredCall.replace(STUB_STRUCTURED_TOOL, "oac_echo")}[[quiet]]`);
    expect(toolStarts).toEqual(["mcp__openclaw__oac_echo"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(structuredFollowUp(false, false));
    expect(prompts[1]).toMatch(/Call it now.*Then also write that answer/s);
  });

  it("sends at most one follow-up: a model that ignores it gets the host's own failure", async () => {
    const host = await startHost();
    const { results, deltas, prompts, structuredCalls } = await turn(host, "say:ok");
    expect(prompts).toHaveLength(2);
    expect(structuredCalls()).toHaveLength(0);
    expect(results).toHaveLength(1);
    // The follow-up's reply (the fake's default answer) follows the prompt's in the one result, a paragraph apart, and
    // the text events say the same.
    expect(results[0]!.text).toMatch(/^ok\n\nHi from fake cursor/);
    expect(deltas).toBe(results[0]!.text);
  });

  it("sends no follow-up to a turn whose host tool list has no structured_output", async () => {
    const host = await startHost(false);
    const { results, prompts } = await turn(host, "say:ok");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.endsWith("say:ok")).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]!.text).toBe("ok");
  });

  it("reports the usage of both prompts on the turn's result, as a sum that is no context reading", async () => {
    const host = await startHost();
    const { results } = await turn(host, `${structuredCall}[[quiet]][[then]]say:ok[[/then]]`, { FAKE_CURSOR_USAGE: "1" });
    expect(results).toHaveLength(1);
    expect(results[0]!.usage).toMatchObject({ input: 6, output: 8, contextUsage: { state: "unavailable" } });
  });
});
