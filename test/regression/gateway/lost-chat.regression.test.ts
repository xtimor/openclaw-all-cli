import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ISOLATED_STATE_DIR, openclaw, openclawAsync } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayLog,
  readFakeLog,
  startRegressionGateway,
  type FakeCommand,
  type RegressionGateway,
} from "../harness.ts";

const PROFILE = "cursor-cli:manual";

// A Cursor chat lost while the Gateway was down (parity row P15), with a cursor-cli api_key profile, so the host builds
// its history prompt for the chat. Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: a lost Cursor chat (P15)", () => {
  let root: string | undefined;
  let fake: FakeCommand | undefined;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;
  let port = 0;
  let profileAdded = false;

  const start = async () => {
    gateway = await startRegressionGateway(port, { logFile: join(root!, `gateway-${Date.now()}.log`), onStarted: (stop) => (stopGateway = stop) });
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-lost-chat-"));
    mkdirSync(join(root, "store"));
    fake = fakeCommand(root, "cursor-agent", { FAKE_CURSOR_STORE: join(root, "store") });
    configure({ [CURSOR_COMMAND_KEY]: fake.command, "agents.defaults.model.primary": "cursor-cli/auto" });
    // The fake takes any key; the profile is what makes the host build its history prompt.
    const add = openclaw(["models", "auth", "paste-api-key", "--provider", "cursor-cli"], { input: "fake-key-for-the-profile\n" });
    expect(add.status, add.stdout + add.stderr).toBe(0);
    profileAdded = true;
    port = await freePort();
    await start();
  }, REGRESSION_TIMEOUT_MS);

  afterAll(async () => {
    await finishRegression({ stop: stopGateway, fakes: [fake], root });
    if (profileAdded) openclaw(["models", "auth", "logout", PROFILE, "--yes"]);
  }, 120_000);

  const turn = (key: string, message: string) =>
    openclawAsync(["agent", "--session-key", key, "--message", message, "--json"], { timeoutMs: 180_000, env: { OPENCLAW_GATEWAY_PORT: String(port) } });

  // Backlog bug 36 (no GitHub issue yet): the resume of a lost chat reached `session/load` after the run had registered
  // its live session with the host; the failed load closed the handle, the host revoked the run's MCP grant, and the
  // host's fresh retry (same run, with its history prompt) then failed with "CLI MCP client grant is no longer valid".
  // The plugin now fails such a resume as session_expired before it registers or starts anything. That the turn then
  // answers from the host's history needs the host's half too (its retry is refused on OpenClaw 2026.10.3 and
  // 2026.11.11: the binding clear compares a stale cached session entry); the live check
  // test/live/history-continuity.live.test.ts (c) asserts that outcome.
  it(
    "bug 36: a resume of a chat the CLI lost fails as session_expired before a CLI process starts, so the run's MCP grant stays usable",
    async () => {
      const id = randomUUID().slice(0, 8);
      const key = `agent:main:regression-lost-${id}`;
      const fact = `FACT-${id}`;
      const first = await turn(key, `say:ok-${id} remember ${fact}`);
      expect(first.status, first.stdout + first.stderr).toBe(0);
      // Lose the chat with no process holding it: Gateway down, then the chat goes from the fake's store and from the
      // agent home's chat store (where Cursor keeps one folder per chat).
      await stopGateway!();
      const store = join(root!, "store");
      const lost = readdirSync(store).filter((name) => readFileSync(join(store, name), "utf8").includes(fact));
      expect(lost).toHaveLength(1);
      const chatId = lost[0]!.replace(/\.json$/, "");
      rmSync(join(store, lost[0]!));
      rmSync(join(ISOLATED_STATE_DIR, "agents", "main", "agent", "openclaw-all-cli", "cursor-cli", "acp-sessions", chatId), { recursive: true, force: true });
      await start();

      const from = readFakeLog(fake!.log).length;
      const next = await turn(key, `say:next-${id}`);
      const methods = readFakeLog(fake!.log)
        .slice(from)
        .map((line) => `${line.pid} ${String(line.method ?? line.event)}`);
      const log = gatewayLog(gateway!);
      const hostLines = log
        .split("\n")
        .filter((line) => /session_expired|fresh retry|recovery retry|terminal failure|grant/i.test(line))
        .join("\n");
      const evidence = `next turn: exit ${next.status}\n${next.stdout.slice(0, 1_500)}\n${next.stderr.slice(0, 1_500)}\n--- fake after the restart: ${JSON.stringify(methods)}\n--- Gateway log:\n${hostLines}`;
      // The host classified the failure as a lost chat.
      expect(log, evidence).toMatch(/reason=session_expired/);
      // No CLI process loaded the lost chat: the plugin failed the resume before it registered the run or started one.
      expect(methods.filter((line) => line.endsWith("session/load")), evidence).toEqual([]);
      expect(log, evidence).not.toMatch(/CLI MCP client grant is no longer valid/);
      process.stderr.write(`bug 36 scenario: next turn exit ${next.status}; host retry ran: ${/cli session recovery retry/.test(log)}\n`);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
