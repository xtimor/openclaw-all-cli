import { expect, it } from "vitest";
import { replyLines } from "../../live/harness.ts";
import {
  REGRESSION_TIMEOUT_MS,
  chatPids,
  describeRegression,
  explicitKey,
  gatewayAgentTurn,
  gatewayCall,
  linesOf,
  promptText,
  runOutput,
  shortId,
  useRegressionGateway,
} from "../harness.ts";
import { FALLING_TURNS, SUMMED_TURNS, USAGE_MODEL, USAGE_MODEL_ROW, USAGE_WINDOW, sessionReading } from "../usage-turns.ts";

/**
 * A Cursor listing shaped like the one in bugs #12 and #46 (cursor-agent 2026.10.16 / 2026.10.22 `session/new`): rows
 * with their own `context=` value, a row whose family has a known window but no value, rows with no known window,
 * and Opus 5.5 as the 300k row ACP reports. Real Cursor lists no `context=1m` row over ACP and refuses every 1M ID it
 * did not list; the listing here also has one `context=1m` variant (the matrix row of ticket 4.3), listed after the
 * 300k row, so the scenario shows what #46 settled for a 1M row the ACP does list: its own model with its own
 * 1,000,000 window, the 300k row keeping its name and window, and no 1M row the listing did not have.
 */
const MODELS = [
  { modelId: "default[]", name: "Auto" },
  USAGE_MODEL_ROW,
  { modelId: "claude-opus-5-5[context=300k,effort=medium,fast=false]", name: "Opus 5.5" },
  { modelId: "claude-opus-5[effort=high]", name: "Opus 5" },
  { modelId: "fake-mini[context=200k]", name: "fake-mini" },
  { modelId: "composer-2.5[fast=true]", name: "Composer 2.5" },
  { modelId: "claude-opus-5-5[context=1m,effort=medium,fast=false]", name: "Opus 5.5" },
];
/** The listed 1M variant's name: the bare name stays with the first Opus 5.5 row, so this one takes its values. */
const LISTED_1M = "claude-opus-5-5-1m-medium-false";
/** The windows the plugin must publish for those rows (own value, else the family's); the rest have none. */
const WINDOWS: Record<string, number> = {
  [USAGE_MODEL]: USAGE_WINDOW,
  "claude-opus-5-5": 300_000,
  "claude-opus-5": 300_000,
  "fake-mini": 200_000,
  [LISTED_1M]: 1_000_000,
};

