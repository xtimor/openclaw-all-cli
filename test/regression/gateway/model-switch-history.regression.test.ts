import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { continuityNoteFor } from "../../../src/core/backend.ts";
import { REPLAYS_SWITCH_HISTORY_FROM, openclaw, openclawAsync, startMockApi, versionAtLeast, type MockApi } from "../../live/harness.ts";
import {
  CURSOR_COMMAND_KEY,
  REGRESSION_TIMEOUT_MS,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayLog,
  listingPids,
  openclawVersion,
  openclawVersionText,
  promptText,
  readFakeLog,
  shortId,
  startRegressionGateway,
  type FakeCommand,
  type RegressionGateway,
} from "../harness.ts";

const PROFILE = "cursor-cli:manual";
/** The first line of the host's history prompt (`buildCliSessionHistoryPrompt`). */
const HISTORY_OPENER = "Continue this conversation using the OpenClaw transcript below as prior session history.";

// A switch from an API model to cursor-cli in one OpenClaw session (parity row P15; issues #144, #146; live
// history-continuity (a) and (b)), without and then with a cursor-cli api_key profile. Run with
// `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: the history a cursor-cli turn gets after an API turn (P15)", () => {
  let root: string | undefined;
  let fake: FakeCommand | undefined;
  let mock: MockApi | undefined;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;
  let port = 0;
  let profileAdded = false;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "oac-regression-switch-"));
    mkdirSync(join(root, "store"));
    fake = fakeCommand(root, "cursor-agent", { FAKE_CURSOR_STORE: join(root, "store") });
    mock = await startMockApi(join(root, "mock-requests.jsonl"));
    configure({
      [CURSOR_COMMAND_KEY]: fake.command,
      "agents.defaults.model.primary": "cursor-cli/auto",
      "models.providers.mockapi": { baseUrl: `http://127.0.0.1:${mock.port}/v1`, api: "openai-completions", apiKey: "sk-mock", models: [{ id: "echo", name: "echo" }] },
    });
    port = await freePort();
    gateway = await startRegressionGateway(port, { logFile: join(root, "gateway.log"), onStarted: (stop) => (stopGateway = stop) });
  }, REGRESSION_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await finishRegression({ stop: stopGateway, fakes: [fake], root });
    } finally {
      await mock?.stop();
      openclaw(["config", "unset", "models.providers.mockapi"]);
      if (profileAdded) openclaw(["models", "auth", "logout", PROFILE, "--yes"]);
    }
  }, 120_000);

  const turn = (id: string, model: string, message: string) =>
    openclawAsync(["agent", "--model", model, "--session-id", id, "--message", message, "--json"], {
      timeoutMs: 180_000,
      env: { OPENCLAW_GATEWAY_PORT: String(port) },
    });

  /** Whether the OpenClaw under test replays the history across the switch (read in a test: a skipped file never asks). */
  const replays = (): boolean => versionAtLeast(openclawVersion(), REPLAYS_SWITCH_HISTORY_FROM);

  /** An API turn tells the session a fact; the next turn, on cursor-cli, opens a Cursor chat. Its first prompt and the host's log. */
  async function switchTurn(label: string) {
    const id = `regression-switch-${label}-${shortId()}`;
    const fact = `FACT-${shortId()}`;
    const api = await turn(id, "mockapi/echo", `Remember this: the code word is ${fact}.`);
    expect(api.status, api.stdout + api.stderr).toBe(0);
    const logFrom = gatewayLog(gateway!).length;
    const from = readFakeLog(fake!.log).length;
    const cursor = await turn(id, "cursor-cli/auto", "say:ok");
    expect(cursor.status, cursor.stdout + cursor.stderr).toBe(0);
    const after = readFakeLog(fake!.log).slice(from);
    const listings = listingPids(after);
    const chat = after.filter((line) => line.pid === undefined || !listings.has(line.pid));
    const prompts = chat.filter((line) => line.method === "session/prompt").map(promptText);
    const log = gatewayLog(gateway!).slice(logFrom);
    const hostLines = log
      .split("\n")
      .filter((line) => /cli session|history|auth boundary/i.test(line))
      .join("\n");
    const evidence = `OpenClaw ${openclawVersion().join(".")}; methods: ${JSON.stringify(chat.map((line) => line.method ?? line.event))}\n--- host:\n${hostLines}\n--- prompt:\n${prompts.at(-1)?.slice(0, 800)}`;
    expect(chat.map((line) => line.method), evidence).toContain("session/new");
    expect(prompts, evidence).toHaveLength(1);
    return { fact, prompt: prompts[0]!, log, evidence };
  }

  /**
   * From REPLAYS_SWITCH_HISTORY_FROM (2026.12.1) on, the host sends the new Cursor chat its history prompt, which carries the API
   * turn; before it, the host refuses that history (`auth-unknown`) and the chat gets the prompt without it.
   */
  function expectHistory(seen: Awaited<ReturnType<typeof switchTurn>>) {
    // The plugin's continuity note follows the host version too: from the 2026.12.1 release on it does not say the
    // earlier turns are missing (backlog 69; the plugin reads the version from the host it registers with).
    expect(seen.prompt, seen.evidence).toContain(continuityNoteFor(openclawVersionText()));
    if (replays()) {
      expect(seen.prompt, seen.evidence).toContain(HISTORY_OPENER);
      expect(seen.prompt, seen.evidence).toContain(seen.fact);
      expect(seen.log, seen.evidence).not.toMatch(/history refused across auth boundary/);
    } else {
      expect(seen.prompt, seen.evidence).not.toContain(HISTORY_OPENER);
      expect(seen.prompt, seen.evidence).not.toContain(seen.fact);
      expect(seen.log, seen.evidence).toMatch(/history refused across auth boundary: reason=auth-unknown/);
    }
  }

  it(
    "#144/#146: a cursor-cli turn after an API turn gets the host's history prompt from OpenClaw 2026.12.1 on, and none before, without and with a cursor-cli api_key profile",
    async () => {
      expectHistory(await switchTurn("no-profile"));
      // The fake takes any key; the profile gives the session a known cursor-cli account.
      const add = openclaw(["models", "auth", "paste-api-key", "--provider", "cursor-cli"], { input: "fake-key-for-the-profile\n" });
      expect(add.status, add.stdout + add.stderr).toBe(0);
      profileAdded = true;
      expect(add.stdout + add.stderr).toContain(PROFILE);
      expectHistory(await switchTurn("profile"));
    },
    REGRESSION_TIMEOUT_MS,
  );
});
