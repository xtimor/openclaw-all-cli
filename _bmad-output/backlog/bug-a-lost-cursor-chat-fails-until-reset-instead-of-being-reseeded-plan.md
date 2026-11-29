---
title: "A lost Cursor chat fails until /reset instead of being reseeded from OpenClaw's history"
type: 'bugfix'
ticket: '36'
created: '2026-11-28'
status: blocked
baseline_revision: 'ba79038f2763920b7e53ef74fb51ad832bedf98c'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick, self-review, quick, quick]
review_loop_iteration: 3
context: []
warnings: ['The user-visible outcome also needs an OpenClaw fix (host half); the live check (c) stays red until then.']
deferred: []
blocked_at: "2026-11-29"
blocked_reason: "upstream OpenClaw clearCliSessionInStore (bug 36 host half); owner decision pending"
---

<intent-contract>

## Intent

**Problem:** A `cursor-cli` chat whose native Cursor session is lost, with an api_key profile, fails on every turn until `/reset`. OpenClaw should instead retry once with a fresh chat and its history prompt. Two things block that retry: the plugin used the run's MCP grant before it found the chat gone, and the host's binding clear compares a stale cached entry.

**Approach:** Plugin half: before a resume starts the ACP process or registers anything with the host (only the `--version` check runs first), the core asks the adapter whether the chat is stored. If the store is there and the chat is not, the turn fails as `session_expired`, so the host's retry can still use the run's grant. The host half is reported upstream. The live check (c) asserts the user-visible outcome.

## Boundaries & Constraints

**Always:** The plugin never starts a fresh chat itself (P5, `invalidated-only`). A chat the adapter cannot vouch for, either way, goes on to `session/load` as before. The core names no CLI (AD-2).

**Never:** Change the host. Delete or create a user's chat.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Lost chat | store dir exists, `<id>` missing | `session_expired` before register; no ACP process, no `session/load` (the `--version` check may run) | none |
| Chat there | `<id>` folder present | `session/load` as before | none |
| No store | no `acp-sessions` dir | `session/load` as before | none |
| New chat / side question | no resume id | not asked | none |
| Adapter throws (also synchronously) or rejects | any | treated as "cannot tell": `session/load` as before | none |
| Adapter answers a plain value (no promise) | `true`, `false`, or `undefined` | taken at face value: `false` is lost, the others load | none |

</intent-contract>

## Code Map

- `src/core/ports.ts` -- `CliAdapter.sessionStored?`, `sessionNotFound` (the one `session_expired` error, shared with `src/transports/acp/handshake.ts`).
- `src/adapters/cursor/index.ts` -- `chatStoreOf`, `chatStored` (`<CURSOR_CONFIG_DIR>/acp-sessions/<id>`).
- `src/core/execute.ts` -- `ensureChatStored` in `openFresh`, after the version check and before `createLiveEntry`.
- `test/regression/gateway/lost-chat.regression.test.ts` (new), `test/live/history-continuity.live.test.ts` (b2), (c).
- `test/fixtures/fake-cursor-agent.mjs` -- `FAKE_CURSOR_LOAD_RENAMES` makes the moved id's folder; every chat gets a unique id (`FAKE_CURSOR_SESSION_ID` fixes one).

## Tasks & Acceptance

**Execution:**
- [x] Gateway reproduction with the fake, and a host probe (temporary log line in the isolated host, restored)
- [x] plugin half, with unit tests
- [x] live (c) asserts the outcome; (b2) backs the store-based history-prompt detection on 2026.11
- [x] docs (P15 lost chat), CHANGELOG, MEMORY

