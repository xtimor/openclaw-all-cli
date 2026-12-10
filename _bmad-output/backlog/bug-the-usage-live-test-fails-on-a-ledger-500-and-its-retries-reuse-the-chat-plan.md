---
title: "The per-turn usage live test fails on a Cursor ledger 500, and its retries reuse the failed try's chat"
type: 'bugfix'
ticket: '75'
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
context: [bug-the-usage-live-test-fails-on-a-ledger-500-and-its-retries-reuse-the-chat.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 48361730411 both P16 usage live tests were red on OpenClaw 2026.12.6. Issues #160 and #161.

**Approach:** Read the cause from the CI log; make the test's own ledger reader as tolerant as the plugin's (5xx is transient), and make every try of the first test independent of the try before. The ledger comparison stays.

</intent-contract>

## Boundaries & Constraints

**Always:** The field-by-field comparison with Cursor's ledger and every other assertion stay.

**Never:** Change the plugin; print or log CURSOR_API_KEY.

## Implementation Notes

**Cause (from the CI log of job "live / live (latest = 2026.12.6)").** Try 1 of the first test: the turn passed, then the test's `ledgerEvents` got `GetFilteredUsageEvents` HTTP 500 (`expected 500 to be 200`). Tries 2 and 3: `expected 0 to be greater than 0` on `fresh.length`: `openclawSession` was fixed for the describe block, so the retry resumed try 1's Cursor chat and no new ACP session folder appeared. The second test then failed on `acpSession` "" (#161). The plugin's reader treats a 5xx as `LedgerError` "transient" (`src/adapters/cursor/usage.ts`).

**Change (test-only).** `test/live/usage.live.test.ts`: `postLedger` retries a 5xx or a network error up to 5 tries (1, 2, 4, 8 s apart) and returns any other status as is; both ledger calls use it. The first test makes a new OpenClaw session id (and clears `acpSession`) on every try. The second test counts only ledger events after the latest one already seen for the chat, so a retry of it compares only its own turn.
- Ledger #160 and #161: family `live-usage-ledger`, tier live, `fixed = false`, `reproduces = false` with `no_test_reason` (Cursor's 500 cannot be forced from here).
- MEMORY: one line on the ledger's occasional 500.
- Decision: no CHANGELOG line (test-only).

## Verification

**Results (2026-12-09, OpenClaw 2026.12.6, `LIVE_TESTS="test/live/usage.live.test.ts" scripts/regression.sh live --openclaw 2026.12.6`):**
- Both tests passed on the first try (29.1 s, 38.2 s).
- Retry path: with a temporary forced failure of the first try after its turn (not committed), the first test passed on its retry with a fresh session (53.6 s, retry x1) and the second test passed (34.1 s).
- `scripts/ci-check.sh` (plan gate, typecheck, `npm test`: 2415 passed, 118 skipped, build, package checks, install smoke): green.

## Review Triage Log

| # | Finding (quick review in this session, no subagents) | Severity | Verdict | Route |
|---|---|---|---|---|
| 1 | A ledger that lags could miss the earlier try's events in the second test's `after` | low | accepted as is | the first test already waited for its events (`eventsFor`), and `firstLatest` stays the floor |
| 2 | Retrying a 5xx could hide a real ledger change | low | accepted as is | a changed endpoint answers 4xx (the plugin's "changed"), which still fails at once |

## Auto Run Result

Status: done. Review ran in this session (quick, no subagents). Cause: a Cursor ledger 500 on the test's own read, then retries in the same OpenClaw session. Test-only fix; both tests green live on 2026.12.6, and the retry path checked with a forced failure.
