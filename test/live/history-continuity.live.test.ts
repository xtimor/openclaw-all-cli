import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  ISOLATED_STATE_DIR,
  LIVE_TIMEOUT_MS,
  REPLAYS_SWITCH_HISTORY_FROM,
  describeLive,
  gatewayLogFile,
  openclaw,
  openclawAtLeast2026_11,
  openclawReplaysSwitchHistory,
  replayedHistories,
  startGateway,
  startMockApi,
  waitFor,
  type MockApi,
  type TestGateway,
} from "./harness.ts";

const PORT = 18_913;
const PROFILE = "cursor-cli:manual";
/** The first line of the host's history prompt (`buildCliSessionHistoryPrompt`, the same in OpenClaw 2026.10.3 and 2026.11.11). */
const HISTORY_OPENER = "Continue this conversation using the OpenClaw transcript below as prior session history.";

// Parity row P15 (history reseed and the continuity note). Real cursor-agent and a local mock API
// model behind one isolated Gateway; needs `npm run dev:install` and CURSOR_API_KEY. The evidence of what the host did
// with the history: the prompt Cursor got, as its chat store keeps it (the host's history prompt opens with
// HISTORY_OPENER), and the host log (`auth-unknown`; OpenClaw 2026.10 also logs `cli exec: ... historyPrompt=...`, which
// 2026.11 no longer writes). OpenClaw 2026.12.1 replays the history across a switch from an API model, with or without a
// profile (REPLAYS_SWITCH_HISTORY_FROM, issues #144-#146): (a) and (b) check the rule of the version under test.
describeLive("chat continuity across a model switch (P15)", () => {
  const root = mkdtempSync(join(tmpdir(), "oac-live-history-"));
  const requestLog = join(root, "mock-requests.jsonl");
  let gateway: TestGateway;
  let mock: MockApi | undefined;
  let profileAdded = false;
  let priorPrimary: string | undefined;

  const word = (label: string) => `${label}-${randomBytes(3).toString("hex").toUpperCase()}`;
  const sessionId = (label: string) => `live-history-${label}-${Date.now()}`;

  /** The newest Gateway log file, and its size now: what a step appends to it is that step's evidence. */
  function hostLog() {
    const { file, offset } = gatewayLogFile();
    return { path: file, offset };
  }
  function logSince(mark: ReturnType<typeof hostLog>): string {
    if (!mark.path) return "";
    return readFileSync(mark.path).subarray(mark.offset).toString("utf8");
  }

  type Turn = { reply: string; tools: string[]; log: string; raw: string; status: number | null };

  /** One `openclaw agent` turn through the Gateway. */
  function ask(model: string, id: string, message: string, sessionFlag: "--session-id" | "--session-key" = "--session-id"): Turn {
    const mark = hostLog();
    const result = openclaw(["agent", "--model", model, sessionFlag, id, "--message", message, "--json"], {
      env: gateway.env,
      timeoutMs: 280_000,
    });
    let reply = "";
    let tools: string[] = [];
    try {
      const json = JSON.parse(result.stdout) as {
        payloads?: Array<{ text?: string }>;
        result?: { payloads?: Array<{ text?: string }>; meta?: { toolSummary?: { tools?: string[] } } };
        meta?: { toolSummary?: { tools?: string[] } };
      };
      const payloads = json.payloads ?? json.result?.payloads ?? [];
      reply = payloads.map((payload) => payload.text ?? "").join("\n");
      tools = json.meta?.toolSummary?.tools ?? json.result?.meta?.toolSummary?.tools ?? [];
    } catch {
      reply = result.stdout;
    }
    // The Gateway writes its log file a moment after the reply: wait for the turn's own line (2026.10: `cli exec`, at the
    // start; 2026.11: `cli turn`, at the end, or the model fallback decision of a failed turn).
    const turnLine = /cli (exec|turn): provider=cursor-cli|"candidateProvider":"cursor-cli"/;
    let log = logSince(mark);
    for (let attempt = 0; attempt < 25 && model.startsWith("cursor-cli") && !turnLine.test(log); attempt += 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      log = logSince(mark);
    }
    return { reply, tools, log, raw: result.stdout + result.stderr, status: result.status };
  }

  const cursorExecLines = (log: string) => log.split("\n").filter((line) => line.includes("cli exec: provider=cursor-cli"));
  /** OpenClaw 2026.10 logs `cli exec: ... historyPrompt=...` for each cursor-cli turn; 2026.11 no longer does. */
  const logsHistoryPrompt = () => !openclawAtLeast2026_11();

  /** The main agent's Cursor chats (one folder each in its home's chat store). */
  const chatStore = join(ISOLATED_STATE_DIR, "agents", "main", "agent", "openclaw-all-cli", "cursor-cli", "acp-sessions");
  const chats = () => new Set(existsSync(chatStore) ? readdirSync(chatStore) : []);
  const chatHolds = (chat: string, text: string) =>
    readdirSync(join(chatStore, chat), { recursive: true, withFileTypes: true }).some(
      (entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(text),
    );
  /** The chats added since `before` that hold `text` (a model listing may add a chat of its own). */
  const newChatsHolding = (before: Set<string>, text: string) => [...chats()].filter((chat) => !before.has(chat) && chatHolds(chat, text));
  /** Words of the steps' question, as the chat store keeps the prompt that carried it. */
  const QUESTION_TEXT = "What was the code word I gave you earlier in this conversation?";

  /**
   * The host gave the switched turn no history prompt: the one new chat the turn opened holds the question (so the store
   * keeps the prompt's text) and not the host's history prompt. OpenClaw 2026.10 also says so in its log.
   */
  function expectNoHistoryPrompt(turn: Turn, before: Set<string>) {
    const opened = newChatsHolding(before, QUESTION_TEXT);
    expect(opened, `new chats holding the question: ${JSON.stringify(opened)}`).toHaveLength(1);
    expect(chatHolds(opened[0]!, HISTORY_OPENER), "the switched turn's chat holds the host's history prompt").toBe(false);
    if (logsHistoryPrompt()) expect(cursorExecLines(turn.log).at(-1)).toContain("historyPrompt=none");
  }

  /**
   * The answer to the switched turn's question, by the host's rule for this version. Before REPLAYS_SWITCH_HISTORY_FROM
   * the host refuses the history across the switch, so the model must read it with `sessions_history` (the plugin's
   * continuity note points there) and the new chat holds no history prompt. From it on (issues #144, #146) the host
   * replays the transcript into the new chat: the one new chat holds the host's history prompt, the fact is inside that
   * replayed history (one stored record, read with `replayedHistories`, so the model's reply cannot satisfy it), and the
   * host logs no refusal. The reply carries the fact either way.
   */
  function expectSwitchedHistory(turn: Turn, before: Set<string>, fact: string) {
    expect(turn.reply).toContain(fact);
    if (!openclawReplaysSwitchHistory()) {
      expect(turn.tools.some((name) => name.endsWith("sessions_history"))).toBe(true);
      expectNoHistoryPrompt(turn, before);
      return;
    }
    const opened = newChatsHolding(before, QUESTION_TEXT);
    expect(opened, `new chats holding the question: ${JSON.stringify(opened)}`).toHaveLength(1);
    expect(chatHolds(opened[0]!, HISTORY_OPENER), `OpenClaw ${REPLAYS_SWITCH_HISTORY_FROM}+: the switched turn's chat lacks the host's history prompt`).toBe(true);
    const histories = replayedHistories(join(chatStore, opened[0]!));
    expect(histories.length, "the host's replayed history is in the chat's store as one record").toBeGreaterThan(0);
    expect(
      histories.some((history) => history.includes(fact)),
      `the host's replayed history (from its opener to </conversation_history>) carries the earlier turn's fact: ${JSON.stringify(histories.map((history) => history.slice(0, 400)))}`,
    ).toBe(true);
    expect(turn.log, "the host refused the history across the switch").not.toMatch(/history refused across auth boundary/);
  }

  /** The pids in the plugin's pid locks (`<home>/pids/<pid>.json`). */
  const lockedPids = (dir: string): number[] =>
    (existsSync(dir) ? readdirSync(dir) : [])
      .filter((name) => name.endsWith(".json"))
      .map((name) => (JSON.parse(readFileSync(join(dir, name), "utf8")) as { pid?: unknown }).pid)
      .filter((pid): pid is number => typeof pid === "number");
  /** Whether a pid (or, negative, a process group) still exists. */
  const running = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };

  beforeAll(async () => {
    const key = process.env.CURSOR_API_KEY;
    expect(key, "CURSOR_API_KEY is needed for the profile steps").toBeTruthy();
    // The mock API model.
    mock = await startMockApi(requestLog);
    const provider = JSON.stringify({
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      api: "openai-completions",
      apiKey: "sk-mock",
      models: [{ id: "echo", name: "echo" }],
    });
    expect(openclaw(["config", "set", "models.providers.mockapi", provider, "--strict-json"]).status).toBe(0);
    const prior = openclaw(["config", "get", "agents.defaults.model.primary", "--json"]);
    priorPrimary = prior.status === 0 && prior.stdout.trim().startsWith('"') ? (JSON.parse(prior.stdout.trim()) as string) : undefined;
    expect(openclaw(["config", "set", "agents.defaults.model.primary", "cursor-cli/auto"]).status).toBe(0);
    gateway = await startGateway(PORT);
  }, LIVE_TIMEOUT_MS);

  // Leave nothing behind: the profile, the mock provider, the default model, the Gateway, the mock.
  afterAll(async () => {
    await gateway?.stop();
    if (profileAdded) openclaw(["models", "auth", "logout", PROFILE, "--yes"]);
    openclaw(["config", "unset", "models.providers.mockapi"]);
    if (priorPrimary) openclaw(["config", "set", "agents.defaults.model.primary", priorPrimary]);
    else openclaw(["config", "unset", "agents.defaults.model.primary"]);
    await mock?.stop();
    rmSync(root, { recursive: true, force: true });
  }, 180_000);

  const question = "What was the code word I gave you earlier in this conversation? Answer with the word only.";

  let switchedChat: { id: string; fact: string; question: string; reply: string } | undefined;

  it(
    "(a) without a profile, a cursor-cli turn after an API turn reads the earlier turn: with sessions_history, or from OpenClaw 2026.12.1 on in the host's history prompt",
    () => {
      const id = sessionId("a");
      const fact = word("KIWI");
      const first = ask("mockapi/echo", id, `Remember this: the code word is ${fact}.`);
      expect(first.status, first.raw).toBe(0);
      const before = chats();
      const second = ask("cursor-cli/auto", id, question);
      expect(second.status, second.raw).toBe(0);
      expectSwitchedHistory(second, before, fact);
      switchedChat = { id, fact, question, reply: second.reply };
    },
    LIVE_TIMEOUT_MS * 2,
  );

  it(
    "(d) an API turn after cursor-cli turns carries their user and assistant text",
    () => {
      expect(switchedChat, "step (a) must run first").toBeTruthy();
      const { id, question: asked, reply } = switchedChat!;
      const next = ask("mockapi/echo", id, "Thanks. Say ok.");
      expect(next.status, next.raw).toBe(0);
      const requests = readFileSync(requestLog, "utf8").trim().split("\n");
      const last = requests.at(-1)!;
      expect(last).toContain(asked);
      expect(last).toContain(reply.trim().split("\n")[0]!.slice(0, 40));
    },
    LIVE_TIMEOUT_MS,
  );

  it(
    "(e) probe: cursor-cli, then an API turn, then cursor-cli again (recorded, not asserted)",
    () => {
      const id = sessionId("e");
      const early = word("PEAR");
      const later = word("PLUM");
      ask("cursor-cli/auto", id, `Remember this: the first code word is ${early}. Say ok.`);
      ask("mockapi/echo", id, `Remember this: the second code word is ${later}.`);
      const back = ask("cursor-cli/auto", id, "What is the second code word? Answer with the word only.");
      process.stderr.write(
        `P15 probe (e): cursor -> API -> cursor: fetched the API-turn fact=${back.reply.includes(later)}; tools=${JSON.stringify(back.tools)}; reply=${JSON.stringify(back.reply.slice(0, 200))}\n`,
      );
      expect(back.status, back.raw).toBe(0);
    },
    LIVE_TIMEOUT_MS * 2,
  );

  it(
    "(b) with a cursor-cli api_key profile, a switch reads history as without one: the host refuses reseed and the model calls sessions_history, or from OpenClaw 2026.12.1 on the host replays it",
    () => {
      const add = openclaw(["models", "auth", "paste-api-key", "--provider", "cursor-cli"], {
        input: `${process.env.CURSOR_API_KEY}\n`,
      });
      expect(add.status, add.stdout + add.stderr).toBe(0);
      profileAdded = true;
      expect(add.stdout + add.stderr).toContain(PROFILE);
      const id = sessionId("b");
      const fact = word("MANGO");
      expect(ask("mockapi/echo", id, `Remember this: the code word is ${fact}.`).status).toBe(0);
      const before = chats();
      const second = ask("cursor-cli/auto", id, question);
      expect(second.status, second.raw).toBe(0);
      if (!openclawReplaysSwitchHistory()) expect(second.log).toContain("reason=auth-unknown");
      expectSwitchedHistory(second, before, fact);
    },
    LIVE_TIMEOUT_MS * 2,
  );

  it(
    "(b2) with a profile on OpenClaw 2026.11, a tool list change starts a Cursor chat that holds the host's history prompt",
    async (ctx) => {
      expect(profileAdded, "step (b) must run first").toBe(true);
      // OpenClaw 2026.11 ends the CLI session when the prompt's tool list changes (`prompt-tools`) and, with a profile,
      // sends its history prompt to the new chat. That the chat store then holds HISTORY_OPENER is what makes its
      // absence in (a) and (b) mean "no history prompt" on 2026.11, which logs no `historyPrompt=` field.
      if (!openclawAtLeast2026_11()) ctx.skip("OpenClaw 2026.10 keeps the chat on a tool list change, and logs historyPrompt= itself");
      const id = sessionId("b2");
      const fact = word("PLUM");
      const first = ask("cursor-cli/auto", id, `Remember this: the code word is ${fact}. Say ok.`);
      expect(first.status, first.raw).toBe(0);
      const before = chats();
      expect(openclaw(["config", "set", "tools.deny", '["agents_list"]', "--strict-json"]).status).toBe(0);
      try {
        const next = ask("cursor-cli/auto", id, question);
        expect(next.status, next.raw).toBe(0);
        expect(next.log, next.raw).toMatch(/cli session reset: provider=cursor-cli reason=prompt-tools/);
        const reseeded = newChatsHolding(before, HISTORY_OPENER);
        expect(reseeded, `new chats: ${JSON.stringify([...chats()].filter((chat) => !before.has(chat)))}`).toHaveLength(1);
        expect(chatHolds(reseeded[0]!, fact), "the history prompt carries the earlier turn").toBe(true);
        expect(next.reply).toContain(fact);
      } finally {
        openclaw(["config", "unset", "tools.deny"]);
      }
    },
    LIVE_TIMEOUT_MS * 2,
  );

  it(
    "(c) with a profile, a lost cursor-cli chat is answered from the host's history prompt, and later turns work without /reset",
    async () => {
      expect(profileAdded, "step (b) must run first").toBe(true);
      const id = `agent:main:${sessionId("c")}`;
      const fact = word("FIG");
      const cursorHome = join(chatStore, "..");
      const before = chats();
      const first = ask("cursor-cli/auto", id, `Remember this: the code word is ${fact}. Say ok.`, "--session-key");
      expect(first.status, first.raw).toBe(0);
      // The chat is lost only once no process holds it: the turn's cursor-agent stays warm for the next turn and
      // answers it from memory (`reuse=reusable`, the fact in the reply), whatever is on disk. Stop the Gateway (and
      // its warm process) before the chat goes, start it again after: the host's binding stays in its session store.
      // The processes the plugin started are in its pid locks (AD-14); every one, and the Gateway's process group,
      // must be gone before the chat is deleted and the port is used again. The Gateway starts again whatever fails.
      const agentPids = lockedPids(join(cursorHome, "pids"));
      expect(agentPids.length, "the first turn left no cursor-agent pid lock").toBeGreaterThan(0);
      const stopped = gateway;
      let restarted = false;
      try {
        await stopped.stop();
        const gone = await waitFor(() => !running(-stopped.pid) && agentPids.every((pid) => !running(pid)), 30_000, 250);
        const left = [...(running(-stopped.pid) ? [`Gateway process group ${stopped.pid}`] : []), ...agentPids.filter(running).map((pid) => `cursor-agent ${pid}`)];
        expect(gone, `still running 30 s after the Gateway stop: ${left.join(", ")}`).toBe(true);
        // The new native chat is the new directory that holds the fact (a model listing may add another).
        const created = newChatsHolding(before, fact);
        const added = [...chats()].filter((chat) => !before.has(chat));
        expect(created, `new chat dirs: ${JSON.stringify(added)}; holding the fact: ${JSON.stringify(created)}; first reply: ${first.raw}`).toHaveLength(1);
        rmSync(join(chatStore, created[0]!), { recursive: true, force: true });
        gateway = await startGateway(PORT);
        restarted = true;
      } finally {
        if (!restarted) {
          // A later try, and afterAll, need a Gateway on the port: end whatever is left, then start one.
          for (const pid of [-stopped.pid, ...agentPids]) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Already gone.
            }
          }
          gateway = await startGateway(PORT);
        }
      }
      const beforeNext = chats();
      const next = ask("cursor-cli/auto", id, question, "--session-key");
      // reseedFromRawTranscriptWhenUncompacted: the host builds its history prompt for the resumed turn (without the flag
      // OpenClaw 2026.10 logs historyPrompt=none), the native chat is gone, and the turn is classified session_expired (the
      // Gateway's JSON log holds the reason as a field).
      if (logsHistoryPrompt()) expect(cursorExecLines(next.log).at(-1), next.log).toContain("historyPrompt=present");
      expect(next.log, next.raw).toMatch(/reason=session_expired|"reason":"session_expired"/);
      // OpenClaw 2026.11 logs no history prompt line. It logs this one only once its fresh-retry check passed, and that
      // check requires the history prompt (`shouldRetryFreshCliSessionAfterFailover`: `hasHistoryPrompt`), so the line
      // proves the prompt was built for this session.
      if (!logsHistoryPrompt()) {
        expect(next.log, next.raw).toContain(
          `CLI session failed, clearing before fresh retry: provider=cursor-cli sessionKey=${id} reason=session_expired`,
        );
      }
      // What the user must get (bug 36): the host retries once with a fresh chat that gets its history prompt, the turn
      // answers from it, and the chat goes on without /reset. The plugin's half: a lost chat fails before the run
      // registers with the host, so the run's MCP grant stays for that retry. The host's half is missing on OpenClaw
      // 2026.10.3 and 2026.11.11: it clears the stale binding against its turn-start copy of the session entry, whose
      // activeWriterRunId is an older run's, so the clear is refused, no `cli session recovery retry` runs, and the
      // turn ends in `cli terminal failure` (backlog bug 36). Until OpenClaw fixes that, this step is red.
      const reseeded = newChatsHolding(beforeNext, HISTORY_OPENER);
      const hostLines = next.log
        .split("\n")
        .filter((line) => /session_expired|fresh retry|recovery retry|terminal failure|grant/i.test(line))
        .join("\n");
      const outcome = `retry=${next.log.includes("cli session recovery retry")}; chats with the history prompt=${reseeded.length}; status=${next.status}; reply=${JSON.stringify(next.reply.slice(0, 200))}\n--- log:\n${hostLines}`;
      expect(next.status, outcome).toBe(0);
      expect(next.reply, outcome).toContain(fact);
      expect(reseeded, outcome).toHaveLength(1);
      const later = ask("cursor-cli/auto", id, "Say ok.", "--session-key");
      expect(later.status, later.raw).toBe(0);
    },
    LIVE_TIMEOUT_MS * 2,
  );
});
