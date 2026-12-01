---
title: "A failed live try leaves its Gateway running, and every later agent --local turn is refused"
type: 'bugfix'
ticket: '47'
created: '2026-12-01'
status: done
baseline_revision: '7855b422828bc9ca14f11c88a035eb7e1a6acdee'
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

**Problem:** In release dry run 46632584605 (OpenClaw 2026.11.13) images-compaction (e) failed in the host's `sessions compact`; its retry started a second Gateway and mock API without stopping the first try's. The leaked Gateway owned the state root, so every later `agent --local` was refused ("Cannot admit agent --local") and every later Gateway start failed: about 20 unrelated tests in 12 files went red.

**Approach:** The live harness tracks every Gateway and mock API server it starts and stops what a file left behind; `startGateway` refuses a busy port and a Gateway that exits before it answers; the tests that start a mock use one harness helper with piped stderr; images-compaction (e) stops its own Gateway and mock in `finally`, so a retry starts clean.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion stays as strict as before; a test still stops its own processes; the leftover sweep only catches what a test did not stop.

**Never:** Plugin code changes; an expected-red test; skipping images-compaction (e) on 2026.11.

## Implementation Notes

Oneshot: test harness and three live files.

- Host evidence (checked offline with the fake cursor-agent first on PATH and the isolated 2026.11.13): `agent --local` runs under `runWithLocalStateOwner` with `onForeignOwner: "refuse"`, so it is refused whenever a Gateway owns the state root (2026.11.10 does the same; the cascade needed a leak, not 11.13). A second Gateway on the same state exits 78 "Another gateway (pid N) already owns this state directory". The old test code reproduced it: Gateway pid 12191 leaked from try 1, the next `--local` was refused, and Vitest hung on "[vitest-pool]: Timeout terminating forks worker" (backlog 48).
- `test/live/harness.ts`: a `running` set of `{ what, stop, killNow }`; `stopLeftovers()` stops all and returns their names; a `process.once("exit")` hook SIGKILLs what is left (a Gateway's whole process group). `describeLive` (when live) wraps `describe` and registers one `afterAll` before the group's own hooks, so with Vitest's reverse hook order it runs after them, stops the leftovers and warns `live harness: stopped what "<group>" left running: ...`.
- `startGateway`: stops a tracked Gateway of the same port first (an earlier try), throws when the port still answers TCP ("Port N is already in use ..."), registers the Gateway (plain stop, then SIGKILL to its group, 10 s wait), and its health loop accepts an answer only while its own child runs; a child that exits first throws "The isolated Gateway on port N exited (code) before it answered.".
- `startMockApi(requestLog, env)` (new): spawns `MOCK_API_SCRIPT` with stdio `ignore/pipe/pipe`, copies stderr to the worker's, waits for "listening N", registers it, `stop()` = SIGTERM, 5 s, SIGKILL. Used by images-compaction, history-continuity and success-signal instead of their own spawns (the old `stdio: "inherit"` stderr is what kept Vitest from closing its worker).
- `images-compaction.live.test.ts` (e): body in `try/finally`; `finally` stops and clears `gateway` and `mock`; the user's prior `model.primary` and compaction keys are read only on the first try (a retry would read the first try's values); each try has its own session id (`Date.now()`).
- Not fixed here: (e)'s own failure on 2026.11.x (`owner-plugin-not-activatable` in the host's compaction path); it stays red and needs an upstream issue and a ledger entry (owner).
- No CHANGELOG line: tests only.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 5 findings — patch 5
- findings:
  - `[patch]` `startMockApi`: a failed spawn emits only `error`, never `exit`, so `stop`'s unbounded wait hung and the entry stayed in `running`. Changed: `exited` resolves on `error` too (in `startGateway` as well, where a spawn error also counts as gone and is named in the error), and the mock's wait after SIGKILL is bounded (5 s).
  - `[patch]` `startGateway`'s health loop read `gone()` right after the synchronous probe (`spawnSync`), before the event loop could deliver the child's exit. Changed: one `setImmediate` turn between the probe and `gone()`.
  - `[patch]` The `exit` hook's comment claimed to cover a forced stop; Node runs no `exit` handler on SIGTERM or SIGKILL. Changed: `track()` registers, on the first tracked process, an `exit` hook and a SIGTERM handler that kills what is tracked, then re-raises SIGTERM when no other listener handles it; the comment says SIGKILL is covered only by `scripts/run-bounded.sh` (backlog 48).
  - `[patch]` `describeLive` was cast to `typeof describe` without supporting `.skip`, `.only`, `.each`, options or an async factory. Changed: typed `(name: string, factory: () => void) => void`; every call site already uses that form.
  - `[patch]` Stale timings in `startRegressionGateway`'s budget comment and `startGateway`'s JSDoc. Changed: `startGateway`'s `timeoutMs` deadline now counts from the call, the same-port stop (up to 25 s) and the port probe (2 s) included; both comments give the new figures (a failed start's error within about 220 s, under the 300 s hook).

## Verification

**Commands:**
- Offline repro with the fake agent: `PATH=<fakebin>:$PATH OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/images-compaction.live.test.ts -t "(e)"` on old and new code -- expected: old leaks and hangs, new ends with nothing left
- `npx vitest run test/live-tier.test.ts` -- expected: green
- live files on 2026.11.13 (`LIVE_TESTS=... scripts/regression.sh live --openclaw 2026.11.13`) -- expected: no "Cannot admit" and no "did not answer" after (e) fails
- `scripts/ci-check.sh`, `scripts/regression.sh gateway --openclaw 2026.11.13` -- expected: green

**Results (2026-12-01, this worktree):**
- Offline repro (fake agent first on PATH, isolated 2026.11.13): old code leaked Gateway pid 12191 from try 1, the next `--local` was refused, Vitest hung on "Timeout terminating forks worker"; new code: 3 tries each reached `sessions compact`, Vitest exited after 145 s, no process left.
- Live, real Cursor, `LIVE_TESTS="images-compaction walking-skeleton success-signal" scripts/regression.sh live --openclaw 2026.11.13 --turn-cap 60`: 7 passed, 1 failed: images-compaction (e) on all 3 tries with the host's `owner-plugin-not-activatable` (expected, see Implementation Notes); walking-skeleton (`--local`) and success-signal (Gateway, mock API) after it passed, no "Cannot admit", no "did not answer". 10 cursor-agent turns, 515 s; Vitest exited by itself, nothing left running; the key is not in the log.
- `scripts/ci-check.sh` green (plan gate "no plan became finished", typecheck, `npm test` 79 files passed and 35 skipped, 2374 tests passed and 114 skipped, build, allowlist, pack, install smoke `status=loaded`).
- `scripts/regression.sh gateway --openclaw 2026.11.13`: 11 files passed, 24 tests passed, 4 skipped.

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree; context-free quick review (workflow.quick_lenses) by the coordinator; every finding triaged as patch and fixed by the same implementer (see Review Triage Log); `scripts/ci-check.sh` green on the final tree (2382 passed, 114 skipped). Status done. The workflow-side behavior (timeout, cancel-time upload, bounded run) is confirmed by the next release dry run.