**Acceptance Criteria:**
- Given a lost chat, when the next turn starts, then no ACP process starts for it, nothing sends `session/load`, nothing registers with the host, and the host classifies it `session_expired` (gateway tier, both versions).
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
- Unit fixtures: `test/system-prompt.test.ts` "side question" ran the fake without a store, which numbered chats per process (one native id for every chat), so the side question's discard removed the main chat's folder. Review pass 2: the fake now gives every chat a unique id (`fake-session-<8 hex>`), and the test's hand-made folder is gone. The fake's rename on load makes the moved id's folder, as `session/new` does.
- A moved chat (review pass 2, item 4). cursor-agent 2026.11.11's own source (the bundled `6136.index.js`, `.regression/cursor-agent/2026.11.11-b912975`):
  - `loadSession` answers `{modes, models, configOptions}` and no `sessionId`, so a real load never moves a chat; the transport's moved-id support and the fake's `FAKE_CURSOR_LOAD_RENAMES` model a hypothetical agent.
  - The chat store is `<config dir>/acp-sessions/<id>/store.db`; the load throws `SessionNotFoundError` ("Session \"<id>\" not found") when that `store.db` is missing (`if (resumeChatId && !existsSync(storeDb)) throw`).
  - So the plugin's folder check says "lost" only where Cursor's own load would fail too (no folder means no `store.db`). A moved chat that its agent can load later must have its own store entry, which is why the fake makes the moved id's folder. No core change was needed for moved ids.
- Upstream issue draft (OpenClaw), title: "CLI fresh-session retry after session_expired never runs through the Gateway: clearCliSessionInStore compares a stale cached session entry". Body:
  - `onBeforeFreshCliSessionRetry` calls `clearCliBinding` with `k.sessionStore[sessionKey]`, the entry read at turn start.
  - `patchCliSessionBindingInStore` requires `activeWriterRunId` to match, but the store holds the current run's id, so the patch is refused.
  - So `runCliRecovery` throws, and the binding stays: every later turn fails `session_expired` until `/reset`.
  - Seen on 2026.10.3 and 2026.11.11 with `cursor-cli` (`freshSessionRecovery: "invalidated-only"`, `reseedFromRawTranscriptWhenUncompacted`). It applies to any CLI backend.
  - Suggested fix: compare against the `latest` entry that `onBeforeFreshCliSessionRetry` already reads.
- Ledger: #109, `family = "lost-chat-recovery"`, `tier = "gateway"`, `fixed = false` (until the host half), with the gateway scenario (reproduces true), the two unit tests of `ensureChatStored`, and live (c) (reproduces true).
- What the gateway scenario tells apart on these hosts (review pass 2, item 3): the host's retry never runs, so a grant check cannot fail there. It asserts no `initialize` and no `session/load` from the fake after the restart, and no `cli live session start` line (OpenClaw logs it at each registration, 2026.10.3 and 2026.11.11); once the host's retry runs, one new process and one registration are allowed, and that process must send `session/new` (review pass 3). The old build sent `initialize`, then `session/load`.

## Plan Change Log

- 2026-11-29: acceptance criterion 2 (the outcome) is not met and is blocked on the upstream OpenClaw fix of `clearCliSessionInStore` (the host half). Live (c) asserts it and stays red on 2026.10.3 and 2026.11.11; it is not weakened, skipped, or worked around. How to carry it is the owner's decision.
- 2026-11-28: the review asked for the plugin fix that makes (c)'s outcome green. The evidence shows the outcome also needs the host fix. The plugin half is built; the outcome assertion stays red until OpenClaw fixes its half (reported, not worked around).

## Review Triage Log

### 2026-11-28 — Review pass 1 (quick, two reviewers, triaged by the coordinator; the item this ticket came from)
- `[high]` `[patch]` (1) history-continuity (c) only printed the user-visible outcome. Asserting it found this bug; the plugin half is built here, the host half is upstream.

### 2026-11-28 — self-review (the build's own session, no reviewer subagents)
- `[medium]` `[defer]` A Cursor version that stops keeping a folder per chat would make every resume fail as `session_expired`. Mitigated: no store means "cannot tell", so only a store without the chat counts. Live session-resume and history-continuity checks are green on cursor-agent 2026.11.11-b912975.
- `[low]` `[patch]` The fake's moved chat had no folder, unlike `session/new`. Fixed in the fake.
- `[low]` `[reject]` Doing the check after `createLiveEntry` would start the MCP proxy for nothing. Kept before it.

