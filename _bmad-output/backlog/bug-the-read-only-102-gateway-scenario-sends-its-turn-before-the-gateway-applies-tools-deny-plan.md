---
title: "The read-only #102 Gateway scenario sends its turn before the Gateway applies tools.deny"
type: 'bugfix'
ticket: '55'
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

**Problem:** In release dry run 46779634792 the Gateway tier on OpenClaw 2026.10.3 was red on "#102: a turn without `exec` and without any tool that changes files gets no note and stays in mode `ask`" (got `mode:agent`, #136). 2026.10.34 and 2026.11.13 passed. The scenario did not skip in round 4: its job log shows it passed (14.3 s); the skipped sibling is the `tools.fs.workspaceOnly` scenario (below 2026.10.9). The scenario has not changed since PR #104.

**Cause:** a race in the scenario. It writes `tools.deny` (every tool that changes files) with `openclaw config set` and sends the turn at once. The Gateway applies a `tools.*` change itself: its watcher sees the write and a hot reload runs after a 300 ms debounce (`resolveGatewayReloadSettings`, `server-reload-managed-*.mjs` on 2026.10.3). Measured locally on 2026.10.3: "config hot reload applied (tools.deny)" 0.29 s after `config set` returned (2.0 s after the file changed). In CI the turn ended 0.6 s after `chat.send` (the run id's time to the reply's); locally the prompt reached the fake 1.4-2.8 s after it, which is why the scenario stayed green here. A turn that starts before the reload gets the old tool list, with OpenClaw's `file_write`, and the plugin then opens the process in mode `agent`, exactly as #102 requires for such a list. So 2026.10.3 gives this turn no `exec` and no writer once the deny is applied, and the plugin picks the right mode for the list it gets: no host behavior to handle per version and no plugin bug.

**Approach:** The scenario waits until the Gateway's `tools.effective` for the session lists no tool that changes files before it sends the turn, and fails with the tools still offered if that does not happen in 30 s. Before the deny it checks that the session lists one, so the wait waits for the deny itself. After the turn it unsets the deny and waits until the tools are back, and fails if they do not come back, so no later scenario runs under the deny. The other scenarios that change `tools.*` wait the same way: the `tools.fs.workspaceOnly` sibling (set and unset; `tools.effective` does not show that setting, so it waits for the Gateway's "config hot reload applied" log line) and history-prompt's `tools.deny ["agents_list"]`. The expected mode and the note check stay.

</intent-contract>

## Boundaries & Constraints

**Always:** The scenario still requires `mode:ask` and no not-read-only note.

**Never:** Change the plugin or the scenario's expectations.

## Implementation Notes

