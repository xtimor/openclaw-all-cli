import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openclaw, openclawAsync } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  cursorHome,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayLog,
  listingPids,
  readFakeLog,
  shortId,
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

  // Bug 36 (#109): the resume of a lost chat reached `session/load` after the run had registered its live session with
  // the host; the failed load closed the handle, the host revoked the run's MCP grant, and the host's fresh retry (same
  // run, with its history prompt) then failed with "CLI MCP client grant is no longer valid". The plugin now fails such
  // a resume as session_expired before the ACP process starts and before the run registers with the host. That the turn
  // then answers from the host's history needs the host's half too (its retry never runs on OpenClaw 2026.10.3 and
  // 2026.11.11: the binding clear compares a stale cached session entry); the live check
  // test/live/history-continuity.live.test.ts (c) asserts that outcome. What this scenario can tell apart on these hosts
  // is what happens before the host's retry: no ACP process for the lost chat and no live session registered for it.
  it(
    "bug 36: a resume of a chat the CLI lost fails as session_expired with no ACP process, no session/load, and no live session registered with the host",
    async () => {
      const id = shortId();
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
      rmSync(join(cursorHome(), "acp-sessions", chatId), { recursive: true, force: true });
      await start();

      const from = readFakeLog(fake!.log).length;
      const next = await turn(key, `say:next-${id}`);
      // The Gateway's model listings (OpenClaw 2026.11 runs the provider catalog) are not processes for the chat: each
      // opens its throwaway session in the Gateway's temp dir, a chat in its workspace (`listingPids`).
      const after = readFakeLog(fake!.log).slice(from);
      const listings = listingPids(after);
      const methods = after
        .filter((line) => line.pid === undefined || !listings.has(line.pid))
        .map((line) => `${line.pid} ${String(line.method ?? line.event)}`);
      const log = gatewayLog(gateway!);
      const hostLines = log
        .split("\n")
        .filter((line) => /session_expired|fresh retry|recovery retry|terminal failure|grant|live session start/i.test(line))
        .join("\n");
      const evidence = `next turn: exit ${next.status}\n${next.stdout.slice(0, 1_500)}\n${next.stderr.slice(0, 1_500)}\n--- fake after the restart: ${JSON.stringify(methods)}\n--- Gateway log:\n${hostLines}`;
      // The host classified the failure as a lost chat.
      expect(log, evidence).toMatch(/reason=session_expired/);
      // A host whose fresh retry runs (a later OpenClaw) may start one new chat for it: with `session/new`, never a load.
      const retried = /cli session recovery retry/.test(log);
      // No CLI process loaded the lost chat, and none started for it: the plugin failed the resume before it opened the
      // ACP process (the old build started one, sent `initialize`, then `session/load`).
      expect(methods.filter((line) => line.endsWith("session/load")), evidence).toEqual([]);
      const spawned = methods.filter((line) => line.endsWith(" initialize")).map((line) => line.split(" ")[0]);
      expect(spawned.length, evidence).toBe(retried ? 1 : 0);
      // The one process the host's retry may start opens a new chat.
      for (const pid of spawned) expect(methods, evidence).toContain(`${pid} session/new`);
      // Nothing registered with the host for the lost chat: the host logs `cli live session start` at each registration
      // (the old build registered the run, then failed the load and closed it).
      const starts = log.split("\n").filter((line) => line.includes("cli live session start: provider=cursor-cli"));
      expect(starts.length, evidence).toBe(retried ? 1 : 0);
      expect(log, evidence).not.toMatch(/CLI MCP client grant is no longer valid/);
      process.stderr.write(`bug 36 scenario: next turn exit ${next.status}; host retry ran: ${retried}\n`);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