### 2026-11-29 — Review pass 2 (quick, triaged by the coordinator; items for this plan)
- `[medium]` `[patch]` (1) `ensureChatStored` wraps the adapter call in try/await: a synchronous throw or a rejection counts as "cannot tell"; a plain non-promise answer is taken at face value (`false` = lost). New unit test, red on the old `.catch` form ("throws: expected [] to deeply equal ['kept-1']"), green now.
- `[low]` `[patch]` (2) Wording: the `--version` check runs before the check (kept: it is cached per command, and reordering gains nothing). Matrix, ticket AC 1, the port and core comments, and the unit test title now say "no ACP process, no session/load".
- `[medium]` `[patch]` (3) The gateway scenario asserts what discriminates on these hosts (no ACP spawn, no `session/load`, no host registration, `reason=session_expired`), with a title to match. Red on the old build, green on the fix (Verification).
- `[medium]` `[patch]` (4) Evidence from cursor-agent 2026.11.11's source (Implementation Notes): a real load never moves a chat, and Cursor itself fails a load without `acp-sessions/<id>/store.db`. No core change needed.
- `[low]` `[patch]` (5) The fake gives every chat a unique id; the hand-made folder in `test/system-prompt.test.ts` is gone. Tests that matched `fake-session-1` now match the pattern or fix the id.
- `[low]` `[patch]` (6) One `sessionNotFound` helper in `src/core/ports.ts` for the core's and the transport's message.
- `[low]` `[patch]` (7) Stale text: MEMORY's "deferred" probe line and the docs' "no check at open" list (P15 removed, the check described).
- (15) Ledger #109 added.

### 2026-11-29 — Review pass 3 (quick, triaged by the coordinator; items for this plan)
- `[low]` `[patch]` (1) Frontmatter marked blocked with `tickets.py mark backlog 36 blocked --blocked ...` (`status`, `blocked_at`, `blocked_reason`), matching the Auto Run Result.
- `[low]` `[patch]` (2) CHANGELOG line: no ACP process and no `session/load`, only the `--version` check may run first.
- `[low]` `[patch]` (3) A plain non-promise `false` is taken as lost, not as "cannot tell": the I/O matrix, MEMORY, the unit test title and its ledger copy now say a sync throw or a rejection is "cannot tell" and a plain answer is taken at face value. The test body already checked that.
- `[low]` `[patch]` (6) Review record: pass 1 section added; `lenses_ran` and `review_loop_iteration` follow the passes (pass 1, self-review, pass 2, pass 3).
- `[low]` `[patch]` (7) The gateway scenario asserts that the one process a host retry may start sends `session/new`.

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

**Results after review pass 2 (2026-11-29):**
- Gateway scenario, old build (03035c9) vs this build: red on 2026.11.11 and 2026.10.3 (the fake got `initialize`, then `session/load`); green on both (`host retry ran: false`).
- Unit: the new rejection/throw/plain-answer test red on the old `.catch` form, green now. `npm test`: 2210 passed, 115 skipped. `npm run typecheck`: green.
- Gateway tier: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped.
- Live history-continuity + session-resume (plugin sha256 82cdff69):
  - 2026.11.11: 10 passed, 1 failed, (c): `retry=false; chats with the history prompt=0; status=1` (the host half).
  - 2026.10.3: 9 passed, 1 skipped ((b2), 2026.11 only), 1 failed, (c), same cause.
  - Usage ledger: 16 and 13 Cursor conversations.

**Results after review pass 3 (2026-11-29):** `npm run typecheck` green; `npm test` 2211 passed, 115 skipped. Gateway tier: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped; the bug 36 and bug 37 scenarios green on both (`host retry ran: false`). No live run: behavior on 2026.10.3 and 2026.11.11 is unchanged.

## Auto Run Result

Status: blocked
Blocking condition: upstream OpenClaw clearCliSessionInStore (bug 36 host half); owner decision pending
Review: review pass 1 (quick, two reviewers; the item this ticket came from), self-review, review passes 2 and 3 (quick, triaged by the coordinator); all items patched. The plugin half is built and green; acceptance criterion 2 is not met until the upstream fix.
