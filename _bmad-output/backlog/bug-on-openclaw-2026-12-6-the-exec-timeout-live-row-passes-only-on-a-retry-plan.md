---
title: "On OpenClaw 2026.12.6 the exec timeout live row passes only on a retry: the timeout returns a running handle"
type: 'bugfix'
ticket: '76'
created: '2026-12-09'
status: done
baseline_revision: '36d2f1cd5fc7a194eb5756080740e8635ebaeecc'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 1
followup_review_recommended: false
context: [bug-on-openclaw-2026-12-6-the-exec-timeout-live-row-passes-only-on-a-retry.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 48361730411 the live row "kills a command that exceeds the exec timeout and reports the timeout to the model" passed on OpenClaw 2026.12.6 only on its retry: the first try's 20 s script ran to its end. Issue #162.

**Approach:** Reproduce on 2026.12.6 and log what the model sent to exec. Fix where the cause is: the plugin if it changes the call, the test if the host changed what a timeout means.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion of the row stays (started, never finished, the reply names the timeout). Older hosts run the row as on HEAD.

**Never:** Change the plugin's exec relay; print or log CURSOR_API_KEY.

## Implementation Notes

**Evidence (2026-12-09, OpenClaw 2026.12.6, `LIVE_TESTS="test/live/exec-tool.live.test.ts -t exceeds" scripts/regression.sh live --openclaw 2026.12.6`, a temporary turn-meter probe that logged ACP tool-call inputs; not committed).** 7 runs: the first try failed in 2 (the script's `finished` file existed). Every first exec call was `{command: "sh .../timeout-0.sh", timeoutSeconds: 3}` (some with a `title`), no `awaitResults`. It returned a running handle after about 3.5 s. In 5 runs the model killed it with `process kill` and re-ran with `awaitResults: true` ("Command timed out after 3 seconds"); in 2 it called `sessions_yield` ("ending the turn so its exit can wake this conversation") and the command finished.

**Cause (host change, no plugin defect).** OpenClaw 2026.12.6 added `resolveExecLifetime(timeoutSeconds, default, continuation)` (`dist/exec-tool-timeout-*.mjs`; absent in 2026.12.1-2026.12.5): with continuation available (`process` offered, no `awaitResults`, not `background`) and `timeoutSeconds` below the configured default it returns `{killAfterSec: default, returnAfterMs: timeoutSeconds*1000}`. So the timeout no longer kills; it only returns a handle.

**Change (test-only).** `test/live/exec-tool.live.test.ts`: `EXEC_TIMEOUT_RETURNS_HANDLE_FROM = "2026.12.6"`; from that version the row sets `tools.deny: ["process"]` for its tries and unsets it after, so the host's timeout is a kill timeout again. `setConfigOnceClaimed` sends that config change again (up to 5 times, 2 s apart) while the Gateway refuses it as "not applied to the active Gateway (unclaimed)", which 2026.12.x does right after a Gateway start (seen here when the row ran alone: the first 4 fixed runs passed only on retry for that reason); any other failure fails at once.
- Ledger #162: family `exec-timeout`, tier live, `fixed = false`, the row with `reproduces = true`.
- MEMORY: one line on `resolveExecLifetime`.
- Decision: no CHANGELOG line (test-only). The host behavior change for users (a short `timeoutSeconds` returns a handle while `process` is offered) is OpenClaw's design, already covered by "timeout ... OpenClaw's" in the P8 parity note.

## Verification

**Results (2026-12-09, OpenClaw 2026.12.6):**
- Before: first try red in 2 of 7 runs (above).
- With `tools.deny` only: 4 of 4 runs passed on the retry; every first try failed on `config set tools.deny` "unclaimed" right after the Gateway start.
- Final change: 3 of 3 runs passed on the first try (56.2 s, 56.1 s, 56.0 s).
- `scripts/ci-check.sh` (plan gate, typecheck, `npm test`: 2415 passed, 118 skipped, build, package checks, install smoke): green.

## Review Triage Log

| # | Finding (quick review in this session, no subagents) | Severity | Verdict | Route |
|---|---|---|---|---|
| 1 | Hiding `process` changes what the row covers on 2026.12.6 | low | accepted as is | the row checks that the host's kill timeout reaches the model through the plugin; with `process` offered the host no longer kills by design |
| 2 | "No change" from the retried `config set` might not mean the Gateway applied it | low | accepted as is | the row's own assertion (killed at 3 s, reply names the timeout) fails if `process` stayed offered and the model let it run |

## Auto Run Result

Status: done. Review ran in this session (quick, no subagents). Cause: OpenClaw 2026.12.6's `resolveExecLifetime` turns a short `timeoutSeconds` into a running handle while `process` is offered. Test-only fix; 3 of 3 first tries green on 2026.12.6.
