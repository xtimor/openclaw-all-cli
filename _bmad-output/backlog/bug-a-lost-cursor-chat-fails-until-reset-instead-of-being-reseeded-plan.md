---
title: "A lost Cursor chat fails until /reset instead of being reseeded from OpenClaw's history"
type: 'bugfix'
ticket: '36'
created: '2026-11-28'
status: 'in-review'
baseline_revision: 'ba790386'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: 'self'
review_source: 'auto'
lenses_ran: [self-review]
review_loop_iteration: 0
context: []
warnings: ['The user-visible outcome also needs an OpenClaw fix (host half); the live check (c) stays red until then.']
deferred: []
---

<intent-contract>

## Intent

**Problem:** A `cursor-cli` chat whose native Cursor session is lost, with an api_key profile, fails on every turn until `/reset`. OpenClaw should instead retry once with a fresh chat and its history prompt. Two things block that retry: the plugin used the run's MCP grant before it found the chat gone, and the host's binding clear compares a stale cached entry.

**Approach:** Plugin half: before a resume registers anything with the host, the core asks the adapter whether the chat is stored. If the store is there and the chat is not, the turn fails as `session_expired`, so the host's retry can still use the run's grant. The host half is reported upstream. The live check (c) asserts the user-visible outcome.

## Boundaries & Constraints

**Always:** The plugin never starts a fresh chat itself (P5, `invalidated-only`). A chat the adapter cannot vouch for, either way, goes on to `session/load` as before. The core names no CLI (AD-2).

**Never:** Change the host. Delete or create a user's chat.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Lost chat | store dir exists, `<id>` missing | `session_expired` before register, no process | none |
| Chat there | `<id>` folder present | `session/load` as before | none |
| No store | no `acp-sessions` dir | `session/load` as before | none |
| New chat / side question | no resume id | not asked | none |
| Adapter throws | any | treated as "cannot tell" | none |

</intent-contract>

## Code Map

- `src/core/ports.ts` -- `CliAdapter.sessionStored?`.
- `src/adapters/cursor/index.ts` -- `chatStoreOf`, `chatStored` (`<CURSOR_CONFIG_DIR>/acp-sessions/<id>`).
- `src/core/execute.ts` -- `ensureChatStored` in `openFresh`, after the version check and before `createLiveEntry`.
- `test/regression/gateway/lost-chat.regression.test.ts` (new), `test/live/history-continuity.live.test.ts` (b2), (c).
- `test/fixtures/fake-cursor-agent.mjs` -- `FAKE_CURSOR_LOAD_RENAMES` makes the moved id's folder.

## Tasks & Acceptance

**Execution:**
- [x] Gateway reproduction with the fake, and a host probe (temporary log line in the isolated host, restored)
- [x] plugin half, with unit tests
- [x] live (c) asserts the outcome; (b2) backs the store-based history-prompt detection on 2026.11
- [x] docs (P15 lost chat), CHANGELOG, MEMORY

**Acceptance Criteria:**
- Given a lost chat, when the next turn starts, then no CLI process loads it and the host classifies it `session_expired` (gateway tier, both versions).
- Given the host fix, when the next turn runs, then it answers from the history prompt and later turns work (checked with the host check bypassed in the isolated host).

## Implementation Notes

- Gateway reproduction (fake CLI, pasted fake-key profile): turn 1, Gateway stop, the chat deleted, Gateway start. Turn 2 and turn 3 failed on both versions. Log: `CLI session failed, clearing before fresh retry ... reason=session_expired`, then `cli terminal failure`. No `cli session recovery retry`.
- Host probe on 2026.11.11 (`cli-session-store-*.mjs`, temporary `console.warn`):
  - `clearCliSessionInStore` patched with `expectedSession` = the turn-start copy.
  - Stored `activeWriterRunId` = the current run; the copy has an older run's id. So `patchCliSessionBindingInStore` returned null.
  - The same flow on 2026.10.3 gives the same result (MEMORY: "stale activeWriterRunId").