// Gateway scenarios for past context-window and context-usage bugs (epic-regression-gate ticket 3): the windows the
// Gateway's catalog publishes per cursor-cli model, and the context reading it keeps for a session over turns. One
// Gateway for the file, the packed plugin, fake-cursor-agent as the CLI with the listing above.
// Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: context windows and the context reading", () => {
  const file = useRegressionGateway("context", { fakeEnv: { FAKE_CURSOR_MODELS: JSON.stringify(MODELS) }, model: USAGE_MODEL });

  // #12: every cursor-cli row was published with no window, so OpenClaw showed and budgeted 128k for all of them.
  // #46: a 1M row the ACP did not list is one it refuses (`Invalid model value`), so the plugin builds none; a 1M
  // row the ACP lists is its own model with its own window.
  it(
    "#12/#46: the Gateway's catalog gives each cursor-cli row its own context window and offers no 1M row the ACP did not list",
    async (ctx) => {
      // OpenClaw 2026.11.10 offline lists no model at all (its catalog comes from catalog.openclaw.ai), so the
      // windows cannot be read through the Gateway there; startRegressionGateway reports that as `empty`.
      if (file.gateway.catalog === "empty") ctx.skip(`OpenClaw ${process.env.OPENCLAW_VERSION} lists no model offline: models.list is empty for every provider`);
      const listed = gatewayCall(file.gateway.port, "models.list", {});
      const rows = ((listed?.models ?? []) as Array<{ id?: string; provider?: string; contextWindow?: number }>).filter((row) => row.provider === "cursor-cli");
      const evidence = `cursor-cli rows:\n${rows.map((row) => `${row.id}: ${row.contextWindow}`).join("\n")}`;
      const windowOf = Object.fromEntries(rows.map((row) => [row.id, row.contextWindow]));
      expect(Object.keys(windowOf).sort(), evidence).toEqual(["auto", "claude-opus-5", "claude-opus-5-5", "composer-2.5", "fake-mini", "grok-4.7", LISTED_1M].sort());
      for (const [id, window] of Object.entries(WINDOWS)) expect(windowOf[id], `${id}\n${evidence}`).toBe(window);
      // The rows the Gateway returned, not the expectation above, carry more than one window.
      const published = new Set(rows.map((row) => row.contextWindow).filter((window) => typeof window === "number"));
      expect(published.size, evidence).toBeGreaterThan(1);
      // No row the ACP refuses: the only row with a 1M window or a 1M name is the one the listing had.
      const oneM = rows.filter((row) => (row.contextWindow ?? 0) >= 1_000_000 || /1m/i.test(row.id ?? "")).map((row) => row.id);
      expect(oneM, evidence).toEqual([LISTED_1M]);
    },
    REGRESSION_TIMEOUT_MS,
  );

  /**
   * Runs the turns on one fresh session, each answering with its own ACP usage, and returns the session's context
   * reading after each turn (with the evidence: the usage sent, the row, the CLI output).
   */
  const runUsageTurns = async (name: string, usages: Array<Record<string, number>>) => {
    const tag = shortId();
    const sessionId = `regression-${name}-${tag}`;
    const key = explicitKey(sessionId);
    const readings: Array<number | undefined> = [];
    const notes: string[] = [];
    const logFrom = file.fakeLines().length;
    for (const [index, usage] of usages.entries()) {
      const reply = `${name}${tag}t${index}`;
      const run = await gatewayAgentTurn(file.gateway.port, sessionId, `[[usage:${JSON.stringify(usage)}]] say:${reply}`);
      const output = runOutput(run);
      expect(run.status, output).toBe(0);
      expect(replyLines(run.stdout), output).toEqual([reply]);
      const { reading, fields } = sessionReading(file.gateway.port, key);
      readings.push(reading);
      notes.push(`turn ${index + 1}: usage ${JSON.stringify(usage)} -> session ${JSON.stringify(fields)}`);
    }
    // The model each turn ran on: the last model switch the turn's Cursor chat got before its prompt.
    const lines = file.fakeLines().slice(logFrom);
    const models = usages.map((_, index) => {
      const marker = `say:${name}${tag}t${index}`;
      const pids = chatPids(lines, marker);
      const own = pids.length === 1 ? linesOf(lines, pids[0]!) : [];
      const at = own.findIndex((line) => line.method === "session/prompt" && promptText(line).includes(marker));
      const chat = own[at]?.params?.sessionId;
      const switches = own
        .slice(0, Math.max(at, 0))
        .filter((line) => line.params?.sessionId === chat)
        .flatMap((line) =>
          line.method === "session/set_model" ? [line.params.modelId] : line.method === "session/set_config_option" && line.params.configId === "model" ? [line.params.value] : [],
        );
      return pids.length === 1 ? switches.at(-1) : `(${pids.length} processes got this prompt: ${pids.join(",")})`;
    });
    notes.push(`model of each turn's chat: ${JSON.stringify(models)}`);
    return { readings, models, evidence: notes.join("\n") };
  };

  /** Every turn ran on the model whose window the readings are held to. */
  const expectUsageModel = (models: unknown[], evidence: string) =>
    expect(models, `the turns ran on another model than ${USAGE_MODEL_ROW.modelId}\n${evidence}`).toEqual(models.map(() => USAGE_MODEL_ROW.modelId));

  /** Every reading is within the window, and no reading is below an earlier one. */
  const expectBoundedAndRising = (readings: Array<number | undefined>, evidence: string) => {
    expect(readings[0], `the first, plain turn gives a reading\n${evidence}`).toBeTypeOf("number");
    let high = 0;
    for (const [index, reading] of readings.entries()) {
      if (reading === undefined) continue;
      expect(reading, `turn ${index + 1} reads above the ${USAGE_WINDOW} window\n${evidence}`).toBeLessThanOrEqual(USAGE_WINDOW);
      expect(reading, `turn ${index + 1} reads lower than an earlier turn\n${evidence}`).toBeGreaterThanOrEqual(high);
      high = reading;
    }
  };

  // #40: a tool-heavy Cursor turn reports usage summed over every model request (the cached prompt counted once per
  // request), and OpenClaw read that sum as the context size: the tile showed 5.6M of a 256k window.
  it(
    "#40: a tool-heavy turn's summed usage never reads as a context above the model's window",
    async () => {
      const { readings, models, evidence } = await runUsageTurns("summed", SUMMED_TURNS);
      expectUsageModel(models, evidence);
      expectBoundedAndRising(readings, evidence);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #97 (incomplete fix of #40): a turn with fewer requests than the one before reports a smaller sum, and the tile
  // went down although the conversation only grew.
  it(
    "#97: the context reading does not go down when a plain turn follows a tool-heavy one",
    async () => {
      const { readings, models, evidence } = await runUsageTurns("falling", FALLING_TURNS);
      expectUsageModel(models, evidence);
      expectBoundedAndRising(readings, evidence);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
