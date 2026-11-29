import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openclaw, replyLines, waitFor } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayAgentTurn,
  gatewayLog,
  readFakeLog,
  startRegressionGateway,
  type FakeCommand,
  type RegressionGateway,
} from "../harness.ts";

// Gateway scenario for the past backend-registration bug (epic-regression-gate ticket 3): what a Gateway start with
// the packed plugin registers. Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: the cursor-cli backend registration", () => {
  let root: string | undefined;
  let fake: FakeCommand | undefined;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-backend-"));
    fake = fakeCommand(root, "cursor-agent");
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": "cursor-cli/auto" });
    gateway = await startRegressionGateway(await freePort(), { logFile: join(root, "gateway.log"), onStarted: (stop) => (stopGateway = stop) });
  }, REGRESSION_TIMEOUT_MS);

  afterAll(() => finishRegression({ stop: stopGateway, fakes: [fake], root }), 120_000);

  // #14: the Gateway logged `cli backend already registered: cursor-cli (...)` as an error of this plugin (the older
  // cursor-cli plugin held the ID). The fix documented the clash and pinned one registration.
  it(
    "#14: a Gateway start registers the cursor-cli backend once, with no `already registered` error",
    async () => {
      // First a turn on the backend through this Gateway, so the log read below is one in which the plugin loaded
      // and the Gateway ran its cursor-cli backend (an absence in any other log would prove nothing).
      const id = randomUUID().slice(0, 8);
      const turn = await gatewayAgentTurn(gateway!.port, `regression-backend-${id}`, `say:backend${id}`);
      const turnOutput = `exit ${turn.status}\n--- stdout\n${turn.stdout}\n--- stderr\n${turn.stderr}`;
      expect(turn.status, turnOutput).toBe(0);
      expect(replyLines(turn.stdout), turnOutput).toEqual([`backend${id}`]);
      const started = (text: string) => text.split("\n").filter((line) => line.includes("cli live session start"));
      await waitFor(() => started(gatewayLog(gateway!)).length > 0, 10_000, 250);
      const log = gatewayLog(gateway!);
      const pluginLines = log.split("\n").filter((line) => line.includes("[plugins]") || /already registered/i.test(line));
      const logEvidence = `Gateway log, plugin lines:\n${pluginLines.join("\n") || "(none)"}\n--- cli live session lines:\n${started(log).join("\n") || "(none)"}`;
      expect(started(log), `the Gateway log shows no cursor-cli session for the turn\n${logEvidence}`).not.toEqual([]);
      expect(log, logEvidence).not.toMatch(/already registered/i);

      const inspected = openclaw(["plugins", "inspect", "openclaw-all-cli", "--runtime", "--json"], { timeoutMs: 120_000 });
      const output = `exit ${inspected.status}\n--- stdout\n${inspected.stdout.slice(0, 6_000)}\n--- stderr\n${inspected.stderr.slice(0, 2_000)}`;
      expect(inspected.status, output).toBe(0);
      const report = JSON.parse(inspected.stdout.slice(inspected.stdout.indexOf("{"))) as {
        plugin?: { cliBackendIds?: string[] };
        capabilities?: Array<{ kind?: string; ids?: string[] }>;
        diagnostics?: Array<{ level?: string; message?: string }>;
      };
      const evidence = `${logEvidence}\n--- plugins inspect: cliBackendIds ${JSON.stringify(report.plugin?.cliBackendIds)}, capabilities ${JSON.stringify(report.capabilities)}, diagnostics ${JSON.stringify(report.diagnostics)}`;
      expect(report.plugin?.cliBackendIds, evidence).toEqual(["cursor-cli"]);
      const backends = (report.capabilities ?? []).filter((capability) => capability.kind === "cli-backend").flatMap((capability) => capability.ids ?? []);
      expect(backends, evidence).toEqual(["cursor-cli"]);
      expect((report.diagnostics ?? []).filter((diagnostic) => /already registered/i.test(diagnostic.message ?? "")), evidence).toEqual([]);
      expect((report.diagnostics ?? []).filter((diagnostic) => diagnostic.level === "error"), evidence).toEqual([]);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // Bug 37 (#110; #51, openclaw/openclaw#172969): OpenClaw warns `cli backend "cursor-cli" is missing modelProvider;
  // provider-to-runtime binding will be skipped` for a CLI backend that names no canonical model provider: from 2026.10.9
  // on in `plugins inspect --runtime` (and `plugins doctor`), on 2026.11 also in the Gateway log. 2026.10.3 never warns.
  // The backend names its own provider (`cursor-cli/<model>`) on OpenClaw 2026.11.10 and later, where the host keeps that
  // self binding out of its runtime alias list (before, it hid the models from the model picker: test/host-contract.test.ts).
  // On 2026.11.11 the old build is red here; on 2026.10.3 the scenario is green before and after.
  it(
    "bug 37: the Gateway and plugins inspect --runtime show no missing-modelProvider warning, and a chat's second turn stays in its chat",
    async () => {
      // A turn first, so the log read below is one in which the Gateway loaded and ran the backend.
      const id = randomUUID().slice(0, 8);
      const key = `regression-model-provider-${id}`;
      const from = readFakeLog(fake!.log).length;
      const turn = await gatewayAgentTurn(gateway!.port, key, `say:provider${id}`);
      const turnOutput = `exit ${turn.status}\n--- stdout\n${turn.stdout}\n--- stderr\n${turn.stderr}`;
      expect(turn.status, turnOutput).toBe(0);
      expect(replyLines(turn.stdout), turnOutput).toEqual([`provider${id}`]);
      // The field also gives the host a provider-to-runtime binding: the chat's next turn must still go to the same
      // Cursor chat (a reused process or a resume of it, never a new chat).
      const again = await gatewayAgentTurn(gateway!.port, key, `say:again${id}`);
      const againOutput = `exit ${again.status}\n--- stdout\n${again.stdout}\n--- stderr\n${again.stderr}`;
      expect(again.status, againOutput).toBe(0);
      expect(replyLines(again.stdout), againOutput).toEqual([`again${id}`]);
      const requests = readFakeLog(fake!.log).slice(from);
      const promptedIn = (text: string) =>
        requests
          .filter((line) => line.method === "session/prompt" && JSON.stringify(line.params).includes(text))
          .map((line) => (line.params as { sessionId?: string }).sessionId);
      const chats = { first: promptedIn(`say:provider${id}`), second: promptedIn(`say:again${id}`) };
      const chatEvidence = `${JSON.stringify(chats)}\n--- fake: ${JSON.stringify(requests.map((line) => `${line.pid} ${String(line.method ?? line.event)}`))}`;
      expect(chats.first, chatEvidence).toHaveLength(1);
      expect(chats.second, chatEvidence).toEqual(chats.first);
      expect(requests.filter((line) => line.method === "session/new"), chatEvidence).toHaveLength(1);

      const inspected = openclaw(["plugins", "inspect", "openclaw-all-cli", "--runtime", "--json"], { timeoutMs: 120_000 });
      const inspectOutput = `exit ${inspected.status}\n--- stdout\n${inspected.stdout.slice(0, 6_000)}\n--- stderr\n${inspected.stderr.slice(0, 2_000)}`;
      // The check below reads this output, so it must be a real report.
      expect(inspected.status, inspectOutput).toBe(0);
      const report = JSON.parse(inspected.stdout.slice(inspected.stdout.indexOf("{"))) as {
        plugin?: { cliBackendIds?: string[] };
        diagnostics?: Array<{ level?: string; message?: string }>;
      };
      expect(report.plugin?.cliBackendIds, inspectOutput).toEqual(["cursor-cli"]);
      const log = `${gatewayLog(gateway!)}\n--- plugins inspect\n${inspected.stdout}\n${inspected.stderr}`;
      const warnings = log.split("\n").filter((line) => /missing modelProvider/.test(line));
      expect(warnings, warnings.join("\n")).toEqual([]);
      expect((report.diagnostics ?? []).filter((diagnostic) => /modelProvider/.test(diagnostic.message ?? "")), inspectOutput).toEqual([]);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
