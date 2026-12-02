import { join } from "node:path";
import { expect, it } from "vitest";
import { MUTATING_HOST_TOOLS, shellNote } from "../../../src/core/turn-prompt.ts";
import { openclaw, replyLines } from "../../live/harness.ts";
import {
  REGRESSION_TIMEOUT_MS,
  chatMessageText,
  chatPids,
  chatSend,
  configure,
  cursorHome,
  describeRegression,
  effectiveToolIds,
  explicitKey,
  gatewayAgentTurn,
  gatewayCall,
  gatewayLog,
  linesOf,
  openclawVersion,
  promptText,
  runOutput,
  shortId,
  useRegressionGateway,
  waitConfigApplied,
  waitEffectiveTools,
} from "../harness.ts";

// Gateway scenarios for past turn and prompt bugs (epic-regression-gate ticket 3): what the Gateway sends back and
// stores for a turn, and what the CLI receives. One Gateway for the file, the packed plugin, fake-cursor-agent as the
// CLI. Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: replies, prompts, and errors of a turn", () => {
  // Unique Cursor chat IDs (the chat store), as real Cursor gives (see turn-process.regression.test.ts). Sessions start
  // in Cursor's "ask" mode, so a turn shows whether the plugin switched it to "agent". The Gateway's log shows when it
  // applied a config change (`waitConfigApplied`).
  const file = useRegressionGateway("reply", { fakeEnv: { FAKE_CURSOR_START_MODE: "ask" }, logFile: true });

  // #13: a webchat turn was reported to show the reply twice (streamed, then again as a completed block). Closed with
  // no plugin change: the host sets the final text from the result once. The Control UI's path is `chat.send`; what
  // it keeps is the session transcript that `chat.history` reads.
  it(
    "#13: one `chat.send` turn gives exactly one final chat frame and one assistant row with the reply in the transcript",
    async () => {
      const id = shortId();
      const reply = `once${id}`;
      const key = explicitKey(`regression-once-${shortId()}`);
      const sent = await chatSend(file.gateway.port, key, `say:${reply}`);
      const frames = JSON.stringify(sent.frames, null, 1);
      expect(sent.runId, JSON.stringify(sent.seen, null, 1)).toBeTypeOf("string");
      const finals = sent.frames.filter((frame) => frame.payload?.state === "final");
      expect(finals, frames).toHaveLength(1);
      expect(chatMessageText(finals[0]!.payload?.message).split(reply).length - 1, frames).toBe(1);
      expect(sent.frames.some((frame) => frame.payload?.state === "error"), frames).toBe(false);

      const history = gatewayCall(file.gateway.port, "chat.history", { sessionKey: key });
      const messages = (history?.messages ?? []) as Array<{ role?: string }>;
      const rows = JSON.stringify(messages.map((message) => ({ role: message.role, text: chatMessageText(message) })), null, 1);
      const assistant = messages.filter((message) => message.role === "assistant");
      expect(assistant, `chat.history rows:\n${rows}`).toHaveLength(1);
      expect(chatMessageText(assistant[0]).split(reply).length - 1, `chat.history rows:\n${rows}`).toBe(1);
      // In no other row either (a second copy in another row kind would still show); the user's own row holds the request.
      const others = messages.filter((message) => message.role !== "user").map((message) => chatMessageText(message));
      expect(others.join("\n").split(reply).length - 1, `chat.history rows:\n${rows}`).toBe(1);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #76: with OpenClaw's `exec` served (agent mode), Cursor's native shell is denied by its config and the model got
  // only Cursor's generic refusal. The first prompt of the process now says where commands run.
  it(
    "#76: an agent-mode turn where the host serves `exec` sends the native-shell-disabled note and sets mode `agent`",
    async () => {
      const id = shortId();
      const logFrom = file.fakeLines().length;
      const run = await gatewayAgentTurn(file.gateway.port, `regression-shell-${id}`, `say:shell${id}`);
      const output = runOutput(run);
      expect(run.status, output).toBe(0);
      expect(replyLines(run.stdout), output).toEqual([`shell${id}`]);
      const all = file.fakeLines().slice(logFrom);
      const methods = all.map((line) => `${line.method}${line.method === "session/set_mode" ? ` ${line.params?.modeId}` : ""} pid=${line.pid}`).join("\n");
      // The turn's process is the one its prompt reached; a model-listing process may log lines in the same window.
      const chats = chatPids(all, `say:shell${id}`);
      expect(chats, methods).toHaveLength(1);
      const lines = linesOf(all, chats[0]!);
      const prompts = lines.filter((line) => line.method === "session/prompt");
      expect(prompts, methods).toHaveLength(1);
      const text = promptText(prompts[0]!);
      // The host serves exec and process in agent mode, so the note is the variant that names `process`.
      const note = shellNote(true);
      const at = text.indexOf("native shell");
      expect(text, `prompt around "native shell": ${at < 0 ? "(absent)" : JSON.stringify(text.slice(Math.max(0, at - 200), at + 400))}`).toContain(note);
      expect(note).toMatch(/OpenClaw `exec`/);
      const modes = lines.filter((line) => line.method === "session/set_mode").map((line) => line.params?.modeId);
      expect(modes, methods).toEqual(["agent"]);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #102: without OpenClaw's `exec` the turn ran in Cursor's `ask` mode, which tells the model it is read-only, and the
  // model refused writes the OpenClaw tools allow, on consecutive turns of one process. Every prompt of such a process
  // says the chat is not read-only and names the OpenClaw tools that change files and records; and since the sentence
  // alone did not move a real model in `ask` mode (live follow-up, 2026-11-28), the process opens in `agent` mode when
  // the list holds such a tool. Two routes to a turn without `exec`: a session whose exec host is `node` (default
  // profile: native readers on, so the loopback has no `write` or `edit`, but the file-transfer plugin's `file_write`),
  // and `tools.fs.workspaceOnly` (the reporter's conditions: restricted profile, OpenClaw's own `write` and `edit`).
  /** Two `chat.send` turns of one session; the fake answers `[[mode]]` with the session's current Cursor mode. */
  async function twoTurnsWithoutExec(key: string, id: string) {
    const logFrom = file.fakeLines().length;
    const first = await chatSend(file.gateway.port, key, `say:ask${id}`);
    const second = await chatSend(file.gateway.port, key, `[[mode]] ask${id}-2`);
    const replies = [first, second].map((sent) => {
      const finals = sent.frames.filter((frame) => frame.payload?.state === "final");
      return finals.length === 1 ? chatMessageText(finals[0]!.payload?.message) : `no single final: ${JSON.stringify(sent.frames).slice(0, 2_000)}`;
    });
    const all = file.fakeLines().slice(logFrom);
    const methods = all.map((line) => `${line.method}${line.method === "session/set_mode" ? ` ${line.params?.modeId}` : ""} pid=${line.pid}`).join("\n");
    const chats = chatPids(all, `ask${id}`);
    expect(chats, methods).toHaveLength(1);
    const lines = linesOf(all, chats[0]!);
    const prompts = lines.filter((line) => line.method === "session/prompt").map((line) => promptText(line));
    expect(prompts, methods).toHaveLength(2);
    const named: string[][] = [];
    for (const [turn, text] of prompts.entries()) {
      // The system block mentions "read-only" too: show the note, or the text before the user's message without it.
      const at = text.indexOf("does not make this chat");
      const user = text.indexOf(`ask${id}`);
      const around = JSON.stringify(at < 0 ? text.slice(Math.max(0, user - 1_500), user + 100) : text.slice(Math.max(0, at - 200), at + 400));
      expect(text, `turn ${turn + 1} prompt (note ${at < 0 ? "absent" : "found"}): ${around}`).toMatch(/\[OpenClaw\] [^\n]*does not make this chat or this session read-only/);
      // It names the turn's tools that change files and records.
      const listed = /stays usable, and ([^\n]*?) changes? files and records/.exec(text)?.[1] ?? "";
      const names = [...listed.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]!);
      expect(names.length, `turn ${turn + 1} prompt: ${around}`).toBeGreaterThan(0);
      expect(MUTATING_HOST_TOOLS, `turn ${turn + 1} names ${names.join(", ")}`).toEqual(expect.arrayContaining(names));
      named.push(names);
      expect(text, `turn ${turn + 1}`).not.toContain("native shell is disabled");
    }
    // One process, one tool list: both turns name the same tools.
    expect(named[1]!.join(","), named.map((names) => names.join(",")).join(" | ")).toBe(named[0]!.join(","));
    const modes = lines.filter((line) => line.method === "session/set_mode").map((line) => line.params?.modeId);
    const init = lines.find((line) => line.method === "initialize");
    const configDir = (init?.env as { CURSOR_CONFIG_DIR?: string } | undefined)?.CURSOR_CONFIG_DIR ?? "";
    return { replies, named: named[0]!, modes, methods, configDir };
  }

  it(
    "#102: a turn where the host serves no `exec` but a tool that changes files sends the not-read-only note on turn 1 and turn 2 of one process, in mode `agent`",
    async () => {
      const id = shortId();
      const key = explicitKey(`regression-ask-${id}`);
      const patched = gatewayCall(file.gateway.port, "sessions.patch", { key, execHost: "node" });
      expect(patched?.entry?.execHost, JSON.stringify(patched)).toBe("node");
      const { replies, modes, methods } = await twoTurnsWithoutExec(key, id);
      // Turn 2 reports the mode the process kept from its open.
      expect(replies).toEqual([`ask${id}`, "mode:agent"]);
      expect(modes, methods).toEqual(["agent"]);
    },
    REGRESSION_TIMEOUT_MS,
  );

  it(
    "#102: with `tools.fs.workspaceOnly` (restricted profile, OpenClaw `write` and `edit`, no `exec`) both turns of one process name `write` and `edit` and run in mode `agent`",
    async (ctx) => {
      // OpenClaw 2026.10.3 does not narrow the tool selection for this setting (docs/providers/cursor.md): it serves exec.
      const [year, month, patch] = openclawVersion();
      if (year * 10_000 + month * 100 + patch < 20_261_009) return ctx.skip();
      const id = shortId();
      // Turns start only once the Gateway applied the setting (issue #136: on 2026.10.3 it does so after `config set`
      // returned). `tools.effective` does not show this setting, so the wait reads the Gateway's reload line.
      const setFrom = gatewayLog(file.gateway).length;
      configure({ "tools.fs.workspaceOnly": true });
      try {
        const set = await waitConfigApplied(file.gateway, setFrom, "tools.fs.workspaceOnly");
        expect(set.held, `the Gateway did not apply tools.fs.workspaceOnly:\n${set.lines}`).toBe(true);
        const { replies, named, modes, methods, configDir } = await twoTurnsWithoutExec(explicitKey(`regression-wso-${id}`), id);
        expect(replies).toEqual([`ask${id}`, "mode:agent"]);
        expect(named, named.join(",")).toEqual(expect.arrayContaining(["write", "edit"]));
        expect(modes, methods).toEqual(["agent"]);
        expect(configDir, methods).toBe(join(cursorHome(), "profiles", "restricted"));
      } finally {
        const unsetFrom = gatewayLog(file.gateway).length;
        openclaw(["config", "unset", "tools.fs.workspaceOnly"]);
        // The next scenarios of the file share this Gateway: never leave them running under the setting.
        const unset = await waitConfigApplied(file.gateway, unsetFrom, "tools.fs.workspaceOnly");
        if (!unset.held) throw new Error(`tools.fs.workspaceOnly was unset, but the Gateway did not apply that; later scenarios would run under it:\n${unset.lines}`);
      }
    },
    REGRESSION_TIMEOUT_MS,
  );

  it(
    "#102: a turn without `exec` and without any tool that changes files gets no note and stays in mode `ask`",
    async () => {
      const id = shortId();
      const key = explicitKey(`regression-readonly-${id}`);
      const patched = gatewayCall(file.gateway.port, "sessions.patch", { key, execHost: "node" });
      expect(patched?.entry?.execHost, JSON.stringify(patched)).toBe("node");
      const changesFiles = (ids: string[]) => ids.some((tool) => MUTATING_HOST_TOOLS.includes(tool));
      // Before the deny the session has a tool that changes files, so the wait below waits for the deny itself.
      const before = effectiveToolIds(file.gateway.port, key);
      expect(changesFiles(before.ids), before.error ?? before.ids.join(", ")).toBe(true);
      configure({ "tools.deny": [...MUTATING_HOST_TOOLS] });
      try {
        // The Gateway applies the deny on its own, after a debounce, once `config set` returned: a turn sent at once
        // can still get the old tool list, with OpenClaw's `file_write`, and so mode `agent` (issue #136, seen on
        // 2026.10.3 in CI). Wait until the Gateway's runtime config denies every such tool.
        const denied = await waitEffectiveTools(file.gateway.port, key, (ids) => !changesFiles(ids));
        expect(denied.held, denied.error ?? `still offered: ${denied.ids.filter((tool) => MUTATING_HOST_TOOLS.includes(tool)).join(", ")}`).toBe(true);
        const logFrom = file.fakeLines().length;
        const sent = await chatSend(file.gateway.port, key, `[[mode]] ro${id}`);
        const finals = sent.frames.filter((frame) => frame.payload?.state === "final");
        expect(
          finals.map((frame) => chatMessageText(frame.payload?.message)),
          JSON.stringify(sent.frames).slice(0, 2_000),
        ).toEqual(["mode:ask"]);
        const all = file.fakeLines().slice(logFrom);
        const chats = chatPids(all, `ro${id}`);
        expect(chats).toHaveLength(1);
        const prompt = linesOf(all, chats[0]!).find((line) => line.method === "session/prompt");
        expect(prompt && promptText(prompt)).not.toMatch(/does not make this chat or this session read-only/);
      } finally {
        openclaw(["config", "unset", "tools.deny"]);
        // The next scenarios of the file share this Gateway: never leave them running under the deny.
        const back = await waitEffectiveTools(file.gateway.port, key, changesFiles);
        if (!back.held) throw new Error(`tools.deny was unset, but the Gateway still offers no tool that changes files; later scenarios would run under the deny: ${back.error ?? back.ids.join(", ")}`);
      }
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #99: Cursor's transient throttle (`RetriableError`, Connect code `resource_exhausted`) was reported as a spent
  // plan quota ("usage limit"). The Gateway's error for the turn must read as a temporary rate limit.
  it(
    "#99: a Cursor `resource_exhausted` throttle reaches `chat.send` as a temporary rate limit, not a spent plan quota",
    async () => {
      const throttle = "\n\nError: RetriableError: [resource_exhausted] Too many requests, please slow down";
      const key = explicitKey(`regression-throttle-${shortId()}`);
      const sent = await chatSend(file.gateway.port, key, `[[error-json:${JSON.stringify(throttle)}]]`);
      const frames = JSON.stringify(sent.frames, null, 1);
      expect(sent.frames.some((frame) => frame.payload?.state === "final"), frames).toBe(false);
      const errors = sent.frames.filter((frame) => frame.payload?.state === "error" && typeof frame.payload?.errorKind === "string");
      expect(errors, frames).toHaveLength(1);
      const error = errors[0]!.payload as { errorMessage?: string; errorKind?: string };
      // `rate_limit` is the host's failover reason for a limit that passes (it tells the user to try again later).
      expect(error.errorKind, frames).toBe("rate_limit");
      expect(error.errorMessage, frames).toMatch(/temporary rate limit/i);
      expect(error.errorMessage, frames).toContain("[resource_exhausted]");
      expect(error.errorMessage, frames).not.toMatch(/usage limit|quota|upgrade your plan/i);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
