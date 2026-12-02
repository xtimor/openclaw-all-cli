---
title: "On OpenClaw 2026.12.1 the continuity note says earlier turns are missing, right before the history the host replays"
type: 'bugfix'
ticket: '69'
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

**Problem:** The plugin puts a continuity note in front of the first prompt of every fresh Cursor chat that has OpenClaw's tools. The note says that turns other models answered, before the chat started or between its turns, are not in the model's context. On OpenClaw 2026.12.1 the host replays its transcript into a fresh chat (backlog 66), so the history prompt right after the note holds exactly those turns.

**Approach:** The note follows the host version, which the plugin already reads at registration (`api.runtime.version`, as for `OWN_MODEL_PROVIDER_FROM`). From `REPLAYS_HISTORY_FROM = "2026.12.1"` a fresh chat gets `CONTINUITY_NOTE_WITH_REPLAY`: turns other models answered before the chat started may follow as OpenClaw's history, turns they answer between Cursor's turns are not in its context, and `sessions_history` reads them. 2026.10.x, 2026.11.x and an unknown version keep `CONTINUITY_NOTE` word for word.

</intent-contract>

## Boundaries & Constraints

**Always:** The note is sent when it was before: the first prompt of a fresh chat with the MCP proxy. Both texts point to `sessions_history`.

**Never:** Change the other prompt notes, or the note on hosts below 2026.12.1. Print or log CURSOR_API_KEY.

## Implementation Notes

- `src/core/turn-prompt.ts`: the shared `READ_HISTORY` sentence, `CONTINUITY_NOTE` unchanged, the new `CONTINUITY_NOTE_WITH_REPLAY`.
- `src/core/backend.ts`: `REPLAYS_HISTORY_FROM`, a private `hostAtLeast(hostVersion, floor, releaseOnly)` that `namesOwnModelProvider` now uses too (without `releaseOnly`, so a prerelease of 2026.11.5 still counts there), and `continuityNoteFor(hostVersion)`, which requires the 2026.12.1 release: a 2026.12.1 prerelease keeps the older note, a 2026.12.2 prerelease gets the new one. The backend passes the note to `createExecute`.
- `src/core/execute.ts`: the `continuityNote` option (default `CONTINUITY_NOTE`); it re-exports both notes.
- `test/system-prompt.test.ts`: a fresh chat's first prompt on 2026.10.3, 2026.11.13, 2026.12.1-beta.1, 2026.12.1 and 2026.12.2-beta.1. The old text is present on the first three and absent on the last two, where the clause that turns answered between the chat's turns are not in its context is asserted; the opener and the `sessions_history` pointer are present on all five.
- `src/core/execute.test.ts`: the content checks on the note (`sessions_history`, `OpenClaw`, "if that tool is available", no CLI name) run on both notes.
- `test/regression/gateway/model-switch-history.regression.test.ts`: the fake's first prompt holds the note for the running host's version.
- `test/live/skills-system-prompt.live.test.ts` (e): it expects the note for the running OpenClaw's version.
- Both pick the expected note with the plugin's own `continuityNoteFor`, from the version text with its prerelease tag (`openclawVersionText()`, new in `test/live/harness.ts` and `test/regression/harness.ts`), so they follow the same rule as the plugin.
- Docs: `docs/providers/cursor.md`, chat continuity across a model switch, says what the note says on each version and gives each note's size (about 350 and about 400 characters).
- CHANGELOG: one Changed line under Unreleased (follow-up to #144 and #146).
- Ledger: the new unit test is added to the #144 and #146 entries (`reproduces = false`: it shows the note's text, not the live failure). No entry of its own: the ticket has no issue.
- MEMORY: one note.
- Decision: no `Fixes`; the ticket cites #144 and #146 in its notes.

## Verification

**Commands:**
- `npx vitest run test/system-prompt.test.ts` -- expected: the 2026.12.1 rows red on HEAD, all green after
- `scripts/regression.sh gateway --openclaw 2026.12.1` and `--openclaw 2026.10.3` -- expected: green, `model-switch-history` included
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/skills-system-prompt.live.test.ts --retry=0 -t '\(e\)'` on OpenClaw 2026.12.1 -- expected: green
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree):**
- Unit: the 2026.12.1 and 2026.12.2-beta.1 rows red with HEAD's `turn-prompt.ts` and `backend.ts` swapped in (the old text was present), green after; the 2026.10.3 and 2026.11.13 rows green on both. The full unit suite passes (2399 tests).
- Gateway: the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped (the auth-setup checks not yet shown on 2026.11+, as on HEAD); on 2026.10.3: 14 files, 29 passed, 3 skipped (version-gated: #132, #102, #80); `model-switch-history` green on both, with the note for each version in the fake's first prompt.
- Live (OpenClaw 2026.12.1, `--retry=0`): skills-system-prompt (e) green (179 s) with `CONTINUITY_NOTE_WITH_REPLAY`.
- `scripts/ci-check.sh`: passed ("All checks passed."; 2399 unit tests).

## Review Triage Log

- 2026-12-02, quick review of backlog 66 (coordinator), item 5: the note contradicted the host's replayed history on 2026.12.1. [patch] this ticket.
- 2026-12-02, quick review pass 1 of this ticket (coordinator): 4 items.
  - Item 1: the 2026.12.1+ rows did not assert that turns answered between the chat's turns stay out of its context. [patch] asserted in `test/system-prompt.test.ts`; the constant's wording already holds it.
  - Item 2: the content checks in `execute.test.ts` covered only `CONTINUITY_NOTE`. [patch] they run on both notes.
  - Item 3: nothing shows that a 2026.12.1 prerelease replays history. [patch] `continuityNoteFor` requires the release (`hostAtLeast` gets a `releaseOnly` flag; `OWN_MODEL_PROVIDER_FROM` is unchanged); a `2026.12.1-beta.1` row; the Gateway scenario and live (e) pick the expected note with `continuityNoteFor` from the version text, so their rule is the plugin's.
  - Item 4: the docs gave one size (about 380 characters) for two notes. [patch] about 350 and about 400 characters.

## Auto Run Result

- Status: done (2026-12-02). Review: raised by the quick review of backlog 66 and built to its decision; no findings of its own. Verification: unit red on HEAD for 2026.12.1 and green after; Gateway tiers on 2026.12.1 and 2026.10.3 green; live (e) green; ci-check passed ("All checks passed."; 2399 unit tests).

## Auto Run Result (review pass 1)

- Status: done (2026-12-02). Review: quick pass 1 by the coordinator; items 1-4 patched (see the log), no deferred items.
- Verification: `test/system-prompt.test.ts` and `src/core/execute.test.ts` green (the 2026.12.1-beta.1 row gets the older note); the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped, `model-switch-history` green; `scripts/ci-check.sh` passed ("All checks passed."; 2401 unit tests). Live (e) was not run again: its expected note now comes from `continuityNoteFor`, which gives the same note for 2026.12.1 as before.