- `test/regression/harness.ts`: `effectiveToolIds(port, sessionKey)` (tool IDs of every `tools.effective` group, or the error; the session must exist, an unknown key is an error) and `waitEffectiveTools(port, sessionKey, holds, timeoutMs = 30_000)` (returns the last answer and `held`). Each poll is one `openclaw gateway call`, a CLI process with `gatewayCall`'s limits (15 s for the call, 15 s more for the process); the deadline is checked between polls, 500 ms apart, so a hanging poll makes the wait longer than `timeoutMs` by up to one call's limits. `tools.effective` exists on 2026.10.3, 2026.10.34 and 2026.11.13; it reads the runtime config (`getRuntimeConfig`), and its cache key holds the config's cache key, so a reload shows at once. `waitConfigApplied(gateway, from, key, timeoutMs = 30_000)` reads the Gateway's log after offset `from` every 100 ms until "[reload] config hot reload applied (...)" names `key` (or its parent: 2026.10.3 logs "(tools.fs)" for a new `tools.fs.workspaceOnly`); it needs a Gateway started with `logFile`.
- Probes (2026-12-02, reverted): `tools.effective` still lists `exec` 32 s after `tools.fs.workspaceOnly` was applied (the setting narrows a CLI turn's tools only when the turn starts), so that scenario waits for the log line. On 2026.10.34 and 2026.11.13 `config set` goes through the Gateway (`config.patch write`), which has applied the change when the command returns; on 2026.10.3 the reload line came 0.4 s after `config set` returned.
- `test/regression/gateway/reply-prompt.regression.test.ts`: the file's Gateway has a log (`logFile: true`). The read-only scenario checks a tool that changes files is listed, waits for the deny, and in `finally` waits for the tools to come back and throws if they do not. The `tools.fs.workspaceOnly` scenario waits for the Gateway's reload line after the set (an assertion) and after the unset (a throw in `finally`). The sibling can skip that check of the opposite: the log offset is taken before the change, so the wait can only see this change.
- `test/regression/gateway/history-prompt.regression.test.ts`: before `tools.deny ["agents_list"]` the session lists `agents_list`; the turn waits until it is gone. The file's `afterAll` unset stays as it was: the Gateway stops right after it.
- Ledger #136: family `scenario-config-reload-race`, tier gateway, `fixed = false` (no plugin change), the scenario `reproduces = false` with a `no_test_reason` (the race could not be forced here; the evidence is the CI log and the measured reload delay), as #134 did.
- MEMORY: one line on `tools.*` changes and the reload delay.
- Decision: no CHANGELOG line (test-only change).
- Decision: no expectation changed, so nothing was put to the owner first (the issue asked to be told before any expectation change).
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the scenario, not the plugin: it sent its turn before the Gateway applied `tools.deny` (0.29 s reload delay on 2026.10.3, CI turn over in 0.6 s), and the plugin picked the right mode for the tool list that turn got.

## Verification

**Commands:**
- `scripts/regression.sh gateway --openclaw 2026.10.3` (and 2026.10.34, 2026.11.13) -- expected: green
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree):**
- Before (HEAD): the full tier on 2026.10.3 green (28 passed, 3 skipped); the scenario never went red here. Probes (reverted): the reload timing above; a turn sent the moment the config file held the deny reached the fake 2.8 s later, still 0.7 s after the reload, so the CI order could not be forced here.
- After: the reply-prompt file on 2026.10.3 green (5 passed, 1 skipped). Full tiers green: 2026.10.3 28 passed, 3 skipped; 2026.10.34 29 passed, 2 skipped; 2026.11.13 28 passed, 3 skipped (the scenario 12.7 s there).
- `scripts/ci-check.sh` with the fix wave's three tickets (55, 56, 57) in the tree: all checks passed.
- After the quick review's patches: see the Auto Run Result.

## Review Triage Log

| # | Finding (quick review, coordinator) | Severity | Verdict | Route |
|---|---|---|---|---|
| 1 | Ledger #136 claims `reproduces = true`, but the race was never forced here | medium | accepted | patched: `reproduces = false` with a `no_test_reason` (CI log, measured 0.29 s reload delay), as #134 |
| 2 | The `finally` cleanup ignores `waitEffectiveTools`' result, so a later scenario could run under the deny | medium | accepted | patched: the cleanup throws, naming the tools still missing, when they do not come back |
| 3 | The same race hits the other scenarios that change `tools.*` | medium | accepted | patched: the `tools.fs.workspaceOnly` sibling waits after its set (assertion) and its unset (throw) for the Gateway's reload log line, since `tools.effective` does not show that setting (probed); history-prompt checks `agents_list` is listed, then waits until the deny removed it. The sibling has no check of the opposite: its log offset is taken before the change, so the wait sees only this change |
| 4 | `waitEffectiveTools`' doc and the plan suggest the wait ends at `timeoutMs`, but each poll spawns the CLI | low | accepted | patched: the doc comment and Implementation Notes say each poll is one CLI call with its own limits, the deadline is checked between polls, and the worst case is longer than `timeoutMs` by up to one call's limits |
| - | Process: an unreproduced issue and a test-only fix are the owner's decision (implement.md Regression issues items 2 and 3) | medium | accepted | a `Decision:` line in this plan and the ticket; the coordinator asks the owner |

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46779634792. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- 2026-12-02: the coordinator's quick review (items 1-4 and the process note) patched in the same worktree; see the Review Triage Log. Review: quick, run by the coordinator; every finding accepted and patched.
- Probes (reverted): `tools.effective` needs an existing session; it does not show `tools.fs.workspaceOnly`; the "config hot reload applied" line comes 0.4 s after `config set` on 2026.10.3 and before it returns on 2026.10.34 and 2026.11.13.
- Checks after the patches: the reply-prompt file on 2026.11.13 (6 passed) and 2026.10.3 (5 passed, 1 skipped: the workspaceOnly sibling's version gate); history-prompt on 2026.11.13 (1 passed); the full Gateway tier on 2026.10.3 (13 files, 28 passed, 3 skipped) and 2026.11.13 (13 files, 28 passed, 3 skipped).
- `scripts/ci-check.sh` with all three tickets' patches in the tree: all checks passed. `node scripts/plan-gate.mjs` on this plan: ok (done).
- Status: done. Decision pending with the owner: test-only fix of an unreproduced regression issue (Implementation Notes).
