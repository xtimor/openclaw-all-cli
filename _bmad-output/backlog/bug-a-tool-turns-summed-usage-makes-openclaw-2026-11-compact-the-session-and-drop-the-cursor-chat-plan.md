---
title: "A tool turn's summed usage makes OpenClaw 2026.11 compact the session and drop the Cursor chat"
type: 'bugfix'
ticket: '52'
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

**Problem:** Live history-continuity (b2) failed 3 of 3 tries in release dry run 46723236936 (OpenClaw 2026.11.13, #132). After a tool list change the host logged no `prompt-tools` reset and refused its history prompt (`auth-unknown`). Cause, reproduced in the Gateway tier with the fake agent: Cursor reports a tool turn's usage as one sum over the turn's model requests (the cached prompt once per request). The plugin passed that sum on as the context size. OpenClaw 2026.11 compacts a CLI session after a turn whose reading passes the budget (`runCliTurnCompactionLifecycle`, `cli_budget`). Since PR #131 the Gateway knows `cursor-cli/auto` (window 128k by default, 200k live), so the compaction succeeds, and it drops the session's Cursor chat binding. Turn 2 then has no binding to reset and no history it may send. Before #131 the compaction failed with "Unknown model" and the chat stayed. The cause is in the plugin, so (b2)'s expectation stays.

**Approach:** A turn that called a tool made at least two model requests, so its usage is always a sum. `execute` counts the turn's `toolStart` events and passes the count to `boundTurnUsage`. With one or more, the usage is marked `contextUnknown` (total dropped, counts kept) with or without a ceiling. A withheld turn is no reading, so it does not raise the remembered high (`highestAcceptedContextReading`): a later plain turn below the tool turn's sum is accepted, and plain turns keep the #40 and #97 rules.

</intent-contract>

## Boundaries & Constraints

**Always:** Token counts stay as reported. Plain turns behave as before.

**Never:** Change (b2)'s assertions, the host's compaction, the catalog hook of #131, or give the auto row a window (#46). Leave (c) #109 and (e) #122 alone.

## Implementation Notes

- `src/core/usage.ts`: `boundTurnUsage(usage, ceiling, previousReading?, toolCalls = 0)`; the doc comment names the 2026.11 compaction and says a withheld tool turn sets no high.
- `src/core/execute.ts`: counts `toolStart` events of the turn; `src/core/ports.ts`: the `contextUnknown` doc.
- `test/fixtures/fake-cursor-agent.mjs`: `[[read-file]]` sends one read `tool_call` and its completed update, then replies as usual. `[[updates]]` cannot be used: it parses JSON to the end of the prompt, which breaks inside the host's history prompt.
- `test/regression/gateway/history-prompt.regression.test.ts` (new, Gateway started with `requireCatalog: true`): a profile, a plain turn (the session must hold `contextTokens`, checked), a tool turn with usage reading 120k, a check that the host kept no reading from it (`sessions.list` `totalTokens` absent), `tools.deny`, then a turn; asserts the `prompt-tools` reset, `session/new`, the history opener and the tool turn's fact. Skips below 2026.11.
- Unit tests: `src/core/usage.test.ts` (tool turn withheld with and without a ceiling; no tool call unchanged), `src/core/execute.test.ts` (a scripted tool turn, ACP or ledger usage, gives `contextUsage: unavailable`; the same usage without a tool call passes; plain, tool, then lower plain turn: the last is accepted).
- Docs: `docs/providers/cursor.md` (Usage, the context tile item retitled "The context tile shows `~` after some turns"), the P14 note in `src/adapters/cursor/manifest.ts` and the parity matrix (the answered "a turn crossing the budget fails without an API model" item replaced by what was probed), CHANGELOG, MEMORY, ledger #132.
- Evidence from the 2026.11.13 dist: `cli-compaction-CZbeyIt8.mjs` `runCliTurnCompactionLifecycle` (only with `sessionEntry.contextTokens`; compares max(transcript estimate, fresh session total) with the budget; on failure throws only above the window). Probes (fake Gateway, profile, plain turn 1 with a given usage): a 100k reading kept the chat; 120k compacted it (`compaction-safeguard ... using degraded summary`) and gave the CI log; higher readings made the compaction fail and failed turn 1 ("Summarization needs more room than cursor-cli/auto has: its 128000-token window ...").
- Found while applying review item 1: whether the host compacts after the tool turn also depends on its state. On a fresh tier state the pre-fix build reported the 120k reading (`totalTokensFresh: true`, `contextTokens: 128000`) and still did not compact, so the end-to-end checks passed; on a state an earlier Gateway had used it compacted (reading 270 after the compaction summary). The test therefore also checks the plugin's own observable, the reading the host kept, which is red on the pre-fix build on either state. Why a fresh state does not compact was not traced.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- `[patch]` (1) `requireCatalog: true` on the Gateway start. Re-confirmed against a pre-fix build packed from 5112147: on a fresh state it still passed (no compaction ran, see Implementation Notes), so the test also asserts that the host kept no reading from the tool turn, after a plain opening turn and a check that the session holds `contextTokens`. Pre-fix: red on a fresh state ("expected 120500 to be undefined") and on a used one ("expected 270 to be undefined", after the compaction). Fixed build: green on both.
- `[patch]` (2) Commit hygiene: this ticket's commit holds only #132's text in MEMORY, CHANGELOG, docs, the P14 note and the core comments; #133's and #134's text is in their own commits. Results below say per commit what ran where.
- `[patch]` (3) Unit test "plain, tool, then lower plain turn" (`execute.test.ts`, red on HEAD's code); the Approach, AC3 and the `boundTurnUsage` doc comment say a withheld tool turn sets no remembered high.
- `[patch]` (4) The `boundTurnUsage` doc comment no longer says a usage without a ceiling is returned as is; the last paragraph says that only of a turn with no tool call.
- `[patch]` (5) P14 note (manifest and parity matrix): the "a turn crossing the budget fails without an API model" unverified item is replaced by the probed answer (when the compaction cannot run it fails a turn whose reading is above the window).
- `[patch]` (6) `docs/providers/cursor.md` Known limits: retitled "The context tile shows `~` after some turns"; no link pointed at the old title.

## Verification

**Commands:**
- `npx vitest run src/core/usage.test.ts src/core/execute.test.ts` -- expected: green; the four new tests red on HEAD's `usage.ts`/`execute.ts`
- The new Gateway test against a pre-fix build and the fixed build -- expected: red, then green
- `scripts/regression.sh gateway --openclaw 2026.11.13` and `--openclaw 2026.10.3` -- expected: green
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Unit: the four new tests red on HEAD's `usage.ts`/`execute.ts`, green with the fix.
- New Gateway test, single-file runs on 2026.11.13: pre-fix build red on a fresh and on a used state; fixed build green on both.
- Tier and CI runs were made on the final tree of the three tickets (commit 54). For the tier, this commit differs from it only by backlog 53's test file (one more test) and backlog 54's reporter, which the tier does not use. `scripts/regression.sh gateway --openclaw 2026.11.13`: 28 passed, 3 skipped (both new tests pass; HEAD baseline 26 passed, 3 skipped). `--openclaw 2026.10.3`: 28 passed, 3 skipped (#132's test skips there by design: 2026.10 keeps the chat on a tool list change; #133's runs and passes). The 2026.11.13 tier ran before #133's test dropped its version skip, which changes nothing on 2026.11. `scripts/ci-check.sh`: green (2392 passed, 117 skipped).
- Live history-continuity (a)(b)(b2)(d)(e), `--retry=0`, fixed plugin: 5 passed before the review patches; after them, on the final build, (a)(b)(b2)(d)(e) 5 passed ((c) filtered out).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (fix wave after release dry run 46723236936). The coordinator ran a quick review; all six findings were applied as patches (see Review Triage Log), with the red and green runs above. Status done.
