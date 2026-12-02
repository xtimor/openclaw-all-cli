---
title: "On OpenClaw 2026.12.1 live files that add agents leave a main agent entry that pins later files to the shared workspace"
type: 'bugfix'
ticket: '70'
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

**Problem:** On OpenClaw 2026.12.1, `openclaw agents add` also writes `agents.entries.main` (with the default workspace of that moment) and `agents.ownership: "explicit"`, and `openclaw agents delete` keeps the main entry. The entry overrides `agents.defaults.workspace`. After a live file that adds agents has run, exec-tool's own workspace setting has no effect and its plain row fails on the workspace check. The outcome depends on the file order, which is fixed only in the regression run.

**Approach:** Two parts. Every live file that adds agents snapshots the authored `agents.entries` and `agents.ownership` before `agents add` and puts them back after `agents delete` (`keepAgentEntries()` in the live harness). And exec-tool no longer depends on the order: when the config already holds a main entry, it points that entry at its own workspace too, and restores the entries in `afterAll`. The harness reads the config file itself (`authoredAgents()`), because `config get agents.entries` reports the runtime default `{"main": {}}` when nothing is written.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion stays as on HEAD. A restore writes back exactly what the file held, and unsets a key that was absent.

**Never:** Change the plugin. Print or log CURSOR_API_KEY.

## Implementation Notes

- `test/live/harness.ts`: `authoredAgents()` parses the isolated config file's `agents`: a missing file is no agents, a file that cannot be read or parsed throws with its path. `keepAgentEntries()` returns a restore function that writes the saved `agents.entries` and `agents.ownership` back with `config set --strict-json`, or unsets them when they were absent. It throws on a failed `set` or `unset`, and reads the file back and throws unless both equal the snapshot. Its order is the one OpenClaw 2026.12.1 accepts (probed): `unset` of a key the file does not hold exits 1, and removing `agents.entries` while `agents.ownership` is set is declined, so it unsets ownership first (only when the file holds it), sets or unsets entries next, and sets ownership last.
- `test/live/success-signal.live.test.ts`, `images-compaction.live.test.ts`, `operations.live.test.ts`, `skills-system-prompt.live.test.ts`, `turn-latency.live.test.ts`: keep before `agents add`, restore after `agents delete`, in a `finally` after the rest of the file's cleanup, so a failed cleanup step cannot skip the restore and a failed restore cannot skip the rest.
- `test/live/exec-tool.live.test.ts` (`beforeAll`): keep, and when a main entry exists set `agents.entries.main.workspace` to the file's workspace; restore in a `finally` of `afterAll`.
- MEMORY: one note, recorded as fixed by this ticket.
- Decision: no ledger entry and no CHANGELOG line (no issue; test harness only).

## Verification

**Commands:**
- In the live state for OpenClaw 2026.12.1: `openclaw agents add oac-entry-maker --non-interactive --workspace <dir> --model cursor-cli/auto`, then `openclaw agents delete oac-entry-maker --force` (the same calls success-signal makes), then three runs of `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'` -- expected: red on HEAD, 3 of 3 green after, the entry as before afterwards
- success-signal and skills-system-prompt (e) on 2026.12.1 -- expected: green, and the authored `agents` as before afterwards
- `... test/live/operations.live.test.ts --retry=0 -t 'serializes two calls to one session'` from an empty state and from a state with a main entry -- expected: green, and the authored `agents` as before afterwards
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.12.1 in `.regression/live-2026.12.1`, pinned cursor-agent, `--retry=0`):**
- Before: with the entry left by success-signal, the plain row red 3 of 3 on the workspace check (backlog 68's verification); the command ran in the shared workspace.
- After: the main agent entry made by `agents add oac-entry-maker` and `agents delete oac-entry-maker --force` held the shared workspace; the plain row green 3 of 3 (133-142 s), and the entry was the same after each run. success-signal (200 s), skills-system-prompt (e) (179 s), history-continuity and session-resume green, with the authored `agents` `{}` after each, as before (these runs had the first version of the restore, without the status checks). The #76 and call-limit rows green afterwards, the entry unchanged.
- Review pass, with the checked restore: the operations row "serializes two calls to one session" (fake agent; the file's `beforeAll` adds and its `afterAll` deletes two agents) green from an empty state (134 s, `agents` `{}` afterwards) and from a state with a main entry made by `agents add` and `agents delete` (136 s, the entry as before afterwards); no hook error.
- Not run live: images-compaction and turn-latency (their change is the keep and the restore in a `finally` around `agents add` and `agents delete`, the same calls as in operations and success-signal).
- `scripts/ci-check.sh`: passed ("All checks passed."; 2399 unit tests).

## Review Triage Log

- 2026-12-02, quick review of backlog 68 (coordinator), item 8: the leftover `agents.entries.main` pins exec-tool to the shared workspace; the files that add agents must restore the config, and exec-tool must not depend on the order. [patch] this ticket.
- Item 9: the MEMORY line on `agents.entries.main` stays, recorded as fixed by this ticket. [patch]
- 2026-12-02, quick review pass 1 of this ticket (coordinator): 4 items.
  - Item 5: `authoredAgents()` returned `{}` on any read error, so exec-tool's check could miss a main entry. [patch] a missing file is no agents; a read or parse error throws with the path.
  - Item 6: the restore did not check the `config set`/`unset` status or the result. [patch] it checks each status, reads the file back and asserts both keys equal the snapshot, in the order the host accepts (probed: ownership unset first, entries next, ownership set last; no unset of an absent key).
  - Item 7: operations' restore could be skipped when an earlier cleanup step threw. [patch] the restore runs in a `finally` of the after hook, in operations and in the other files that add agents.
  - Item 8: the Auto Run Result said "after every file" although images-compaction, operations and turn-latency were not run live. [patch] reworded below; the operations row then ran from an empty and a main-entry state, green, the entries as before.

## Auto Run Result

- Status: done (2026-12-02). Review: raised by the quick review of backlog 68 and built to its decision; no findings of its own. Verification: the plain row green 3 of 3 with a main entry made beforehand, the entries as before after each run of the files that were run (images-compaction, operations and turn-latency were not run live in this pass); ci-check passed ("All checks passed."; 2399 unit tests).

## Auto Run Result (review pass 1)

- Status: done (2026-12-02). Review: quick pass 1 by the coordinator; items 5-8 patched (see the log), no deferred items.
- Verification: the operations row green from an empty and from a main-entry state at `--retry=0`, the entries as before after both; the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped, `model-switch-history` green; `scripts/ci-check.sh` passed ("All checks passed."; 2401 unit tests).
- Not run live in this pass: images-compaction and turn-latency; exec-tool, success-signal and skills-system-prompt ran with the first restore (the review pass 0 results above), not with the checked one.
