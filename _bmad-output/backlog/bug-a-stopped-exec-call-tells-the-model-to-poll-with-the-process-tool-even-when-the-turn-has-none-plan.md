---
title: "A stopped exec call tells the model to poll with the process tool even when the turn has none"
type: 'bugfix'
ticket: '67'
created: '2026-12-02'
status: done
baseline_revision: '405597fbc4161d0d807c78f16426525ce5f4f248'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick]
review_loop_iteration: 1
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** The call-limit live row ("stops a foreground command that runs past Cursor's 60 s call limit, instead of leaving it running") passed only on its third try in release dry run round 6 (run 46855260646, OpenClaw 2026.12.1, #150). Its first try ended with an empty reply after 240 s. The row denies `process` (`tools.deny`), so `exec` stays in the foreground and the plugin's 55 s deadline stops it. The plugin's tool error always said: start a long command in the background and poll it with the process tool. Cursor's chat store of the red runs shows the model run `exec` again, call `GetDynamicTools`, and read docs, looking for a tool it did not have, until the turn timed out.

**Approach:** The tool error now depends on the turn's tools. `execute` already reads the turn's MCP tool list for the shell note (`exec` and `process`). It now also tells the proxy whether `process` is offered (`McpProxy.setBackgroundTool`). With `process`, the error says the call was stopped and advises the background and the process tool, as before. Without it (or before the list is known), the error says the call was stopped, that no tool in the chat can run it in the background, not to run it again, and to tell the user it was stopped.

</intent-contract>

## Boundaries & Constraints

**Always:** The 55 s deadline, the upstream abort, and the batch handling stay. With `process` offered the advice is the same as before.

**Never:** Read the tool name or arguments in the proxy. Change the live row's assertions. Print or log CURSOR_API_KEY.

## Implementation Notes

- `src/core/mcp-proxy.ts`: `setBackgroundTool(offered)` on `McpProxy` (unset means not offered). `deadlineMessage(ms, backgroundTool)` builds the two texts, and `expiredPayload` takes the flag.
- `src/core/execute.ts` (`openFresh`): `backgroundTool = hostShell && listed includes process`, passed to the proxy and to `shellNote` (which already used it). A reused process reads the turn's tool list too (`promptTurn`, when the process has a proxy that serves the host's `exec`) and sets the flag from it, so a warm chat whose list gains or loses `process` gets the right advice.
- Tests: `src/core/mcp-proxy.test.ts` (the existing deadline test sets the flag; a new test for unset, false and true). `test/exec-tool.test.ts` (the existing deadline test offers `process`; a new test offers `exec` without `process`, red on HEAD, green after). `test/fixtures/stub-mcp-host.ts` gets a `processTool` option. `src/core/execute.test.ts`: a warm process whose list loses and then gains `process` sets the flag on each turn (red on HEAD, green after).
- Docs: `docs/providers/cursor.md` (OpenClaw exec, the deadline paragraph) and `docs/setup.md` (the 55 s row).
- CHANGELOG: one Fixed line.
- Ledger #150: family `call-deadline-advice`, tier live, `fixed = true`.
- MEMORY: one note.

## Verification

**Commands:**
- `npx vitest run test/exec-tool.test.ts src/core/mcp-proxy.test.ts src/core/execute.test.ts` -- expected: green; the new exec-tool and execute tests red on HEAD
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t '#76: a command asked|stops a foreground command'` on OpenClaw 2026.12.1 -- expected: red in 1 of 3 on HEAD, 3 of 3 green after
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.12.1 in `.regression/live-2026.12.1`, pinned cursor-agent, `--retry=0`):**
- Unit: the new `test/exec-tool.test.ts` test red against the HEAD sources (the error named the process tool), green after. The new `src/core/execute.test.ts` warm-process test red against the first version of the fix ("expected undefined to deeply equal [ false ]": the reused path never set the flag), green after. exec-tool, mcp-proxy and execute tests all pass.
- Live before (HEAD, `-t '#76: a command asked|stops a foreground command'`): the call-limit row red in 1 of 3 runs ("expected '' to match", 261 s). Two earlier runs of the row alone failed in setup, not counted: `config set` hit OpenClaw 2026.12.1's "persisted but was not applied to the active Gateway (unclaimed)" right after the Gateway start, which running the #76 row first avoids. A separate observation, recorded in MEMORY with backlog 66.
- Live after: 3 of 3 green (188-218 s per run of both rows).
- `scripts/ci-check.sh` with the three tickets in the tree: all checks passed.
- Review pass (2026-12-02, the five tickets in the tree, OpenClaw 2026.12.1, `--retry=0`, one run each unless said): history-continuity (a), (d), (b) green (155 s); the session-resume row green (120 s); success-signal green (200 s); skills-system-prompt (e) green (179 s); after a main agent entry was made with `agents add` and `agents delete`, the exec-tool plain row green 3 of 3 (133-142 s); the #76 and call-limit rows green (253 s).
- Review pass: the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped (the auth-setup checks not yet shown on 2026.11+, as on HEAD); on 2026.10.3: 14 files, 29 passed, 3 skipped (version-gated: #132, #102, #80).
- Review pass: `scripts/ci-check.sh` passed ("All checks passed."; 2399 unit tests).

## Review Triage Log

- 2026-12-02, quick review pass 1 (coordinator): 2 items for this ticket.
  - Item 6: `setBackgroundTool` was set only in `openFresh`, so a warm process kept the first turn's flag. [patch] the reused path reads each turn's tool list and sets the flag; a new `src/core/execute.test.ts` test covers a warm process whose list loses and gains `process`.
  - Item 7: the second MEMORY note (`config set` answering "unclaimed") is not this ticket's change. [patch] moved to backlog 66's commit as a separate observation; the plan's verification names it as one.

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46855260646. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- Status: done (2026-12-02). Review: quick pass 1 by the coordinator; items 6 and 7 patched (see the log), no deferred items.
- Verification: the new warm-process unit test red before the patch and green after; the #76 and call-limit rows green at `--retry=0`; ci-check passed ("All checks passed."; 2399 unit tests).
