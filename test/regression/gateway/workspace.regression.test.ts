import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ISOLATED_STATE_DIR, replyLines } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayAgentTurn,
  readFakeLog,
  startRegressionGateway,
  type FakeCommand,
  type RegressionGateway,
} from "../harness.ts";

// What a turn leaves in the agent's workspace (AD-7: the plugin writes nothing there). The fake writes a log into its
// temp dir on every run, as cursor-agent 2026.11.11 does (`cursor-agent-logs-<uid>/`). Run with `scripts/regression.sh gateway`.
describeRegression("Gateway scenarios: a turn writes nothing into the agent's workspace (AD-7)", () => {
  let root: string | undefined;
  let gatewayTmp: string | undefined;
  let fake: FakeCommand | undefined;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-workspace-"));
    mkdirSync(join(root, "store"));
    // The Gateway's own temp dir, so the test can tell it from the one OpenClaw sets for a run.
    gatewayTmp = join(root, "gateway-tmp");
    mkdirSync(gatewayTmp);
    fake = fakeCommand(root, "cursor-agent", { FAKE_CURSOR_STORE: join(root, "store"), FAKE_CURSOR_TMP_LOGS: "1" });
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": "cursor-cli/auto" });
    gateway = await startRegressionGateway(await freePort(), {
      logFile: join(root, "gateway.log"),
      env: { TMPDIR: gatewayTmp },
      onStarted: (stop) => (stopGateway = stop),
    });
  }, REGRESSION_TIMEOUT_MS);

  afterAll(() => finishRegression({ stop: stopGateway, fakes: [fake], root }), 120_000);

  /** Every path under `dir`, relative to it, with a trailing `/` for a folder. */
  const listing = (dir: string): string[] =>
    existsSync(dir)
      ? readdirSync(dir, { recursive: true, withFileTypes: true })
          .map((entry) => `${relative(dir, join(entry.parentPath, entry.name))}${entry.isDirectory() ? "/" : ""}`)
          .sort()
      : [];
  const within = (path: string, dir: string) => {
    const rel = relative(dir, path);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };

  // Backlog bug 34 (no GitHub issue yet): OpenClaw 2026.11 points a run's TMPDIR, TMP, and TEMP at
  // `<workspace>/.openclaw/tmp` (`prepareAgentExecScratch`), and cursor-agent wrote `cursor-agent-logs-*` there. The host
  // itself makes the empty `.openclaw/tmp` folder; nothing the CLI writes may be in it. On 2026.10.x the host sets no
  // temp dir, so the scenario is green before and after the fix there.
  it(
    "bug 34: the CLI's runs log into the Gateway's temp dir, and the workspace gains nothing but OpenClaw's own empty run scratch",
    async () => {
      const id = randomUUID().slice(0, 8);
      const workspace = join(ISOLATED_STATE_DIR, "workspace");
      const before = listing(workspace);
      const logFrom = readFakeLog(fake!.log).length;
      const turn = await gatewayAgentTurn(gateway!.port, `regression-workspace-${id}`, `say:ws${id}`);
      const output = `exit ${turn.status}\n--- stdout\n${turn.stdout}\n--- stderr\n${turn.stderr}`;
      expect(turn.status, output).toBe(0);
      expect(replyLines(turn.stdout), output).toEqual([`ws${id}`]);
      expect(existsSync(workspace), `no workspace at ${workspace}`).toBe(true);

      // Every run of the turn (the version check, the ACP process) wrote its log, and into the Gateway's temp dir.
      const logs = readFakeLog(fake!.log)
        .slice(logFrom)
        .filter((line) => line.event === "tmp-log")
        .map((line) => String(line.dir));
      const evidence = `CLI log dirs: ${JSON.stringify(logs)}\nworkspace before: ${JSON.stringify(before)}\nafter: ${JSON.stringify(listing(workspace))}`;
      expect(logs.length, evidence).toBeGreaterThan(0);
      const realWorkspace = realpathSync(workspace);
      for (const dir of logs) {
        expect(within(realpathSync(dir), realWorkspace), evidence).toBe(false);
        expect(within(realpathSync(dir), realpathSync(gatewayTmp!)), evidence).toBe(true);
      }
      const added = listing(workspace).filter((path) => !before.includes(path));
      expect(
        added.filter((path) => path !== ".openclaw/" && path !== ".openclaw/tmp/"),
        evidence,
      ).toEqual([]);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
