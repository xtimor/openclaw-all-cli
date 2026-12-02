---
title: "The images (a) live test fails on its first try when its tool turn fails OpenClaw 2026.11's compaction"
type: 'bugfix'
ticket: '53'
created: '2026-12-01'
status: done
baseline_revision: '511214724919f4b7db138a2c9d16a0d4d3af9ce0'
route: 'oneshot'
route_source: 'coordinator'
risk: 'medium'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** images-compaction (a) passed only on a retry in release dry run 46723236936 (OpenClaw 2026.11.13, #133). On HEAD it failed 1 of 4 `--retry=0` runs: the control turn (`agent --local`, no image; the model searches files for the word) exited 1 with `CLI transcript compaction failed for cursor-cli/auto: Unknown model: cursor-cli/auto` (`[compaction-diag] ... trigger=cli_budget ... outcome=failed reason=compaction_model_unresolved`). The turn's summed usage passed the 200k context of the `--local` session, OpenClaw 2026.11 compacted after the turn, the compaction cannot run for cursor-cli there, and a reading above the window fails the turn.

**Approach:** The plugin fix of backlog 52 (a tool turn gives the host no context reading) removes the trigger. This ticket adds a `--local` regression test for the failure, its #133 records, and the live evidence.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion of images (a) stays.

**Never:** Change the host's compaction or touch (e) (#122).

## Implementation Notes

- `test/regression/gateway/tool-turn-compaction.regression.test.ts` (new, gateway tier, no Gateway: 2026.11 refuses `agent --local` on a state a Gateway owns): one `agent --local` turn with `[[read-file]]` and usage reading 250k (above the 200k session context, below the plugin's 1M ceiling for auto in the fake listing). Asserts exit 0, the reply, and no reported compaction failure: the output holds neither `CLI transcript compaction failed` nor a `[compaction-diag] ... outcome=failed` line. Both strings are in the pre-fix build's output (`CLI transcript compaction failed for cursor-cli/auto: No API key found for provider "cursor-cli"` and `[compaction-diag] end ... trigger=cli_budget ... outcome=failed reason=auth_failed`). On the fake state the compaction fails for want of a key, live for want of the model; the turn fails the same way. Runs on every version (see the 2026.10.3 finding below).
- #133's text: the CHANGELOG line's `--local` half, the docs sentence, the P14 note's `--local` clause, the `boundTurnUsage` comment's "or failed the turn", the MEMORY note's `--local` part, and ledger #133.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- `[patch]` (7) AC1's "no compaction failure is reported" is asserted (strings above, both confirmed in the pre-fix output). Pre-fix: red (exit 1); fixed build: green.
- `[patch]` (8) Ledger #133: the gateway test is a proxy below the entry's live tier, so `reproduces = false`; the unit tests named are the within-ceiling one and the execute.test.ts tool-turn test (titled "(issue #132)" since that commit; the test is shared). #132's gateway line is `reproduces = false` too (backlog 52's commit).
- The #133 text moved out of backlog 52's commit into this one (review item 2).
- Found while re-running the tiers: the test skipped below 2026.11 with the reason "OpenClaw 2026.10 does not compact a CLI session after its turn", which is wrong: 2026.10.3's dist has the same `runCliTurnCompactionLifecycle`, and on its pre-fix build the test is red (`CLI transcript compaction failed for cursor-cli/auto: Unknown model: cursor-cli/auto`). The skip is removed and the title no longer names 2026.11; the ledger, AC1, the CHANGELOG, the P14 note and MEMORY say 2026.10.3 too.

## Verification

**Commands:**
- The new test against a pre-fix build and the fixed build -- expected: red, then green
- `scripts/regression.sh gateway --openclaw 2026.11.13` and `--openclaw 2026.10.3` -- expected: green
- With `OPENCLAW_ALL_CLI_LIVE=1`, SPIKE_DIR a fresh 2026.11.13 state with the fixed plugin, `CURSOR_AGENT_BIN` the pinned 2026.11.11: `npx vitest run test/live/images-compaction.live.test.ts -t "reads a word from an image without a native file read" --retry=0` -- expected: green every run

**Results (2026-12-01, this worktree):**
- Before (HEAD, live, `--retry=0`): 3 of 4 passed; the failure was the control turn's `Unknown model` compaction failure.
- New test, single-file runs: 2026.11.13 pre-fix build red (exit 1, with both failure strings in the output), fixed build green; 2026.10.3 pre-fix build red (exit 1, "Unknown model"), fixed build green.
- After (live, `--retry=0`): 5 of 5 passed before the review patches (129-159 s each); after them, on the final build, 1 of 1.
- Tier runs on the final tree (commit 54, which adds only backlog 54's reporter, unused by the tier): `scripts/regression.sh gateway --openclaw 2026.11.13`: 28 passed, 3 skipped (both new tests pass; HEAD baseline 26 passed, 3 skipped). `--openclaw 2026.10.3`: 28 passed, 3 skipped (#132's test skips there by design: 2026.10 keeps the chat on a tool list change; #133's runs and passes). The 2026.11.13 tier ran before #133's test dropped its version skip, which changes nothing on 2026.11. `scripts/ci-check.sh`: green (2392 passed, 117 skipped).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (fix wave after release dry run 46723236936). The coordinator ran a quick review; both findings were applied as patches (see Review Triage Log). Status done.
