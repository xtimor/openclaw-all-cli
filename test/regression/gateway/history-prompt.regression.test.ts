import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openclaw, openclawAsync } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  effectiveToolIds,
  explicitKey,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayLog,
  listingPids,
  openclawVersion,
  promptText,
  readFakeLog,
  shortId,
  startRegressionGateway,
  waitEffectiveTools,
  type FakeCommand,
  type RegressionGateway,
} from "../harness.ts";
import { sessionReading } from "../usage-turns.ts";

const PROFILE = "cursor-cli:manual";
/** The first line of the host's history prompt (`buildCliSessionHistoryPrompt`). */
const HISTORY_OPENER = "Continue this conversation using the OpenClaw transcript below as prior session history.";
/**
 * A tool turn's usage as Cursor reports it: one sum over the turn's requests, with the cached prompt counted once per
 * request. Its reading (120k) passes the host's compaction budget for `cursor-cli/auto` (window 128k, the host default
 * for a catalog row without one), though no single request came near it.
 */
const SUMMED_TOOL_TURN = { inputTokens: 20_000, cachedReadTokens: 100_000, outputTokens: 500, totalTokens: 120_500 };

// A tool list change after a tool turn, with a cursor-cli api_key profile, through a Gateway (issue #132, live
// history-continuity (b2)). Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: the host's history prompt after a tool turn (P15)", () => {
  let root: string | undefined;
  let fake: FakeCommand | undefined;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;
  let port = 0;
  let profileAdded = false;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-history-"));
    mkdirSync(join(root, "store"));
    fake = fakeCommand(root, "cursor-agent", { FAKE_CURSOR_STORE: join(root, "store") });
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": "cursor-cli/auto" });
    port = await freePort();
    // The catalog must list cursor-cli/auto before turn 1: without the row, OpenClaw 2026.11's compaction fails with
    // "Unknown model" and keeps the chat, so the test would pass whatever the plugin reports.
    gateway = await startRegressionGateway(port, {
      logFile: join(root, "gateway.log"),
      requireCatalog: true,
      onStarted: (stop) => (stopGateway = stop),
    });
    // The fake takes any key; the profile is what makes the host build its history prompt, as in the live tier.
    const add = openclaw(["models", "auth", "paste-api-key", "--provider", "cursor-cli"], { input: "fake-key-for-the-profile\n" });
    expect(add.status, add.stdout + add.stderr).toBe(0);
    profileAdded = true;
  }, REGRESSION_TIMEOUT_MS);

  afterAll(async () => {
    openclaw(["config", "unset", "tools.deny"]);
    await finishRegression({ stop: stopGateway, fakes: [fake], root });
    if (profileAdded) openclaw(["models", "auth", "logout", PROFILE, "--yes"]);
  }, 120_000);

  const turn = (id: string, message: string) =>
    openclawAsync(["agent", "--session-id", id, "--message", message, "--json"], { timeoutMs: 180_000, env: { OPENCLAW_GATEWAY_PORT: String(port) } });

  it(
    "#132: after a tool turn with a summed usage, a tool list change on OpenClaw 2026.11 starts a new chat that gets the host's history prompt",
    async (ctx) => {
      const [year, month] = openclawVersion();
      if (year === 2026 && month < 11) ctx.skip("OpenClaw 2026.10 keeps the chat on a tool list change");
      const id = `regression-history-${shortId()}`;
      const fact = `FACT-${shortId()}`;
      // A plain first turn: OpenClaw compacts after a turn only when the session already holds a context window
      // (`contextTokens`), which a fresh Gateway may not have resolved by the session's first turn.
      const opening = await turn(id, "say:hello");
      expect(opening.status, opening.stdout + opening.stderr).toBe(0);
      const session = sessionReading(port, explicitKey(id));
      expect(session.row?.contextTokens, `the host keeps no context window for the session: ${JSON.stringify(session.fields)}`).toBeTypeOf("number");
      const first = await turn(id, `[[read-file]] [[usage:${JSON.stringify(SUMMED_TOOL_TURN)}]] say:ok remember ${fact}`);
      expect(first.status, first.stdout + first.stderr).toBe(0);
      // The tool turn's sum is no context size: the host keeps no reading from it, the number its compaction compares
      // with the budget. (Whether the host then compacts also depends on its own state; the checks below need it not to.)
      const afterTool = sessionReading(port, explicitKey(id));
      expect(afterTool.reading, `the host read the tool turn's sum as the context size: ${JSON.stringify(afterTool.fields)}`).toBeUndefined();
      const logFrom = gatewayLog(gateway!).length;
      const from = readFakeLog(fake!.log).length;
      // The tool list change reaches the next turn only once the Gateway applied it (issue #136): the session lists
      // `agents_list` before, so the wait waits for the deny itself.
      const listsAgents = (ids: string[]) => ids.includes("agents_list");
      const before = effectiveToolIds(port, explicitKey(id));
      expect(listsAgents(before.ids), before.error ?? before.ids.join(", ")).toBe(true);
      expect(openclaw(["config", "set", "tools.deny", '["agents_list"]', "--strict-json"]).status).toBe(0);
      const denied = await waitEffectiveTools(port, explicitKey(id), (ids) => !listsAgents(ids));
      expect(denied.held, denied.error ?? `the Gateway still offers agents_list: ${denied.ids.join(", ")}`).toBe(true);
      const next = await turn(id, "say:next");
      expect(next.status, next.stdout + next.stderr).toBe(0);
      const after = readFakeLog(fake!.log).slice(from);
      const listings = listingPids(after);
      const chatLines = after.filter((line) => line.pid === undefined || !listings.has(line.pid));
      const prompts = chatLines.filter((line) => line.method === "session/prompt").map(promptText);
      const log = gatewayLog(gateway!);
      const hostLines = log
        .split("\n")
        .filter((line) => /cli session|history|auth boundary|compaction/i.test(line))
        .join("\n");
      const evidence = `methods: ${JSON.stringify(chatLines.map((line) => line.method ?? line.event))}\n--- host:\n${hostLines}\n--- last prompt:\n${prompts.at(-1)?.slice(0, 600)}`;
      // The tool turn's sum must not read as the chat's context size: the host would compact the session after
      // turn 1 and drop its Cursor chat, so turn 2 would see no binding to reset and no history it may send.
      expect(log.slice(logFrom), evidence).toMatch(/cli session reset: provider=cursor-cli reason=prompt-tools/);
      expect(chatLines.map((line) => line.method), evidence).toContain("session/new");
      expect(prompts.at(-1), evidence).toContain(HISTORY_OPENER);
      expect(prompts.at(-1), evidence).toContain(fact);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
