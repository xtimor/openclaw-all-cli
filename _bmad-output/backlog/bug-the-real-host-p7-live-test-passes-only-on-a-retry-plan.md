---
title: "The real-host P7 live test passes only on a retry"
type: 'bugfix'
ticket: '54'
created: '2026-12-01'
status: done
baseline_revision: '511214724919f4b7db138a2c9d16a0d4d3af9ce0'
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

**Problem:** P7 "answers from an OpenClaw tool call in two turns of one session" passed only on a retry in release dry run 46723236936 (OpenClaw 2026.11.13, #134). Vitest prints no error for a try that a retry fixed, and the run's artifacts could not be downloaded here (blob host not allowed), so the first try's error is unknown. The timing says it failed fast. On HEAD the test passed 7 of 7 local `--retry=0` runs; its turns summed about 41k tokens. Suspected cause, not proven: the #133 mechanism (an `agent --local` tool turn whose summed usage passes 200k fails on the post-turn compaction).

**Approach:** The change is diagnostic. Backlog 52's plugin change removes the suspected cause, but that is not shown. The next run must show a retried test's first error: the tries reporter records it (`firstTry`, one line that is never empty, key replaced), and the live result's `neededRetries` entry ends with it, which the workflow's summary already prints.

</intent-contract>

## Boundaries & Constraints

**Always:** The test's assertions stay. The tries file's other fields keep their meaning.

**Never:** Print or log CURSOR_API_KEY. Change the live retry count.

## Implementation Notes

- `test/live/tries-reporter.ts`: `firstTry` on every passed row with `retryCount > 0`, from `result().errors[0]` (Vitest keeps earlier tries' errors on a passed test; checked with a scratch flaky test). The text is the message's first non-empty line, else the error's name, else "(no message)", so it is never lost.
- `scripts/regression-result.mjs`: carries `firstTry` on `tests` rows (documented in its header) and appends it to the `neededRetries` entry.
- `test/live-tier.test.ts`: the reporter test adds four tests that pass on their second try (a key in the message, a blank first line, an empty message with a name, an error with neither) and checks a first-try pass has no `firstTry`; the result test adds a retried row with a key in `firstTry`.
- Ledger #134: family `p7-real-host-flake`, `fixed = false`, the P7 live test `reproduces = false`, with a `no_test_reason`. The ledger schema defines `fixed` as "false when the issue was closed with no plugin change that fixes it"; the reporter is no plugin change and backlog 52's change is not shown to fix this flake, so `fixed = true` would claim more than is known. The comment says the change is diagnostic.
- MEMORY: the `firstTry` sentence of the tool-turn note.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- `[patch]` (9) Ledger #134: neutral family `p7-real-host-flake`, P7 `reproduces = false`, `no_test_reason` added (the ledger test requires a reason or a plan when no test reproduces at the bug's tier). `fixed = false` rather than true: the schema reserves `true` for a plugin change that fixes the bug, and the comment says the change is diagnostic. Flagged to the coordinator.
- `[patch]` (10) `firstTry` is never lost: first non-empty line, then the error's name, then "(no message)". Three cases added; they are red with the earlier first-line-only code.
- `[patch]` (11) Comments: "four small files" in `test/live-tier.test.ts`; `firstTry` documented in the `scripts/regression-result.mjs` header; the long docblock and field comment in `tries-reporter.ts` re-wrapped.
- The #134 and `firstTry` MEMORY text moved out of backlog 52's commit into this one (review item 2).

## Verification

**Commands:**
- `npx vitest run test/live-tier.test.ts` -- expected: green; the changed tests red on HEAD's reporter and result writer, and the fallback cases red without the fallback
- With the live setup of backlog 53: `npx vitest run test/live/mcp-proxy.live.test.ts -t "answers from an OpenClaw tool call in two turns of one session" --retry=0` -- expected: green every run
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Before (HEAD, live, `--retry=0`): 7 of 7 passed; the CI failure did not reproduce.
- After (live, `--retry=0`, 5 runs with backlog 52's plugin): 5 of 5 passed (68-79 s each). Not rerun after the review patches, which touch only the reporter and the result writer.
- `test/live-tier.test.ts`: 29 of 29; the two changed tests red on HEAD's reporter and result writer; the three fallback cases red with first-line-only `firstTry`.
- `scripts/ci-check.sh` on the final tree: green (2392 passed, 117 skipped).
- Doubt: the first try's cause in CI stays unknown; the next live run's `neededRetries` will name it if it recurs.

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (fix wave after release dry run 46723236936). The coordinator ran a quick review; all three findings were applied as patches (see Review Triage Log). Status done.
