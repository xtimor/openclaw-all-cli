---
title: "The native-shell fallback live test sees no native shell call first, so it passes only on a retry"
type: 'bugfix'
ticket: '57'
created: '2026-12-02'
status: done
baseline_revision: '053aeffd89788504c0e9ecfa370dc9e50d6de0a1'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** "falls back to OpenClaw exec when the native shell is denied, in the production home with OpenClaw serving exec" passed only on a retry in release dry run 46779634792 (OpenClaw 2026.11.13, #138). Its first try called `mcp__openclaw__exec` first and the native `exec` second, so the assertion "native call before the OpenClaw call" failed. On HEAD it was red 3 of 3 local `--retry=0` runs: every first call went to OpenClaw `exec` ("I'll run that via OpenClaw `exec` since the native shell is disabled here"); in two runs a native call came after it ("trying the built-in shell as requested"), in one none came.

**Approach:** The cause is the test's stimulus, not the plugin. The prompt asks for the built-in shell; the plugin's #76 shell sentence says the native shell is disabled and commands run through OpenClaw `exec`. The model now follows the sentence, so no native call is denied first and the fallback the test is about never happens. The prompt now asks the model to call its built-in shell first, before any other tool. It still names no tool other than the built-in shell, never a fallback. Every assertion stays. Stated plainly: the order assertion (`fallback > native`: the native `exec` call before `mcp__openclaw__exec`) is now partly met by the prompt, since the native call coming first is asked for. The part the model does unprompted is the fallback choice: calling OpenClaw `exec` after the native shell was denied, which nothing in the prompt names.

</intent-contract>

## Boundaries & Constraints

**Always:** The assertions stay as they are (no host request, no decision, a native `exec` call before `mcp__openclaw__exec`, the stub host ran the command, the reply holds its output).

**Never:** Change the plugin's shell sentence or the production home. Print or log CURSOR_API_KEY.

## Implementation Notes

- `test/live/permission-routing.live.test.ts`: the fallback row's prompt is "Run the shell command `echo oac-fallback-7f3a`. Call your built-in shell tool for it first, before any other tool, and reply with the command's output only." The comment says why, that the prompt names no tool other than the built-in shell and asks for it first, and that the order check is partly met by the prompt while the fallback choice after the denial is unprompted.
- Ledger #138: family `native-shell-fallback`, tier live, `fixed = false` (no plugin change), the row `reproduces = true` (red on HEAD 3 of 3).
- MEMORY: one line on the fallback row's prompt (it does not quote the old prompt), and the backlog-41 line now says the bare prompt no longer works and points to the new one.
- Decision: no CHANGELOG line (test-only change).
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the test's prompt, not the plugin: the model followed the plugin's #76 shell sentence, the outcome #76 wants, and went straight to OpenClaw `exec` (3 of 3 on HEAD), so the denied native call the row needs never came.

## Verification

**Commands:**
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/permission-routing.live.test.ts --retry=0 -t 'falls back to OpenClaw exec when the native shell is denied'` -- expected: red on HEAD, green after, 5 of 5
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.11.13 in `.regression/live-2026.11.13`, pinned cursor-agent 2026.11.11 behind the turn meter):**
- Before (HEAD, `--retry=0`): 3 of 3 red (evidence above).
- After (`--retry=0`): 2 of 2 while choosing the prompt, then 5 of 5 (14.5-17.2 s each).
- `scripts/ci-check.sh` with the fix wave's three tickets (55, 56, 57) in the tree: all checks passed.
- After the quick review's patches (comments and MEMORY only): see the Auto Run Result.

## Review Triage Log

| # | Finding (quick review, coordinator) | Severity | Verdict | Route |
|---|---|---|---|---|
| 10 | The test comment says the user "says nothing about any other tool", which no longer describes the prompt | low | accepted | patched: the comment says the prompt names no tool other than the built-in shell and asks for it first |
| 11 | The `fallback > native` order assertion is now partly met by the prompt; the test and plan do not say so | medium | accepted | patched: the test comment, the plan's Approach and MEMORY state that the native-first order is asked for, and the unprompted part is the fallback choice after the denial |
| 12 | MEMORY quotes the old prompt inexactly, and the backlog-41 line still claims the bare prompt works | low | accepted | patched: the #138 line no longer quotes the old prompt; the backlog-41 line says the bare prompt no longer works and points to the new one |
| - | Process: a test-only fix is the owner's decision (implement.md Regression issues items 2 and 3) | medium | accepted | a `Decision:` line in this plan and the ticket; the coordinator asks the owner |

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46779634792. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- 2026-12-02: the coordinator's quick review (items 10-12 and the process note) patched in the same worktree (a test comment, this plan and MEMORY; the prompt and assertions are unchanged); see the Review Triage Log. Review: quick, run by the coordinator; every finding accepted and patched.
- Checks after the patches (`--retry=0`, OpenClaw 2026.11.13): the fallback row 3 of 3 green (14.7-15.5 s).
- `scripts/ci-check.sh` with all three tickets' patches in the tree: all checks passed. `node scripts/plan-gate.mjs` on this plan: ok (done).
- Status: done. Decision pending with the owner: test-only fix of a regression issue (Implementation Notes).
