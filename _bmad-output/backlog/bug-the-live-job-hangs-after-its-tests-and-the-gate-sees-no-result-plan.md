---
title: "The live job hangs after its tests, and the gate sees no result"
type: 'bugfix'
ticket: '48'
created: '2026-12-01'
status: in-review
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

**Problem:** Release dry run 46632584605: Vitest wrote its JSON report and then hung 29 minutes until `timeout-minutes: 120` cancelled the live job; no result, no logs, and the gate could not tell why T4 was missing.

**Approach:** Run the live Vitest under a watchdog (`scripts/run-bounded.sh`) that stops it a grace time after the run ended or at a budget, with every process it started, and fails the result with the reason (`regression-result.mjs --stopped`); give the job a `timeout-minutes` above that budget and upload its logs also on cancel. Backlog 47 removes the leak that caused this hang; this ticket makes any later one end with a result.

</intent-contract>

## Boundaries & Constraints

**Always:** The tier's result is failed whenever the watchdog stopped Vitest, even when every test passed; the watchdog passes the command's own exit code through otherwise; the key never reaches the watchdog's output.

**Never:** Change the turn cap, the key handling or scrubbing, or the gate's rules.

## Implementation Notes

Oneshot: one new script, the tier's call, the result writer, the workflow, tests and docs.

- Host evidence (Vitest 5.0.5, offline repro of backlog 47 with the old code): `runner.stop()` of the forks pool waits for `streamFlushed(fork.stdout/stderr)`; the mock API spawned with `stdio: [.., .., "inherit"]` held the worker's stderr, so pool close never returned ("[vitest-pool]: Timeout terminating forks worker", process alive after "JSON report written"). The CI log of 46632584605 ends the same way.
- `scripts/run-bounded.sh <budget-s> <grace-s> <end-marker> <reason-file> -- cmd...` (new): runs the command in the background with `OAC_BOUNDED_RUN=<unique tag>`; polls once a second; stops it when `<end-marker>` has existed `grace` seconds or the run is `budget` seconds old: SIGTERM, 5 s, SIGKILL to the process tree (`pgrep -P`) and every process whose `/proc/<pid>/environ` holds the tag (a Gateway in its own process group, also once orphaned). The same sweep runs after a command that exited by itself. Writes one reason line and exits non-zero when it stopped the command; otherwise the command's code; 2 on usage.
- End marker: the tries file. `test/live/tries-reporter.ts` writes it in `onTestRunEnd`, after the JSON reporter (reporters run in order), so it exists only once the run is over.
- `scripts/regression.sh`: `LIVE_BUDGET_MINUTES` (default 105) and `LIVE_EXIT_GRACE_SECONDS` (default 120), validated with the turn cap; the live Vitest runs through `run-bounded.sh`; a non-empty `stopped.txt` adds `--stopped "live tier: Vitest <reason>"` and forces a non-zero status. Header and usage updated.
- `scripts/regression-result.mjs`: `--stopped <reason>` appends the reason to `failed` and turns a passed result into failed.
- `.github/workflows/regression.yml` `live` job: `timeout-minutes` 130 (was 120), tier step env `LIVE_BUDGET_MINUTES: "105"`; "Collect the failure logs" and its upload run on `failure() || cancelled()`. Why 130: one full run measured 86 min (MEMORY.md); 105 min of tests plus about 25 for setup (install, build, cursor-agent), the token reader (60 s wait) and the post steps keeps the job under its limit, so the watchdog, not GitHub, ends a stuck run. The previous 120 left no room once the tests ran long.
- `test/live-tier.test.ts`: the result writer fails a stopped run with its reason; `run-bounded.sh` passes the exit code through, stops after the end marker (with a child), stops at the budget, and kills a detached leftover by its tag (skipped without `/proc`).
- Docs: `docs/release.md` live paragraph (budget, grace, 130 minutes, logs on cancel, the run), `docs/setup.md` Develop (the two variables); `MEMORY.md`.
- No CHANGELOG line: CI and tests only.

## Verification

**Commands:**
- `npx vitest run test/live-tier.test.ts test/release-workflow.test.ts test/regression-job-script.test.ts` -- expected: green
- `scripts/ci-check.sh` -- expected: green
- a live run through `scripts/regression.sh live` -- expected: Vitest exits by itself, no `stopped.txt`, nothing tagged left
- Not verifiable here: the job's behavior on GitHub (the next release dry run).

**Results (2026-12-01, this worktree):**
- `npx vitest run test/live-tier.test.ts test/release-workflow.test.ts test/regression-job-script.test.ts`: 48 passed (5 new).
- The live runs below went through `run-bounded.sh` via `scripts/regression.sh live`: Vitest exited by itself each time, no `stopped.txt`, no process left.
- Offline with the old leak (backlog 47 repro): the watchdog stops the hung Vitest; covered by the unit tests (end marker plus child, budget, tagged detached leftover).
- `scripts/ci-check.sh` green (plan gate "no plan became finished", typecheck, `npm test` 79 files passed and 35 skipped, 2374 tests passed and 114 skipped, build, allowlist, pack, install smoke `status=loaded`).
- `scripts/regression.sh gateway --openclaw 2026.11.13`: 11 files passed, 24 tests passed, 4 skipped.
