---
title: 'Live checks follow the OpenClaw 2026.11 host changes'
type: 'chore'
ticket: '35'
created: '2026-11-28'
status: blocked
baseline_revision: '03035c924c96d3bf34733a0e32ec6141f3fc06bd'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick, quick, quick]
review_loop_iteration: 3
context: []
warnings: []
deferred: []
blocked_at: "2026-11-29"
blocked_reason: "upstream OpenClaw clearCliSessionInStore (bug 36 host half); owner decision pending"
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
- The Gateway's `cli backend "cursor-cli" is missing modelProvider` warning, first left alone here, became bug 37 (#110, its own plan).
- The listing checks skip on 2026.11 only when no cursor-cli row appears in 90 s and the Gateway's own log has `remote model catalog refresh failed`; the test's fetch of the catalog URL (`models.catalogRefresh.url`, trimmed, the last JSON-string line of `config get`, else the default) is only added to the skip text. No row without that log line fails (review pass 2, item 12).
- Files:
  - live tests: `test/live/{harness,operations,skills-system-prompt,history-continuity,session-resume,success-signal}.live.test.ts` (`harness.ts` has no `.live.test`);
  - docs and records: `docs/providers/cursor.md`, `MEMORY.md`.

## Plan Change Log

- 2026-11-29: the acceptance criterion (the six live files green) is not met: history-continuity (c) is red on 2026.11.11 and 2026.10.3, and stays red until OpenClaw fixes the host half of bug 36 (#109). The check stays as it is (not weakened, skipped, or worked around); how to carry it is the owner's decision.

## Review Triage Log

### 2026-11-28 — Review pass 1 (quick, two reviewers, triaged by the coordinator)
- `[high]` `[patch]` (1) history-continuity (c) only printed the user-visible outcome. It now asserts it: the next turn answers with the fact, a new chat holds the history prompt, and a later turn works. It is red on 2026.10.3 and 2026.11.11. The cause has a plugin half (fixed, bug 36) and a host half (OpenClaw's stale-entry check, reported). See plan 36.
- `[medium]` `[patch]` (2) skills-system-prompt (e) on 2026.11 passed while the new chat had no context. It now asserts the continuity note on the new chat's first prompt (on 2026.10 the resumed chat gets none), with a new test name and header. The docs say what the user loses. Probe (fake agent): the note is sent. The host's history prompt is sent only with an api_key profile. Not a plugin bug.
- `[medium]` `[patch]` (3) The negative history-prompt check rested on an unvalidated probe. A new step (b2) on 2026.11 with a profile: a tool list change sends the host's history prompt to a new real Cursor chat, and the chat store holds HISTORY_OPENER and the fact (green on 2026.11.11). On 2026.10 the log line backs the negative.
- `[medium]` `[patch]` (4) `listingSkip` skipped without checking its cause. It now fetches the catalog URL and skips only when that fails, giving the reason and the elapsed time. A Gateway that lists nothing while the catalog answers fails. The `missing modelProvider` warning is bug 37 (fixed).
- `[low]` `[patch]` (5) (c) leftovers: `await stopped.stop()` moved inside the try, and the shared `chatStore`/`chats()`/`newChatsHolding` helpers used.
- `[medium]` `[patch]` (6) docs/providers/cursor.md, Models: the 2026.11 retryable UNAVAILABLE at start, and no models (and no plugin listing) without catalog.openclaw.ai.
- `[medium]` `[patch]` (7) ledger: #107 added. Bug 40's two tests moved from #75 into a new #108 entry. CHANGELOG links added.

### 2026-11-29 — Review pass 2 (quick, triaged by the coordinator; items for this plan)
- `[medium]` `[patch]` (12) `listingSkip` now rests on the Gateway's own `remote model catalog refresh failed` log line (each Gateway of the file gets a log file); the test's catalog fetch is context only. The configured URL is trimmed and read from the last JSON-string line of `config get`, so a log line before it does not lose it.
- `[low]` `[patch]` (13) MEMORY and these notes: the listing skip statement and the "not acted on" modelProvider note fixed (now bug 37).
- (14) ticket files for 34 and 40 now name #107 and #108. Recorded: AC not met while (c) is red (Plan Change Log).

### 2026-11-29 — Review pass 3 (quick, triaged by the coordinator; items for this plan)
- `[low]` `[patch]` (1) Frontmatter marked blocked with `tickets.py mark backlog 35 blocked --blocked ...`, matching the Auto Run Result.

## Verification

**Commands:**
- `npm test`, `npm run typecheck` -- green
- `LIVE_TESTS="<the six files>" scripts/regression.sh live --openclaw 2026.11.11` and `--openclaw 2026.10.3` -- green

**Results (2026-11-28), live, real cursor-agent 2026.11.11-b912975:**
- 2026.11.11, six files: 29 passed, 2 skipped. The skips are the two listing checks: "OpenClaw 2026.11 lists no cursor-cli model here (its catalog comes from catalog.openclaw.ai)".
- history-continuity again on 2026.11.11, with the fresh-retry assertion in (c): 5 passed.
- 2026.10.3, six files: 31 passed. The listing checks run and pass, and (c) is green with the Gateway restart.

**Results after review pass 1 (2026-11-28), plugin sha256 1d1761a4:**
- Live, history-continuity + skills-system-prompt + session-resume:
  - 2026.11.11: 15 passed, 1 failed, (c) (host half of bug 36).
  - 2026.10.3: 14 passed, 1 skipped ((b2), 2026.11 only), 1 failed, (c), same cause.
  - Usage ledger: 23 and 21 Cursor events.
- Live operations `-t listing`:
  - 2026.11.11: both skipped (the catalog fetch failed, a proxy refusal in about 300 ms).
  - 2026.10.3: both passed.
- Gateway tier: `latest` 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped. `npm test`: 2207 passed.
- `npm run typecheck`, `npm test`: green.

**Results after review pass 2 (2026-11-29), plugin sha256 82cdff69:**
- Live operations `-t listing`: 2026.11.11 both skipped on the Gateway's own line ("remote model catalog refresh failed; next check in 6 hours ..."); 2026.10.3 both passed.
- Live history-continuity + session-resume: (c) red on both versions (host half of bug 36), everything else green.

## Auto Run Result

Status: blocked
Blocking condition: upstream OpenClaw clearCliSessionInStore (bug 36 host half); owner decision pending
Review: review passes 1 (quick, two reviewers), 2 and 3 (quick, triaged by the coordinator); all items patched. The acceptance criterion is not met while history-continuity (c) is red (it needs the upstream fix).
