---
title: 'Live checks follow the OpenClaw 2026.11 host changes'
type: 'chore'
ticket: '35'
created: '2026-11-28'
status: 'in-review'
baseline_revision: '03035c924c96d3bf34733a0e32ec6141f3fc06bd'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** On OpenClaw 2026.11.11, the first full live run (epic-regression-gate 4.5) has red checks whose cause is the host, not the plugin:
- `operations`: two model-listing checks.
- `skills-system-prompt` (e): a second chat after a tool list change.
- `history-continuity` (a) to (d) and `session-resume`: assertions on the `cli exec ... historyPrompt=` log line, which 2026.11 no longer writes.

**Approach:** Each check reads a signal both versions give: the Cursor chat store (`acp-sessions/<id>/store.db*`, which holds the prompt text as plain bytes) or a log line that 2026.11 still writes. Where the host's behavior differs, the check is gated by version (`openclawAtLeast2026_11`). The 2026.10.x assertions stay as they were.

## Boundaries & Constraints

**Always:** Each check proves at least what it did before. Each host change is in `docs/providers/cursor.md` and MEMORY. A Vitest retry of a live check uses a new session.

**Never:** Plugin code. Counter a host decision that belongs to the host (AD-5: the session binding is the host's). Touch the #102 areas (`turn-prompt.ts`, `ask-mode-write`).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Listing, Gateway starting | `models.list` gives `UNAVAILABLE`, `"retryable": true` | the check calls it again every 2 s, for up to 60 s | not retryable: returned as is |
| Listing, catalog unreachable (2026.11) | no `cursor-cli` row within 90 s | the check skips and gives the reason | 2026.10.x never skips |
| Tool list change (2026.11) | `tools.deny` set between turns | `cli session reset: provider=cursor-cli reason=prompt-tools`, a second chat with `session/new` | 2026.10.x: one chat, `session/load` |
| No profile, switch from API | a cursor turn after an API turn | one new chat that holds the question and no history opener | 10.x also: `historyPrompt=none` |
| Lost chat with a profile (2026.11) | chat dir removed, Gateway restarted | `CLI session failed, clearing before fresh retry: ... reason=session_expired` | 10.x: `historyPrompt=present` |
| Resume | second turn in the same session | no new chat, and the first chat holds the second question | 10.x also: `useResume` lines |

</intent-contract>

## Code Map

- `test/live/harness.ts` -- `openclawAtLeast2026_11()`.
- `test/live/operations.live.test.ts` -- `refreshModels` retries a retryable UNAVAILABLE. `listingSkip(gateway)`.
- `test/live/skills-system-prompt.live.test.ts` (e) -- the `prompt-tools` reset on 2026.11 or later. Each attempt gets its own session. `tools.deny` is unset first.
- `test/live/history-continuity.live.test.ts` -- chat store helpers (`chats`, `chatHolds`, `newChatsHolding`, `HISTORY_OPENER`) and `expectNoHistoryPrompt`.
  - The wait loop also accepts 2026.11's `cli turn` line.
  - (c) restarts the Gateway after the chat dir is deleted and asserts the fresh-retry line on 2026.11.
- `test/live/session-resume.live.test.ts` -- resume checked on the chat store. The `useResume` lines are checked on 2026.10.x only.
- `docs/providers/cursor.md`, `MEMORY.md`.

## Tasks & Acceptance

**Execution:**
- [x] `operations` listing checks: retry, plus a skip on 2026.11 with no catalog.
- [x] `skills-system-prompt` (e): gated by version, and retry-safe.
- [x] `history-continuity` (a) to (d) and `session-resume`: signals from the chat store. (c): Gateway restart, and the 2026.11 fresh-retry line.
- [x] docs, MEMORY

**Acceptance Criteria:**
- Given 2026.11.11 and 2026.10.3, when the six affected live files run, then they are green, and only the listing checks on 2026.11 without a catalog skip.

## Implementation Notes

- Host changes, each read in the 2026.11.11 `dist` and seen in the run's logs:
  - `resolveCliSessionReuse` invalidates on a `promptToolNamesHash` mismatch (reason `prompt-tools`; 2026.10.3: `reuse-with-drift`).
  - `cli exec` is replaced by `cli turn` (no `useResume` or `historyPrompt` fields).
  - `models.list` gives a retryable UNAVAILABLE while the Gateway starts.
  - With no network to catalog.openclaw.ai, no provider catalog runs. No `acp` run in 60 s of refreshes, also with `models.catalogRefresh.enabled: false`.
- The plugin counters none of these. The session binding is the host's (AD-5). The catalog's reach is the container's network, the same reason model-catalog and one turn-latency check fail here.
- history-continuity (c), lost chat with a profile, on 2026.11.11:
  - The host logs `CLI session failed, clearing before fresh retry: ... reason=session_expired`. `runCliRecovery` (`dist/cli-run-recovery-*.mjs`) writes it only after `shouldRetryFreshCliSessionAfterFailover`, which requires `hasHistoryPrompt`, so it stands for 2026.10's `historyPrompt=present`.
  - `onBeforeFreshCliSessionRetry` then returns false: `clearCliSessionInStore` comes back empty. So no `cli session recovery retry` runs, and the turn ends in `cli terminal failure` (probe: `retry=false; status=1`). It is host-blocked for the user, as on 2026.10.3 (docs, P15).
- history-continuity (c) had a test flaw on every version. Deleting the chat dir did not lose the chat for the warm process, and on 2026.10.3 the next turn answered from memory. The test now restarts the Gateway after the delete.
- Vitest retries rerun the whole `it` with the same `stamp`. success-signal and skills-system-prompt (e) now count their attempts in the session id.
- Not changed: the Gateway's `cli backend "cursor-cli" is missing modelProvider` warning on 2026.11 (noted in MEMORY).
- Files:
  - live tests: `test/live/{harness,operations,skills-system-prompt,history-continuity,session-resume,success-signal}.live.test.ts` (`harness.ts` has no `.live.test`);
  - docs and records: `docs/providers/cursor.md`, `MEMORY.md`.

## Plan Change Log

## Review Triage Log

## Verification

**Commands:**
- `npm test`, `npm run typecheck` -- green
- `LIVE_TESTS="<the six files>" scripts/regression.sh live --openclaw 2026.11.11` and `--openclaw 2026.10.3` -- green

**Results (2026-11-28), live, real cursor-agent 2026.11.11-b912975:**
- 2026.11.11, six files: 29 passed, 2 skipped. The skips are the two listing checks: "OpenClaw 2026.11 lists no cursor-cli model here (its catalog comes from catalog.openclaw.ai)".
- history-continuity again on 2026.11.11, with the fresh-retry assertion in (c): 5 passed.
- 2026.10.3, six files: 31 passed. The listing checks run and pass, and (c) is green with the Gateway restart.
- `npm run typecheck`, `npm test`: green.
