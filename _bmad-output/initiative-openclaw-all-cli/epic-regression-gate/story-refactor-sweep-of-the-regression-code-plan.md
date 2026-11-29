---
title: 'Refactor sweep of the regression code'
type: 'refactor'
ticket: '10'
created: '2026-11-29'
status: 'in-progress'
baseline_revision: 'bf2ea7ffc2eb7fec07b6918003ecb20a648bd3e5'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: ['oversized']
deferred: []
---

<intent-contract>

## Intent

**Problem:** Tickets 4.1-4.7, 4.9 and 4.11 (and the bug tickets that added scenarios beside them) grew the regression code file by file: the scenario files repeat their Gateway setup and small helpers, two UI files repeat the auth-store and catalog reads, `regression.yml` holds the same tier step twice, waits on OpenClaw 2026.11 sit out a 30 s empty-catalog timeout at every Gateway start, the file order of a tier run is whatever Vitest's cache picks, and four review findings were deferred to this ticket.

**Approach:** Merge the repeats into the harness, the browser helpers, one shared usage fixture and one CI job script; drop dead options; shorten the waits that cannot show anything; pin the file order; handle every deferred item (or say why it stays deferred). No scenario's assertions change, and each touched scenario is proved red again under its mutation.

## Boundaries & Constraints

**Always:** every `it` keeps its assertions and its conditions; a helper that replaces repeated code does exactly what the code did; every touched scenario still fails under the mutation its ticket recorded (re-run here, the fix reverted in a scratch copy); offline tiers stay green on `min` (2026.10.3) and `latest`; `npm test` and the typecheck stay green; the actionlint job stays green.

**Never:** change `src/` (no deferred item is a real bug in it); change `test/live/` (live code: `history-continuity.live.test.ts` (c) is red on purpose, owner decision on upstream #109), or any live helper's behavior; fix shellcheck findings in workflows other epics added; change what a ledger entry names (titles stay).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Gateway start on 2026.11.x | `models.list` lists nothing offline | readiness ends `empty` after 5 s, not 30 s | models listed but never cursor-cli: still throws |
| Gateway start on 2026.10.x | catalog loads ~12 s after the port | readiness ends `cursor-cli` | empty for 30 s: `empty`, as before |
| Tier run order | any Vitest cache | files run in path order, every tier run | - |
| CI tier step | `scripts/regression-job.sh <tier>` with the step's env | same args, tee log, fallback result, `setup=done`, force_red, requests as the inline block | no result file: an `error` result; a `.tgz` dir without exactly one: exit 1 |
| actionlint | every workflow | shellcheck pass on; 0 findings | - |

</intent-contract>

## Code Map

- `test/regression/harness.ts` -- shared helpers; `chatSend` and `authLogin` each do the operator `connect` handshake; `openclawVersion` duplicates `test/live/harness.ts`'s (import that one, keep the throw on an unknown version); `startRegressionGateway` `emptyMs` default 30 s on every version; `gatewayAgentTurn(port, id, msg, timeoutMs, agent)` (no caller passes `timeoutMs`); `chatSend` `timeoutMs`/`settleMs` and `authLogin` `timeoutMs` never passed.
- `test/regression/gateway/*.regression.test.ts` -- repeated: beforeAll/afterAll setup (tracer, turn-process, reply-prompt, context-usage, backend-registration, update-path, workspace), `turnOutput`/`output`, `nonce`, `agent:main:explicit:` keys, the plugin's agent-home path, `CURSOR_CONFIG_KEY` (auth-setup, managed-cli), `waitCatalog` (auth-setup); tracer keeps its own copy of `chatMessageText` and of `finishRegression`.
- `test/regression/ui/*.ts` -- `storedProfiles` (provider-card, key-actions), `waitCatalog`/`restoreBase` (provider-card), three copies of the "reload the card until it lists the key" loop, `CURSOR_CONFIG_KEY` (provider-card, key-actions); context-tile repeats context-usage's #40/#97 turns and model row.
- `vitest.config.ts` -- regression runs: no file parallelism; add a path-order sequencer (deferred 4.3).
- `.github/workflows/regression.yml` -- `tier` and `live` jobs repeat one ~30-line run block; move it to `scripts/regression-job.sh`.
- `.github/workflows/ci.yml` -- actionlint `args: -color -shellcheck= -pyflakes=` (deferred 4.7); comment and `docs/setup.md` say shellcheck is off.
- `scripts/regression.sh` -- `[ … ] && [ … ] || usage` (SC2015).
- `scripts/release-gate.mjs` -- `runDecide`/`runCheck` exported, imported nowhere.
- Read only: `test/live/` (harness, tries reporter, turn meter), `scripts/live-tokens.mjs`, `scripts/issue-flow/`, `src/`.

## Tasks & Acceptance

**Execution:**
- [ ] `test/regression/harness.ts` -- add `useRegressionGateway`, `runOutput`, `shortId`, `explicitKey`, `cursorHome`, `CURSOR_CONFIG_KEY`, `waitCatalog`, `authStoreProfiles`; one operator-socket helper for `chatSend`/`authLogin`; version from the live harness; `emptyMs` 5 s where the catalog does not run offline; `gatewayAgentTurn` options object; drop the dead options -- one copy of each helper
- [ ] `test/regression/gateway/*.ts`, `test/regression/ui/*.ts` -- use them; `test/regression/usage-turns.ts` (new) for the shared #40/#97 turns; `readProviderCardUntil` in `browser.ts` -- no scenario's assertions change
- [ ] `vitest.config.ts` -- path-order sequencer for regression runs -- deferred 4.3
- [ ] `scripts/regression-job.sh` (new), `.github/workflows/regression.yml`, `test/regression-job-script.test.ts` (new) -- one tested job script
- [ ] `.github/workflows/ci.yml`, `docs/setup.md`, `test/release-workflow.test.ts` -- shellcheck on -- deferred 4.7
- [ ] `scripts/regression.sh`, `scripts/release-gate.mjs` -- SC2015; unexport the two dead exports
- [ ] the deferred 4.6 and 4.9 items -- handled or stated (Implementation Notes)
- [ ] `MEMORY.md` -- the tier facts that changed (order, readiness wait, job script)

**Acceptance Criteria:**
- Given the branch, when `npm test` and `npm run typecheck` run, then both are green.
- Given the branch, when `scripts/regression.sh gateway` and `scripts/regression.sh ui` run on `min` and on `latest`, then each passes (stated skips only).
- Given each touched scenario, when the fix it guards is reverted in a scratch copy, then that scenario fails.
- Given the workflows, when the shellcheck pass actionlint runs is emulated (`shellcheck` with actionlint's options on every `run:` block), then it reports nothing.
- Given this plan, when it is read, then it lists every removed or merged piece and every deferred item's outcome.

## Implementation Notes

- Decision (process): the full route asks for an implementing subagent; this session has no subagent tool, and the coordinator dispatched this session as the implementer and runs the independent review itself (its instruction: no reviewer subagents). So the plan is implemented here, and step 4's review subagents are not launched (see Review Triage Log).

## Plan Change Log

## Review Triage Log

## Verification

**Commands:**
- `npm run typecheck`, `npm test` -- expected: green
- `scripts/regression.sh gateway --openclaw min|latest`, `scripts/regression.sh ui --openclaw min|latest` -- expected: pass, stated skips only
- mutation runs (scratch copy, one fix reverted per run) -- expected: the scenario red
- shellcheck emulation of actionlint over `.github/workflows/*.yml` -- expected: 0 findings
