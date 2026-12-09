---
id: 75
type: bug
title: "The per-turn usage live test fails on a Cursor ledger 500, and its retries reuse the failed try's chat"
parent: none
covers: []
after: [74]
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# The per-turn usage live test fails on a Cursor ledger 500, and its retries reuse the failed try's chat

## Description

Release dry run 48361730411 on OpenClaw 2026.12.6 was red on T4 live in both tests of `test/live/usage.live.test.ts` (P16). Issues #160 and #161.

## Cause (from the CI log)

- Try 1 of the first test: the turn ran, then the test's own ledger read got `GetFilteredUsageEvents` HTTP 500 (`expected 500 to be 200`, `ledgerEvents` line 49). The plugin's reader treats a 5xx as transient (`LedgerError` "transient" in `src/adapters/cursor/usage.ts`); the test's reader does not.
- Tries 2 and 3: `expected 0 to be greater than 0` on `fresh.length`. The OpenClaw session id is fixed for the describe block, so the retry resumed try 1's Cursor chat and no new ACP session appeared.
- The second test then failed on `acpSession` "" (#161), a follow-on of the first.

Not a plugin defect and not OpenClaw 2026.12.6 specific.

## Acceptance Criteria

1. **Transient ledger errors are retried** by the test's reader (5xx and network errors, a few tries with backoff); any other status still fails.
2. **Each try of the first test starts its own OpenClaw session**, so a retry checks a fresh chat; the second test counts only ledger events after the last one it has seen of that chat.
3. **Not weaker**: every comparison with the ledger stays as on HEAD; `usage.live.test.ts` passes live on 2026.12.6.

## Boundaries

- Must not change: the plugin; the field-by-field ledger comparison.
- Never print or log CURSOR_API_KEY.

## References

- issues — #160, #161
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/48361730411, job "live / live (latest = 2026.12.6)"
- code — test/live/usage.live.test.ts, src/adapters/cursor/usage.ts

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28). Test-only fix with evidence (owner decision 2026-12-02).
