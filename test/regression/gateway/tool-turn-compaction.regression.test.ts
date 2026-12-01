import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openclawAsync, replyLines } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  runOutput,
  shortId,
  type FakeCommand,
} from "../harness.ts";

/**
 * A tool turn's usage as Cursor reports it: one sum over the turn's requests, with the cached prompt counted once per
 * request. Its reading (250k) is above the 200k context the host keeps for a `--local` session of `cursor-cli/auto`, though
 * no single request came near it, and below the plugin's ceiling for auto (the largest listed window).
 */
const SUMMED_TOOL_TURN = { inputTokens: 20_000, cachedReadTokens: 230_000, outputTokens: 500, totalTokens: 250_500 };

// A tool turn of an embedded (`--local`) agent run, as the live tier runs them (issue #133, live images (a)). No Gateway
// runs here: OpenClaw 2026.11 refuses `agent --local` on a state a Gateway owns. Run with
// `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Local turns: a tool turn's summed usage (P14)", () => {
  let root: string | undefined;
  let fake: FakeCommand | undefined;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-tool-turn-"));
    fake = fakeCommand(root, "cursor-agent");
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": "cursor-cli/auto" });
  }, REGRESSION_TIMEOUT_MS);

  afterAll(async () => {
    await finishRegression({ fakes: [fake], root });
  }, 120_000);

  it(
    "#133: a local tool turn whose summed usage passes the session's context does not fail on OpenClaw's compaction",
    async () => {
      const reply = `tool-turn-${shortId()}`;
      const run = await openclawAsync(
        ["agent", "--local", "--session-id", `regression-tool-turn-${shortId()}`, "--message", `[[read-file]] [[usage:${JSON.stringify(SUMMED_TOOL_TURN)}]] say:${reply}`, "--timeout", "120"],
        { timeoutMs: 180_000 },
      );
      // The sum read as the session's context made the host compact it after the turn (`cli_budget`). The compaction cannot
      // run for cursor-cli here ("Unknown model" live, "No API key" on this state), and with a reading above the context
      // window that failed the turn.
      const output = runOutput(run);
      expect(run.status, output).toBe(0);
      expect(replyLines(run.stdout), output).toEqual([reply]);
      // No compaction failure is reported, as an error or as the host's diagnostic line.
      expect(output).not.toContain("CLI transcript compaction failed");
      expect(output).not.toMatch(/\[compaction-diag\][^\n]*outcome=failed/);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