- With that check bypassed (env-gated patch in the isolated host only):
  - Unfixed plugin: `cli session recovery retry` ran, then failed with `CLI MCP client grant is no longer valid for this Gateway runtime`. Turn 3 then got the history prompt in a new chat.
  - Fixed plugin: turn 2 answered from the history prompt (the fake echoed turn 1's text from it), and turn 3 resumed fine.
  - The host file was restored, and the sha256 matches the original.
- Decision: a store-based check, not "skip the close". The docs already record that skipping the close does not help: the host closes the record itself on a fresh retry. The check counts a chat as lost only when the store exists. A Cursor that keeps chats elsewhere behaves as before.
- Unit fixtures: `test/system-prompt.test.ts` "side question" runs the fake without a store (one native id for every chat), so the side question's discard removed the main chat's folder. The test puts it back, with a comment saying why. The fake's rename on load now makes the moved id's folder, as `session/new` does.
- Upstream issue draft (OpenClaw), title: "CLI fresh-session retry after session_expired never runs through the Gateway: clearCliSessionInStore compares a stale cached session entry". Body:
  - `onBeforeFreshCliSessionRetry` calls `clearCliBinding` with `k.sessionStore[sessionKey]`, the entry read at turn start.
  - `patchCliSessionBindingInStore` requires `activeWriterRunId` to match, but the store holds the current run's id, so the patch is refused.
  - So `runCliRecovery` throws, and the binding stays: every later turn fails `session_expired` until `/reset`.
  - Seen on 2026.10.3 and 2026.11.11 with `cursor-cli` (`freshSessionRecovery: "invalidated-only"`, `reseedFromRawTranscriptWhenUncompacted`). It applies to any CLI backend.
  - Suggested fix: compare against the `latest` entry that `onBeforeFreshCliSessionRetry` already reads.
- Ledger: no entry until the GitHub issue exists. Draft:
  - `family = "lost-chat-recovery"`, `tier = "gateway"`, `fixed = false` (until the host half);
  - test `test/regression/gateway/lost-chat.regression.test.ts` "bug 36: a resume of a chat the CLI lost" (gateway, reproduces true);
  - test `src/core/execute.test.ts` "fails a resume of a chat the CLI no longer stores" (unit, false);
  - test `test/live/history-continuity.live.test.ts` "(c) with a profile, a lost cursor-cli chat" (live, true).

## Plan Change Log

- 2026-11-28: the review asked for the plugin fix that makes (c)'s outcome green. The evidence shows the outcome also needs the host fix. The plugin half is built; the outcome assertion stays red until OpenClaw fixes its half (reported, not worked around).

## Review Triage Log

### 2026-11-28 — self-review (the build's own session, no reviewer subagents)
- `[medium]` `[defer]` A Cursor version that stops keeping a folder per chat would make every resume fail as `session_expired`. Mitigated: no store means "cannot tell", so only a store without the chat counts. Live session-resume and history-continuity checks are green on cursor-agent 2026.11.11-b912975.
- `[low]` `[patch]` The fake's moved chat had no folder, unlike `session/new`. Fixed in the fake.
- `[low]` `[reject]` Doing the check after `createLiveEntry` would start the MCP proxy for nothing. Kept before it.

## Verification

**Commands:**
- `npm test`, `npm run typecheck` -- green
- `scripts/regression.sh gateway --openclaw latest` and `scripts/regression.sh gateway` -- green
- live history-continuity, session-resume, skills-system-prompt on 2026.11.11 and 2026.10.3

**Results (2026-11-28):**
- Unit: 75 files passed, 35 skipped; 2207 tests passed, 115 skipped.
- Gateway scenario on 2026.11.11: red on the old build (the fake got `initialize`, then `session/load`), green on the fix.
- Gateway tier, fixed: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped (both skips are by version).
- Live, plugin sha256 1d1761a4:
  - 2026.11.11: 15 passed, 1 failed, (c). (b2) green: the real Cursor chat store holds the host's history opener.
  - 2026.10.3: 14 passed, 1 skipped (b2, 2026.11 only), 1 failed, (c).
  - On both, (c) shows `retry=false; status=1` and the host's `clearing before fresh retry`, then `cli terminal failure`: the host half.

## Auto Run Result

Status: built (plugin half); the outcome is blocked on OpenClaw
Blocking condition: the host's stale-entry check in `clearCliSessionInStore` (upstream issue to file)
Review: self-review in the build's session; the coordinator's review is next.
