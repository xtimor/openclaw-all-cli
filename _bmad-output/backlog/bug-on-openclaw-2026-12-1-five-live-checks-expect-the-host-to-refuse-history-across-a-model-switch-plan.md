---
title: "On OpenClaw 2026.12.1 five live checks expect the host to refuse history across a model switch, which it now replays"
type: 'bugfix'
ticket: '66'
created: '2026-12-02'
status: done
baseline_revision: '405597fbc4161d0d807c78f16426525ce5f4f248'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick]
review_loop_iteration: 1
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run round 6 (run 46855260646, the first on OpenClaw 2026.12.1), five live checks failed on every try: history-continuity (a) (#144), (d) (#145, it needs (a)), (b) (#146), session-resume "resumes through the real OpenClaw" (#147), and success-signal (#148). All five assume that the host refuses its history when a session switches to `cursor-cli` with no known Cursor account (`auth-unknown`). The model then has to call `sessions_history`, and a lost chat fails because the host has no history to retry with.

**Approach:** A host change, not a plugin defect. OpenClaw 2026.11.x (`prepareCliHistoryBoundary`) replays history only into a session whose boundary is known, with an auth fingerprint. OpenClaw 2026.12.1 (`admitCliHistoryAccount`) records the first credential it sees and replays history unless the session was marked `mixed` (two different credentials). So a switch from an API model gets the host's history prompt, with or without a profile. A lost chat has a history prompt too, so the host's fresh retry runs (`cli session recovery retry ... reason=session_expired`) and answers. The plugin's half is unchanged: it reports the lost chat as `session_expired` and adds its continuity note. The checks now assert each version's rule. The version comes from `REPLAYS_SWITCH_HISTORY_FROM = "2026.12.1"` in the live harness. Below that version every assertion is the one on HEAD. From it on, the checks assert the new evidence: the host's history prompt with the earlier fact in the one new chat, no refusal line, the lost chat's recovery lines and reply, and one fresh chat with the history prompt. A Gateway scenario with the fake cursor-agent pins both rules without Cursor quota.

</intent-contract>

## Boundaries & Constraints

**Always:** No assertion is removed or loosened for any version. Before 2026.12.1 the checks keep `sessions_history`, no history prompt, `auth-unknown`, and a failed lost-chat turn.

**Never:** Change the plugin, history-continuity (c) and (e) (#109, #122), or the UI tests. Print or log CURSOR_API_KEY.

## Implementation Notes

- `test/live/harness.ts`: `versionAtLeast`, `REPLAYS_SWITCH_HISTORY_FROM` (documented with the two host functions and #144-#148), `openclawReplaysSwitchHistory()`, and `replayedHistories(chatDir)`: it copies a Cursor chat's `store.db` (with its WAL) to a temp dir, reads every blob with `node:sqlite`, and returns each text from the host's history opener to `</conversation_history>`. A check on a replayed history reads only that span, so the model's reply, which also lands in the store, cannot satisfy it.
- `test/live/history-continuity.live.test.ts`: the new `expectSwitchedHistory(turn, before, fact)`. The reply carries the fact on every version. Before 2026.12.1 the model calls `sessions_history` and the new chat holds no history prompt (`expectNoHistoryPrompt`, as on HEAD). From 2026.12.1 the one new chat holding the question holds a replayed history prompt, and that history holds the fact, and the turn's log has no `history refused across auth boundary`. (a) and (b) use it. (b) keeps `reason=auth-unknown` below 2026.12.1. Both titles name the two rules. (d) is unchanged: it was red only because (a) failed.
- `test/live/success-signal.live.test.ts`: `mcp__openclaw__sessions_history` is required in A's tools only below 2026.12.1. From 2026.12.1, a replayed history in one of A's new chats must hold the code word (a hard check: the host does it, not the model). The `exec` tool, the reply's code word and the marker stay required on every version.
- `test/live/session-resume.live.test.ts`: the lost-chat turn asserts `CLI session not found` and `reason=session_expired` on every version. Below 2026.12.1 the turn fails and the reply lacks the code word (as on HEAD). From 2026.12.1 it exits 0, logs `cli session recovery retry: provider=cursor-cli reason=session_expired`, the reply holds the code word, and exactly one fresh chat (not the lost one) holds a replayed history with the code word. The title names both outcomes.
- `test/regression/gateway/model-switch-history.regression.test.ts` (new): an API turn on the mock API model, then a `cursor-cli` turn on the fake, without and then with a pasted `cursor-cli` profile (logged out afterwards). The fake's one new-chat prompt holds the history opener and the fact from 2026.12.1 on, and the host logs no refusal. Below, it holds neither, and the host logs `history refused across auth boundary: reason=auth-unknown`.
- Docs: `docs/providers/cursor.md` (lost-chat row, Chat continuity across a model switch, the P15 row, "A lost chat with a profile" scoped to 2026.10.3 and 2026.11.x) and `docs/setup.md` (`CLI session not found` row) state the 2026.12.1 rule.
- Ledger: #144-#148, family `switch-history-replay`, tier live, `fixed = false`.
- MEMORY: one note on the 2026.12.1 history admission and how the checks follow it, and one on `config set` answering "persisted but was not applied to the active Gateway (unclaimed)" right after a Gateway start (seen while verifying the exec-tool rows; an observation, no fix).
- CHANGELOG: one Changed line under Unreleased, with the #144-#148 links: the docs now describe what 2026.12.1 does with history, and the plugin is unchanged (quick review: the docs change is user-visible).
- Decision: test-only fix of regression issues: an owner decision under implement.md Regression issues item 3. Why: OpenClaw changed its rule on purpose, and the plugin behaves correctly on both versions.
- Decision: the renamed titles change the release loop's scenario keys for (a), (b) and the session-resume row. The old issues close through this change; a later red would open new issues under the new keys.

## Verification

**Commands:**
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/history-continuity.live.test.ts --retry=0 -t '\(a\)|\(d\)|\(b\) with'` on OpenClaw 2026.12.1 -- expected: green
- `... test/live/session-resume.live.test.ts --retry=0 -t 'resumes through the real OpenClaw'` -- expected: red on HEAD, green after
- `... test/live/success-signal.live.test.ts --retry=0` -- expected: green
- `scripts/regression.sh gateway` scenario `model-switch-history` on 2026.12.1 and on 2026.10.3 -- expected: green on both
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.12.1 in `.regression/live-2026.12.1`, pinned cursor-agent, `--retry=0`):**
- Before (HEAD): the session-resume row red ("expected +0 not to be +0"). The other four were red on every CI try (run 46855260646) and were not rerun on HEAD to save quota; the CI transcript of (a) holds the host's history prompt.
- After: history-continuity (a), (d) and (b) green (117.6 s); the session-resume row green (107.5 s); success-signal green on its first try (132.1 s).
- Gateway scenario `model-switch-history`: green on 2026.12.1 (the replay branch) and on 2026.10.3 (the refusal branch, 31.7 s).
- `scripts/ci-check.sh` with the three tickets in the tree: all checks passed.
- Review pass (2026-12-02, the five tickets in the tree, OpenClaw 2026.12.1, `--retry=0`, one run each unless said): history-continuity (a), (d), (b) green (155 s); the session-resume row green (120 s); success-signal green (200 s); skills-system-prompt (e) green (179 s); after a main agent entry was made with `agents add` and `agents delete`, the exec-tool plain row green 3 of 3 (133-142 s); the #76 and call-limit rows green (253 s).
- Review pass: the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped (the auth-setup checks not yet shown on 2026.11+, as on HEAD); on 2026.10.3: 14 files, 29 passed, 3 skipped (version-gated: #132, #102, #80).
- Review pass: `scripts/ci-check.sh` passed ("All checks passed."; 2399 unit tests).

## Review Triage Log

- 2026-12-02, quick review pass 1 (coordinator): 6 items for this ticket.
  - Item 1: the docs change is user-visible, so it needs a CHANGELOG line. [patch] one Changed line under Unreleased with the #144-#148 links.
  - Item 2: the live checks that the host replays history passed on the reply alone, because the store scan includes the model's reply. [patch] `replayedHistories` in the live harness reads only the replayed history span from the new chat's store; history-continuity (a)/(b), session-resume and success-signal check the fact inside it.
  - Item 3: "For a refused history" in Chat continuity was a wrong condition (the note is added to every fresh chat). [patch] removed.
  - Item 4: "A lost chat with a profile" said the host's half is not fixed and a lost chat fails until /reset, on every version. [patch] scoped to 2026.10.3 and 2026.11.x.
  - Item 5: the continuity note contradicts the host's replayed history on 2026.12.1. [patch] new ticket 69; this ticket's open question now points to it.
  - Item 7 (raised on 67): the MEMORY note on `config set` answering "unclaimed" moved into this ticket's commit as a separate observation. [patch]

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46855260646. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- Status: done (2026-12-02). Review: quick pass 1 by the coordinator; items 1-5 and 7 patched (see the log), no deferred items.
- Verification: the live rows above green at `--retry=0`, now checking the fact inside the replayed history; the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped (the auth-setup checks not yet shown on 2026.11+, as on HEAD); on 2026.10.3: 14 files, 29 passed, 3 skipped (version-gated: #132, #102, #80); ci-check passed ("All checks passed."; 2399 unit tests).
- Residual risks: the renamed titles of (a), (b) and the session-resume row change their release loop scenario keys.
