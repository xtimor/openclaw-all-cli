---
title: "On OpenClaw 2026.12.1 a GPT collector child with an outputSchema sometimes answers without calling structured_output"
type: 'bugfix'
ticket: '72'
created: '2026-12-02'
status: in-progress
baseline_revision: '0ba346cff59daee7997ea5232c9f6683049256fb'
route: 'oneshot'
route_source: 'coordinator'
risk: 'medium'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: [bug-on-openclaw-2026-12-1-a-gpt-collector-child-sometimes-answers-without-structured-output.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 46946051579 the live #75 row (a collector child with an outputSchema on cursor-cli/gpt-5.5) failed its first try with "structured_output was not called" and passed on retry, on OpenClaw 2026.12.1. Issue #154.

**Approach:** First find why with evidence: the prompt the child received (the #75 sentence, its place after backlog 40, the continuity note and history replay from backlog 66/69) and the reply. Then make the call reliable in the plugin where it can be (instruction wording or placement, or one bounded follow-up in the same turn when the turn ends without the call), with unit tests on the fake cursor-agent, and show the live row 5 of 5. Every assertion stays.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion stays as on HEAD. Live runs only for the affected rows.

**Never:** Skip, retry-wrap, or loosen an assertion. Print or log CURSOR_API_KEY.

## Implementation Notes

**Cause (AC 1).** Two ways a gpt-5.5 collector child fails on OpenClaw 2026.12.1, both after a prompt that carried the #75 sentence in the right place:

- *No call* (the CI failure, run 46946051579): `schemaError: "structured_output was not called"`, 136 output tokens. The CI log has nothing more and it did not recur locally.
- *Call, then an empty message* (2 of 2 local runs on HEAD 0ba346c, `--retry=0`): `collectorCompletion: {"status":"failed","structured":{"reply":"ok"}}` with no schemaError; the run's outcome was `CLI backend returned an empty response.` Cursor's chat store of the child (`<state>/agents/main/agent/openclaw-all-cli/cursor-cli/acp-sessions/<chat>/store.db`, dumped from a copy) shows the prompt: OpenClaw's system block (with the host's own "Call structured_output with {"result": ...} ... Do not call structured_output again after acceptance."), the continuity note (the 2026.12.1 `CONTINUITY_NOTE_WITH_REPLAY`), the shell sentence, the task "Reply with exactly the word: ok", the host's "This turn has no current conversation. Reply normally in your final assistant message; ...", the runtime context, and last the #75 sentence ("Give your final answer by calling the OpenClaw `structured_output` tool. An answer in prose alone fails the run, also where the text above says to reply normally."). No history replay (an isolated child). The reply: `GetDynamicTools` for `structured_output`, `CallDynamicTool openclaw/structured_output {"result":{"reply":"ok"}}`, the tool's `{"status":"recorded"}`, then no assistant text at all, not even after Cursor's own `<system_reminder>Please continue. Respond to the user or make tool calls.</system_reminder>`.

So the instruction reached the child intact and last (backlog 66/69 changed only the note before the user's text). The host fails any run whose final text is empty, with or without the call (`runPreparedCliAgentOwned`: `isRequiredReplyExpectation && !text.trim()` -> `empty_response`; 2026.10.3's cli-runner has the same check). The sentence said only that prose alone fails, and "also where the text above says to reply normally" read as "do not reply normally": the model put the answer in the tool only. The no-call case is the model skipping the instruction now and then.

**Fix (AC 2).**

- `structuredOutputNote` (`src/core/turn-prompt.ts`) now asks for both: call the tool, "then also write that answer as your final message", and says an empty final message fails too. Still last in the prompt (bug 40).
- One bounded follow-up in the same turn (`promptTurn`, `src/core/execute.ts`): when the turn's own host tool list offers `structured_output` and its prompt's result comes with no call to it, or with the call and no reply text, the core sends `structuredFollowUp(called, replied)` on the same ACP session before it passes a result on; at most one per turn, none after an abort. The host sees one turn: the text events of both prompts, one result whose text is the whole reply, the usage of both prompts summed (`addUsage`) and treated as a multi-request sum (`boundTurnUsage` gets `toolCalls + followUps`, so no context reading). "Called" comes from the MCP proxy (`McpProxy.toolCalled`: the tool names of forwarded `tools/call` requests since the target was last set or cleared; arguments are never read), so it does not depend on Cursor's display names. A warm process that sent the sentence reads the tool list on each warm turn, so only a turn whose own list has the tool gets a follow-up.
- Decision: both. The wording alone fixed the empty-message case live (the follow-up never fired in the 6 runs after the fix), but the no-call case was seen only in CI and is the model's choice; the follow-up is the plugin's guard for both, at the cost of one more model request only for a turn that would fail anyway.
- Tests (fake cursor-agent): `test/structured-output-follow-up.test.ts` (real backend and proxy, fake agent, stub host with `structuredTool`): no follow-up when the model calls and replies; the no-call case; the empty-message case; neither; at most one follow-up; no follow-up without the tool in the list; summed usage with no context reading. 5 of its 7 fail with HEAD's `execute.ts`. `src/core/mcp-proxy.test.ts`: `toolCalled` (single, batch, reset on set and clear, refused calls not counted). `test/structured-output-hint.test.ts`: the new wording, the warm-turn follow-up. Fixtures: the fake agent's `[[then]]...[[/then]]` and `[[quiet]]` (and an `[[mcp-call]]` JSON that ends at its line, so the plugin's tail sentence after it is not parsed), the stub host's `structuredTool`, and `host-tools-turn.ts`'s fake model now calls `structured_output` when its turn offers it (`complies`), as a compliant model does. No assertion was removed, loosened or skipped (AC 3).

Files: `src/core/turn-prompt.ts`, `src/core/execute.ts`, `src/core/mcp-proxy.ts`, `src/core/usage.ts`, `docs/providers/cursor.md`, `CHANGELOG.md`, `test/regression/ledger.toml` (#154), `MEMORY.md`, the tests and fixtures above.

## Verification

Live (OpenClaw 2026.12.1, pinned cursor-agent, `scripts/regression.sh live --openclaw 2026.12.1` with `LIVE_TESTS="test/live/structured-output.live.test.ts -t <row> --retry=0"`, one row per run; 8 live runs in all):

- HEAD 0ba346c, #75 row: 2 runs, 2 failed (`status: failed`, `structured: {reply: "ok"}`, `CLI backend returned an empty response.`).
- With the fix, #75 row: 5 runs, 5 passed (`status: done`, `structured: {reply: "ok"}`, child usage about 16.2k input tokens); in each the child called the tool and replied "ok", no follow-up was sent (none in the chat store).
- With the fix, bug 40 row (gpt-5.3-codex): 1 run, passed, no follow-up.

Local:

- `npm run typecheck` passed.
- `scripts/ci-check.sh` passed. It covers the plan gate, typecheck, unit tests (80 files passed and 38 skipped; 2411 tests passed and 118 skipped), the build, the package allowlist, `npm pack --dry-run` and the install smoke check.
- `scripts/regression.sh gateway --openclaw 2026.12.1` passed: 14 files, 29 tests passed and 3 skipped.

Not run live: the follow-up prompt itself. The model never needed it in the runs after the fix, so only the fake cursor-agent tests cover it.

## Review Triage Log

## Auto Run Result
