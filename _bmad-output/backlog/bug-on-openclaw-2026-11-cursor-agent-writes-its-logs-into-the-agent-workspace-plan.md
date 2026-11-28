---
title: "On OpenClaw 2026.11, cursor-agent writes its logs into the agent's workspace"
type: 'bugfix'
ticket: '34'
created: '2026-11-28'
status: 'in-review'
baseline_revision: '03035c924c96d3bf34733a0e32ec6141f3fc06bd'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick]
review_loop_iteration: 1
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** OpenClaw 2026.11 points every CLI run's `TMPDIR`, `TMP`, and `TEMP` at `<workspace>/.openclaw/tmp` (`prepareAgentExecScratch`), and cursor-agent writes `cursor-agent-logs-<uid>/` and `.cursor/tmp-*` into its temp dir, so a `cursor-cli` turn leaves CLI files in the user's workspace (AD-7). Found by the live tier on 2026.11.11 (`images-compaction` (c), `success-signal`).

**Approach:** One core rule for the env of every CLI process of a turn (ACP process, version check, usage reader, session discard): a temp variable that lies in the working directory (as given or as its real path) or is an OpenClaw `.openclaw/tmp` scratch gets the Gateway's own value, or is left out when the Gateway has none; then the home's env as before.

## Boundaries & Constraints

**Always:** Keep a temp value outside the user's files (a user's own `TMPDIR`). The home's env still wins (AD-6). One function in `src/core/env.ts`, used at every former `{ ...ctx.env, ...home.env }` site. The fake imitates the real CLI (`FAKE_CURSOR_TMP_LOGS=1`).

**Never:** Remove or touch the host's `.openclaw/tmp` folder (it is OpenClaw's, made for every CLI run and every `exec`). Write a per-turn temp dir into the agent home. Name a CLI in the core (AD-2).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| 2026.11 scratch | `TMPDIR=<cwd>/.openclaw/tmp`, Gateway `TMPDIR=/gw` | CLI gets `/gw` | none |
| Gateway has none | `TMP=<cwd>/x`, Gateway no `TMP` | `TMP` left out | none |
| Scratch above cwd | `TMPDIR=<root>/.openclaw/tmp`, cwd `<root>/sub` | replaced | none |
| Outside | `TMPDIR=/var/tmp` | kept | none |
| Symlinked cwd | `TMPDIR` under the real path of a linked cwd | replaced | unreadable path: compared as given |
| Gateway's own inside | Gateway `TMPDIR=<cwd>/tmp` | variable left out | none |

</intent-contract>

## Code Map

- `.regression/openclaw-2026.11.11/openclaw/node_modules/openclaw/dist/exec-scratch-*.mjs` -- `prepareAgentExecScratch(root)`: `mkdir .openclaw/tmp`, returns `{TMPDIR, TMP, TEMP}` (real path).
- `.../dist/execute.runtime-*.mjs` -- `executePreparedCliRun`: `resolveCliChildEnv(..., await prepareAgentExecScratch(sessionEntry?.sessionRoot ?? cwd ?? workspaceDir))` for every non-node CLI run.
- `src/core/env.ts` -- new `cliProcessEnv(turn, homeEnv, gatewayEnv)`, `TEMP_ENV_KEYS`.
- `src/core/attach-session.ts` -- `AttachDeps.processEnv`; open, side-question discard, capability-mismatch discard.
- `src/core/execute.ts` -- `ExecuteOptions.gatewayEnv` (tests), `processEnv`; version check and usage reader.
- `test/fixtures/fake-cursor-agent.mjs` -- `FAKE_CURSOR_TMP_LOGS=1`.
- `test/regression/gateway/workspace.regression.test.ts` (new), `test/regression/harness.ts` (`startRegressionGateway` `env`).
- `test/live/harness.ts` -- `openclawAtLeast2026_11`, `hostRunScratch` (the host's empty scratch, allowed by the live workspace checks).
- `test/live/images-compaction.live.test.ts` (c), `test/live/success-signal.live.test.ts` -- allow only the host's empty scratch; success-signal attempts get sessions of their own across Vitest retries.

## Tasks & Acceptance

**Execution:**
- [x] `src/core/execute.test.ts` -- red test: the CLI, version check, and usage reader get the Gateway's temp dir
- [x] `test/regression/gateway/workspace.regression.test.ts` -- Gateway reproduction with the fake; red on the unfixed build on 2026.11.11
- [x] `src/core/env.ts`, `src/core/attach-session.ts`, `src/core/execute.ts` -- the fix
- [x] `src/core/env.test.ts` -- the matrix
- [x] live tests, CHANGELOG, `docs/providers/cursor.md`, MEMORY

**Acceptance Criteria:**
- Given 2026.11.11, when a turn runs through the Gateway, then the CLI's logs are in the Gateway's temp dir and the workspace gains only `.openclaw/` and `.openclaw/tmp/` (empty).
- Given 2026.10.3, when the Gateway tier runs, then it stays green.

## Implementation Notes

- Root cause, read in the 2026.11.11 sources: `prepareAgentExecScratch(root)` (`dist/exec-scratch-*.mjs`) runs `mkdir <root>/.openclaw/tmp` and returns `{TMPDIR, TMP, TEMP}` at its real path. `executePreparedCliRun` passes them through `resolveCliChildEnv` to every non-node CLI run, with root `sessionEntry?.sessionRoot ?? cwd ?? workspaceDir`. 2026.10.3 sets no temp dir. The plugin spread `ctx.env` into the CLI's env, so cursor-agent wrote `cursor-agent-logs-<uid>/` and `.cursor/tmp-*` there.
- Decision: move the CLI's temp dir, not the folder. The empty `.openclaw/tmp` is made by the host before the plugin runs (it also appears with a fake that writes nothing), and by every `exec`, so it is not the plugin's to remove (Never). The live workspace checks allow exactly that empty folder on 2026.11 or later (`hostRunScratch`), and nothing else.
- Decision: the Gateway's own value, or none. The system default is what the CLI used on 2026.10.x. A per-turn temp dir in the agent home was ruled out (Never).
- Decision: the rule names no CLI (AD-2; `test/import-boundary.test.ts` caught a first doc comment that did). It matches any path under the cwd, as given or as its real path, and any `.openclaw/tmp`, so a scratch at the session root above the cwd is also caught.
- The unit test `test/refactor-guards.test.ts` builds `AttachDeps` by hand. It now passes a `processEnv`.
- Real Cursor on 2026.11.11, after the live run: the logs are in `/tmp/cursor-agent-logs-0` (the Gateway sets no `TMPDIR`), and there are none under the state or the workspace.
- Ledger: no entry yet. `test/regression/ledger.toml` needs the GitHub issue number (not filed). Draft for the owner: `family = "workspace-writes"`, `tier = "live"`, `fixed = true`, tests:
  - `test/regression/gateway/workspace.regression.test.ts` "the CLI's runs log into the Gateway's temp dir" (gateway, reproduces true);
  - `src/core/execute.test.ts` "the Gateway's temp dir where the host's points into the workspace" (unit, false);
  - `src/core/env.test.ts` "cliProcessEnv" (unit, false);
  - `test/live/images-compaction.live.test.ts` "leaves only the files the test wrote in the workspace (c)" (live, true).
- Files:
  - code: `src/core/env.ts`, `src/core/attach-session.ts`, `src/core/execute.ts`;
  - unit tests: `src/core/env.test.ts` (new), `src/core/execute.test.ts`, `test/refactor-guards.test.ts`;
  - fixture and Gateway tier: `test/fixtures/fake-cursor-agent.mjs`, `test/regression/harness.ts`, `test/regression/gateway/workspace.regression.test.ts` (new);
  - live: `test/live/harness.ts`, `test/live/images-compaction.live.test.ts`, `test/live/success-signal.live.test.ts`;
  - docs and records: `CHANGELOG.md`, `docs/providers/cursor.md`, `MEMORY.md`.

## Plan Change Log

## Review Triage Log

### 2026-11-28 — Review pass 1 (quick, triaged by the coordinator; items for this plan)
- `[medium]` `[patch]` (7) No ledger entry for the issue now filed. Added the #107 entry (the four tests of the draft) and the #107 link on the CHANGELOG line.
- The other items of the pass are about ticket 35's live checks and the new bugs 36 and 37 (their own plans).

## Verification

**Commands:**
- `npm test`, `npm run typecheck` -- green
- `scripts/regression.sh gateway --openclaw latest` and `scripts/regression.sh gateway` -- green
- `LIVE_TESTS="test/live/images-compaction.live.test.ts test/live/success-signal.live.test.ts" scripts/regression.sh live --openclaw 2026.11.11` and `--openclaw 2026.10.3` -- green

**Results (2026-11-28):**
- `npm run typecheck`: green. `npm test`: 75 files passed, 34 skipped; 2191 tests passed, 109 skipped. A first full run had `test/batch-merge.test.ts` READY_RACE red under load (a 100 ms wait). It is green alone and does not touch this change.
- Unit: the `execute.test.ts` test was red before the fix and is green after. `env.test.ts`: 6 tests green.
- Gateway scenario on the unfixed build (baseline 03035c9), 2026.11.11: red, with the CLI log dirs at `<state>/workspace/.openclaw/tmp/cursor-agent-logs-0`. On the fixed build: green (54 s).
- Gateway tier, fixed, `--openclaw latest` (2026.11.11): 10 files, 20 passed, 4 skipped (by version), 0 failed (638 s). Baseline before: 19 passed, 4 skipped.
- Gateway tier, fixed, 2026.10.3: 10 files, 23 passed, 1 skipped, 0 failed (557 s).
- Live, real cursor-agent 2026.11.11-b912975, six affected files:
  - 2026.11.11: 29 passed, 2 skipped (the model-listing checks, no catalog here; ticket 35). `images-compaction` (c) and `success-signal` are green.
  - 2026.10.3: 31 passed.

## Auto Run Result

Status: built
Blocking condition: none
Review: review pass 1 (quick, triaged by the coordinator); its item for this plan is patched (ledger #107). The owner's review of the batch is next.
