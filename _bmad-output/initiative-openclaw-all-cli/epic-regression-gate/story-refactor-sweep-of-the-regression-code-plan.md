---
title: 'Refactor sweep of the regression code'
type: 'refactor'
ticket: '10'
created: '2026-11-29'
status: done
baseline_revision: 'bf2ea7ffc2eb7fec07b6918003ecb20a648bd3e5'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: ['oversized']
deferred:
  - summary: >-
      A regression check that PROVIDER_LABEL shows in `openclaw models auth login` (carried from 4.6).
    evidence: |-
      Only that command's interactive provider picker shows the label, and the command refuses to run without a TTY
      ("models auth login requires an interactive TTY", OpenClaw 2026.10.3). The Control UI and chat /login render the
      manifest groupLabel, which #36 checks. A check needs a pseudo-terminal driver per OpenClaw version; the unit tests
      pin the label at registration. See Implementation Notes.
    location: >-
      test/regression (no file yet)
    severity: low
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
- [x] `test/regression/harness.ts` -- add `useRegressionGateway`, `runOutput`, `shortId`, `explicitKey`, `cursorHome`, `CURSOR_CONFIG_KEY`, `waitCatalog`, `authStoreProfiles`; one operator-socket helper for `chatSend`/`authLogin`; version from the live harness; `emptyMs` 5 s where the catalog does not run offline; `gatewayAgentTurn` options object; drop the dead options -- one copy of each helper
- [x] `test/regression/gateway/*.ts`, `test/regression/ui/*.ts` -- use them; `test/regression/usage-turns.ts` (new) for the shared #40/#97 turns; `readProviderCardUntil` in `browser.ts` -- no scenario's assertions change
- [x] `vitest.config.ts` -- path-order sequencer for regression runs -- deferred 4.3
- [x] `scripts/regression-job.sh` (new), `.github/workflows/regression.yml`, `test/regression-job-script.test.ts` (new) -- one tested job script
- [x] `.github/workflows/ci.yml`, `docs/setup.md`, `test/release-workflow.test.ts` -- shellcheck on -- deferred 4.7
- [x] `scripts/regression.sh`, `scripts/release-gate.mjs` -- SC2015; unexport the two dead exports
- [x] the deferred 4.6 and 4.9 items -- handled or stated (Implementation Notes)
- [x] `MEMORY.md` -- the tier facts that changed (order, readiness wait, job script)

**Acceptance Criteria:**
- Given the branch, when `npm test` and `npm run typecheck` run, then both are green.
- Given the branch, when `scripts/regression.sh gateway` and `scripts/regression.sh ui` run on `min` and on `latest`, then each passes (stated skips only).
- Given each touched scenario, when the fix it guards is reverted in a scratch copy, then that scenario fails.
- Given the workflows, when the shellcheck pass actionlint runs is emulated (`shellcheck` with actionlint's options on every `run:` block), then it reports nothing.
- Given this plan, when it is read, then it lists every removed or merged piece and every deferred item's outcome.

## Implementation Notes

- Decision (process): the full route asks for an implementing subagent; this session has no subagent tool, and the coordinator dispatched this session as the implementer and runs the independent review itself (its instruction: no reviewer subagents). So the plan is implemented here, and step 4's review subagents are not launched (see Review Triage Log).

**Removed or merged** (one copy of each now, in `test/regression/harness.ts` unless named):

| Piece | Copies before | Now |
|-------|---------------|-----|
| a scenario file's beforeAll/afterAll (temp dir, chat store, fake, `cursor-cli.command` + primary model, Gateway, `finishRegression`) | tracer, turn-process, reply-prompt, context-usage, backend-registration, update-path, workspace | `useRegressionGateway(name, {store, fakeEnv, model, logFile, gatewayEnv, prepare})`, called in the describe body |
| tracer's own afterAll (stop, wait for the fakes, kill, remove) | tracer (a copy of `finishRegression`) | `finishRegression` through `useRegressionGateway` |
| tracer's `messageText` | tracer (a copy of `chatMessageText`) | `chatMessageText` |
| `nonce()` / `randomUUID().slice(0, 8)` | 14 files | `shortId()` |
| `agent:<agent>:explicit:<id>` keys (`sessionKey`) | tracer, turn-process, reply-prompt, context-usage, multi-agent (both agents), context-tile | `explicitKey(id, agent = "main")` |
| `turnOutput` / `output` (`exit N --- stdout --- stderr`, uncut) | tracer, turn-process, reply-prompt, context-usage, backend-registration (2), workspace, multi-agent | `runOutput(run)` |
| the plugin's agent home path | turn-process, reply-prompt, lost-chat | `cursorHome()` |
| `describeLines` (fake log lines) | turn-process, auth-setup | `describeFakeLines` (auth-setup's form: with `keyed`, `(none)` when empty; messages only) |
| `CURSOR_CONFIG_KEY` | auth-setup, managed-cli, provider-card, key-actions | exported beside `CURSOR_COMMAND_KEY` (now derived from it) |
| `catalogNow` / `waitCatalog` | auth-setup, provider-card | `catalogNow(port)`, `waitCatalog(port, holds, timeoutMs)` (auth-setup's shape; provider-card's lacked `all`) |
| `storedProfiles` (auth store through `models.probe`, asserting a results list) | provider-card, key-actions | `authStoreProfiles(port)` |
| "the catalog must list cursor-cli: 120 s waits, throw otherwise" | auth-setup, provider-card, context-tile | `startRegressionGateway({requireCatalog})` (no empty end; since review pass 1 inside the one start deadline) |
| the operator `connect` handshake (challenge, connect request, refusal error) | `chatSend`, `authLogin` | `operatorSession` (private) |
| `openclawVersion` parsing | regression harness and `test/live/harness.ts` | not merged after all (review pass 1): the live harness keeps a failed reading as `[0, 0, 0]` for the rest of the run, which the regression tier must not; the regression one reads its own again, throws with the text it read, and keeps only a good reading |
| the #40/#97 usage turns, the 256k model row, `plain()`, the session reading | context-usage, context-tile | `test/regression/usage-turns.ts` (`USAGE_MODEL_ROW`, `USAGE_MODEL`, `USAGE_WINDOW`, `plainUsage`, `SUMMED_TURNS`, `FALLING_TURNS`, `sessionReading`) |
| "reload the card every 3 s for 30 s until it does / does not list the key" | provider-card #39, key-actions `saveKeyAndReadCard`, key-actions Remove key | `browser.ts` `readProviderCardUntil(ui, holds)` + `listsKey` |
| the tier step (args, tgz check, `tee`, `PIPESTATUS`, error result, `setup=done`, force_red, requests) | `regression.yml` jobs `tier` and `live` | `scripts/regression-job.sh <tier>`, tested by `test/regression-job-script.test.ts` |

**Dead options dropped:** `chatSend`'s `{timeoutMs, settleMs}` and `authLogin`'s `timeoutMs` (no caller passed them; the values stay 180 s / 2 s and 120 s); `gatewayAgentTurn`'s positional `timeoutMs` (only multi-agent passed `undefined` to reach `agent`; now `{agent}`); `scripts/release-gate.mjs` no longer exports `runDecide`/`runCheck` (imported nowhere; the CLI entry calls them).

**Waits:** an empty `models.list` ends `startRegressionGateway`'s catalog wait after 30 s (unchanged), or after 5 s on 2026.11+ once the Gateway itself logged `remote model catalog refresh failed` (review pass 1: not by version alone, so a host that reaches catalog.openclaw.ai still waits for its rows; the start keeps its own log when the caller gives none). The start then also waits until `/readyz` no longer names `startup-sidecars` (the window the 30 s wait had hidden; Plan Change Log). Health, catalog and startup waits share one 180 s deadline (`GATEWAY_START_BUDGET_MS`), so a failed start reports by about 210 s, before the 300 s hook; `launchBrowser` gives up after 30 s. managed-cli keeps its explicit 5 s. No other wait was changed: the 2 s `readProviderCard` settle, the 3 s card reloads and the 700 ms dialog waits are polls that end early or wait for a page that has no signal to poll for.

**Kept as they are, with reason:** lost-chat (a profile, then a second Gateway on the same port), multi-agent (`isolatedState` before anything else), auth-setup and provider-card (a list of shims, logout and restore in afterAll), managed-cli (a Gateway per case), key-actions (no default model, `waitForCatalog: false`) and context-tile (starts nothing on 2026.11.x) keep their own beforeAll/afterAll and use the small helpers. The output formats that cut (update-path's last 4,000 characters, backend-registration's `plugins inspect`, managed-cli's turn evidence) stay local. context-usage's and context-tile's `expectBoundedAndRising` check different things (the row's reading vs the tile's limit and reading) and stay apart. Fake-agent hooks: every `FAKE_CURSOR_*` knob the epic added has a user (`FAKE_CURSOR_WORKER_LIFETIME_MS` predates the epic). Live tier helpers (`test/live/`, `scripts/live-tokens.mjs`): live code, not changed (Boundaries).

**File order (deferred 4.3, "pin the file order or reset config per file"):** pinned. `vitest.config.ts` gives regression runs (`OPENCLAW_ALL_CLI_REGRESSION=1`) a sequencer that sorts the files by path; Vitest's own order follows its cache of earlier runs. Gateway: auth-setup, backend-registration, context-usage, lost-chat, managed-cli, multi-agent, reply-prompt, tracer, turn-process, update-path, workspace (seen in the tier logs); UI: context-tile, key-actions, provider-card. Config reset per file: not done. Every file sets the config it needs and restores what it changes in a finally (cron jobs, `tools.fs.workspaceOnly`, the cursor-cli entry, the primary model), and the one config that changes how every later Gateway loads the plugin (a second agent) has its own state since bug 31 (`isolatedState`); a reset would also hide a leak a later file should see.

**shellcheck (deferred 4.7):** on. `ci.yml`'s actionlint runs `-color -pyflakes=` (its shellcheck pass on, pyflakes off: no workflow runs Python); the comment, `docs/setup.md` and `test/release-workflow.test.ts` (asserts the args) follow. The emulation (shellcheck 0.9.0 with actionlint's options and excludes on every `run:` block, `${{ }}` replaced as actionlint does) reports 0 findings before and after, so no workflow needed a fix. Risk: actionlint 1.7.9's image bundles a newer shellcheck (its CI run is the proof: the `actionlint` job passed on 020ad8c, job 141251280365). Downloading the actionlint and shellcheck release binaries was refused in this sandbox and it has no Docker daemon, so actionlint itself did not run here. `scripts/regression.sh`'s SC2015 (`[ ] && [ ] || usage`) is now an `if`; its remaining SC2317 notes are shellcheck 0.9.0 misreading the EXIT trap function.

**Tier time (deferred 4.9, "about 9.5 min per version"):** measured on this machine, Vitest's duration, same pass/skip counts before and after:

| Tier | Before (bf2ea7f) | After |
|------|------------------|-------|
| gateway, 2026.10.3 | 643.6 s | 679.9 s (noise: the waits there are the catalog's load, which the scenarios need before the first turn) |
| gateway, 2026.11.11 | 1008.4 s (13 starts each waited 30 s on an empty list) | 690.0 s (591.1 s on fdbb22d, with the startup wait, under a parallel ui run) |
| ui, 2026.10.3 | 232.0 s | 247.0 s (noise) |
| ui, 2026.11.11 | 158.1 s | 139.6 s |

On 2026.10.3 the time is in the scenarios themselves (auth-setup about 95 s, managed-cli about 75 s: catalog rebuilds after each config change and a Gateway per case) and in about 11 Gateway starts that wait for the catalog (about 12 s each); none of those waits can go without changing what a scenario proves. Stays as it is; the next scenario file adds one Gateway start.

**PROVIDER_LABEL in `openclaw models auth login` (deferred 4.6): stays deferred.** The label is shown only by that command's interactive provider picker (OpenClaw 2026.10.3 `auth-*.mjs`: `prompter.select({message: "Select a provider", options: [{label: provider.label}]})`, and the command throws `models auth login requires an interactive TTY` without one). The Control UI and the chat `/login` list render the manifest `groupLabel` (2026.10.3 `provider-login-options-*.mjs`: `label: choice.groupLabel ?? choice.choiceLabel`), which #36 checks in the browser. A check would need a pseudo-terminal driver (`script`) and a read of the picker's rendering per OpenClaw version, for a label the unit tests already pin at registration (`test/backend.test.ts`, `test/provider-auth.test.ts`). Not worth that machinery now; a TTY test harness would be its own ticket.

## Plan Change Log

- After ff3a36d: `useRegressionGateway`'s `config` and `gateway` options removed (no caller passed them: the same dead-option rule as the rest of this sweep).
- After ff3a36d (found in mutation run r7): #13 failed with `chat.send unavailable during gateway startup` (`startup-sidecars`). A probe (3 Gateway starts on 2026.11.11, `/readyz` and `/startupz` every 250 ms) showed the sidecars pending for 4.5-5.5 s after `health` answers, and a `chat.send` accepted as soon as `/readyz` stopped naming them. The old 30 s empty-catalog wait had hidden that window; the new 5 s one barely covers it. `startRegressionGateway` now also waits until `/readyz` no longer lists `startup-sidecars` (both versions serve the route; no route or another failing check ends the wait), after the catalog wait and with `waitForCatalog: false`. The tiers were run again on the result (Verification).
- 31b5db7's tier run: gateway 2026.10.3 failed PR #96 ("The login client could not reach the Gateway", right after #39). auth-setup alone: red 3 of 3 on 31b5db7, green on ff3a36d, so the new wait caused it. It read `/readyz` with `fetch`, which shares undici's connection pool with the global `WebSocket` that `authLogin` opens. fdbb22d reads `/readyz` through `node:http` on a connection of its own (`agent: false`); auth-setup alone is green on it, and the four tiers were run again on it.

## Review Triage Log

Step 4 review (quick, pinned by the coordinator): no review lens was launched in this session. The coordinator's instruction for this ticket is "do not spawn reviewer subagents; I run the independent review", so the plan is left at `in-review` for that review; its findings are triaged in a later pass.

Review pass 1 (the coordinator's independent review of 020ad8c): 5 patched.

- Patched (1, start budget): the health, catalog and startup waits each had the whole `timeoutMs`, so a start could take 360 s against the 300 s hook. Now one deadline (`GATEWAY_START_BUDGET_MS`, 180 s) for all three; a wait at the deadline overruns it by one call at most and a failed start stops the Gateway, so its error comes within about 210 s; `launchBrowser` gives up after 30 s (context-tile, provider-card and key-actions launch it after the start); docstring rewritten.
- Patched (2, empty wait by version): 5 s was chosen by version alone, so on a 2026.11 host that reaches catalog.openclaw.ai rows arriving after 5 s were missed (#12/#46 skipped, "listed but never cursor-cli" could not happen). Now an empty list ends the wait after 30 s, and after 5 s only when the Gateway logged `remote model catalog refresh failed` on a version that does not run the catalog offline (as the live `listingSkip` does); the start keeps its own log file when the caller gives none. Here that line comes every start: the 2026.11.12 Gateway tier took 617 s (no 30 s waits). Whether the GitHub runner reaches the catalog: not known yet. On 020ad8c every 2026.11.12 Gateway start in CI ended empty after 5 s (job 141251321847, 13 "lists no model at all"), which the old rule decided before the catalog could load; the Gateway logs are uploaded only for a red job, and the one 2026.11.x log artifact (run 46091784105, `regression-ui-logs-2026.11.10`) is on a blob host this sandbox cannot reach. The next CI run on this code tells: a runner that cannot reach the catalog logs the line and ends after 5 s as now; one that can waits for the rows, and then #12/#46 runs (or a start that lists models but never cursor-cli fails).
- Patched (3, mutation evidence): new mutations for the cases the plan listed only as green (tracer `openclaw agent`, PR #92 key kept, #102 without a write tool; key-actions Remove key stated as host behavior), and a run per touched file on the final code (a678467); the claim now lists each case and its runs (Verification).
- Patched (4, `openclawVersion`): the regression harness reads the version itself again (the live one keeps a failed reading as `[0, 0, 0]`): the error quotes the text it read, and only a good reading is kept, so the next call reads again.
- Patched (5, MEMORY.md): names the 7 files that use `useRegressionGateway` and the 7 that keep their own hooks (4 Gateway, 3 UI), as in Implementation Notes.
- CI evidence (no change): the `actionlint` job with shellcheck on passed on 020ad8c (job 141251280365), the proof the plan asked for in place of the local emulation.

## Verification

**Commands:**
- `npm run typecheck`, `npm test` -- expected: green
- `scripts/regression.sh gateway --openclaw min|latest`, `scripts/regression.sh ui --openclaw min|latest` -- expected: pass, stated skips only
- mutation runs (scratch copy, one fix reverted per run) -- expected: the scenario red
- shellcheck emulation of actionlint over `.github/workflows/*.yml` -- expected: 0 findings

**Results:**
- `npm run typecheck`: green. `npm test`: green (78 files passed, 35 skipped; 2294 tests passed, 115 skipped).
- Tiers on ff3a36d (the timings above, one tier at a time), then on fdbb22d (the startup wait; two tiers at a time, gateway 2026.10.3 676 s, gateway 2026.11.11 591 s, ui 245 s and 157 s), each run green: gateway 2026.10.3 26 passed / 2 skipped, gateway 2026.11.11 24 passed / 4 skipped, ui 2026.10.3 8 passed, ui 2026.11.11 5 passed / 3 skipped; the same counts and skips as bf2ea7f (the stated version skips: #80 old path and #102 `workspaceOnly` on 2026.10.x; on 2026.11.x, where the catalog stays empty offline, #12/#46, PR #96 and the two #98 cases, and in the UI tier tile #40/#97 and Test connection).
- Review pass 1, on a678467 (npm `latest` is now 2026.11.12): gateway 2026.10.3 26 passed / 2 skipped (727 s, beside mutation runs), gateway 2026.11.12 24 passed / 4 skipped (617 s, beside mutation runs), ui 2026.10.3 8 passed (244 s), ui 2026.11.12 5 passed / 3 skipped (124 s); the same skips as above. `npm run typecheck` and `npm test` (78 files passed, 35 skipped; 2294 tests passed, 115 skipped) green. CI on 020ad8c: every job green, `actionlint` with shellcheck on included (job 141251280365).
- Path order seen in every tier log (auth-setup first in the Gateway tier).
- shellcheck emulation: 0 findings over every workflow `run:` block; `scripts/regression.sh` clean of SC2015.

**Mutations** (scratch copy of ff3a36d per run; the later commits change only the Gateway start's waits, fixes reverted with the smallest edit the earlier plans recorded, only the named files run; several mutations per run where they touch different scenarios):

| Run | OpenClaw | Reverted | Red (target) | Red as a side effect | Green (not this run's target) |
|-----|----------|----------|--------------|----------------------|-------------------------------|
| r1 | 2026.10.3 | #11 (`bundleMcpMode`) | #11/#38 | #74 | #67 |
| r2 | 2026.10.3 | #12, #14, #67, #99, #13, PR #92, #80 (README), bug 36 | #12/#46, #14, #67, #99, #13, tracer `chat.send`, PR #92 key gone, #80 new path, bug 36 | two #102 cases (the doubled reply) | bug 37, #40, #97, #76, #11/#38, #74, tracer agent, PR #92 key kept |
| r3 | 2026.10.3 | #46, #40, #74, #76 | #12/#46, #40 (the turn fails in compaction: the bug's own symptom), #74, #76 | - | #97, #13, #102, #99, #11/#38, #67 |
| r4 | 2026.10.3 | #97, #105 (bug 31), #39, #98 degraded status | #97, both #105 cases, #39, #98 degraded status | PR #96 (no key saved) | #12/#46, #40, #98 refused key |
| r5 | 2026.10.3 | #98 key check, PR #96 | #98 refused key, PR #96 | - | #39, #98 degraded status |
| r6 | 2026.11.11 | bug 34 | bug 34 | - | - |
| r7 | 2026.11.11 | #102 (`hostWrites`) | both #102 cases with a write tool (`mode:ask`), the `workspaceOnly` one included | #13: refused as sent during Gateway startup (not the mutation: the race fixed below) | #76, #102 without a write tool, #99 |
| r8 | 2026.11.11 | bug 37 (no `modelProvider`) | bug 37 (`cli backend "cursor-cli" is missing modelProvider`) | - | #14 |
| u1 | 2026.10.3 | #36 (`groupLabel`), #40 | #36, tile #40 | #35/#45, #39, #98 (they open the choice by its group label) | tile #97 |
| u2 | 2026.10.3 | #35 (`files`), #97, #39 | #35/#45 (no icon drawn), tile #97, #39 | key-actions Test connection and Remove key (no key saved) | tile #40, #36, #98 |
| u3 | 2026.10.3 | #45 (manifest icon), #98 key check, PR #96 | #35/#45 (manifest icon never asked), #98, Test connection | - | #36, #39, Remove key |

**Mutations on the final code** (review pass 1; scratch copies of a678467, which has every start-wait change; at least one run per touched file; new mutations for the cases the first round had only green):

| Run | OpenClaw | Reverted | Red (target) | Red as a side effect | Green (not this run's target) |
|-----|----------|----------|--------------|----------------------|-------------------------------|
| F1 | 2026.10.3 | #14, #12, bug 36, #105, #11, #80 (README), #39 | #14, #12/#46, bug 36, #11/#38, #80 new path, #39 | #74 and both #105 cases (m11's: every chat process ends, "kept alive=false"), context-usage #97, PR #96 (no key saved) | #40, bug 37, #67, both #98 |
| F2 | 2026.10.3 | PR #92 key kept (the sweep no longer keeps the install for a saved key), #102 without a write tool (every no-exec turn opens in the acting mode) | PR #92 key kept (`managed folder present=false`), #102 without a write tool (`mode:agent`, expected `mode:ask`) | - | PR #92 key gone, #13, #76, #102 with a write tool, #99 |
| F3 | 2026.10.3 | tracer (the CLI's reply text, streamed and final, emptied) | tracer `openclaw agent` (exit 1), tracer `chat.send` | - | - |
| F4 | 2026.10.3 | PR #92 key gone (no sweep at start) | PR #92 key gone | - | PR #92 key kept |
| F5 | 2026.11.12 | bug 34, #102 with a write tool | bug 34, both #102 cases with a write tool (the `workspaceOnly` one included) | - | #13, #76, #102 without a write tool, #99 |
| F6 | 2026.11.12 | bug 37 | bug 37 | - | #14 |
| F7 | 2026.10.3 | #105 alone (F1's side effect hid it) | both #105 cases ("ended chat pids alive=true") | - | - |
| U1 | 2026.10.3 | #36, tile #97, PR #96 | #36, tile #97 | #35/#45, #39, #98 and both key-actions cases (they open the dialog by the group label) | tile #40 |
| U2 | 2026.10.3 | PR #96 alone on key-actions (U1's side effect hid it) | Test connection ("does not report Connected") | - | Remove key |

Two first tries stayed green and were replaced: emptying only the streamed text events left the tracer green (the host also takes the final result's text), and emptying only the result text did too; F3 empties both.

**Per case** (every `it` of the 14 touched files): red under its own fix's revert, in the first round (r/u, ff3a36d) and in the final-code round (F/U, a678467) where listed there:
- Gateway: #11/#38 (r1, F1), #74 (r3), #67 (r2), #12/#46 (r2, r3, F1), #40 (r3), #97 (r4), #14 (r2, F1), bug 37 (r8, F6), #13 (r2), #76 (r3), #102 with a write tool (r7, F5), #102 `workspaceOnly` (r7, F5), #102 without a write tool (F2), #99 (r2), tracer `chat.send` (r2, F3), tracer `openclaw agent` (F3), PR #92 key gone (r2, F4), PR #92 key kept (F2), #105 both (r4, F7), bug 36 (r2, F1), #39 (r4, F1), #98 refused key (r5), #98 degraded status (r4), PR #96 (r5), #80 new path (r2, F1), bug 34 (r6, F5).
- UI: #35/#45 (u2, u3), #36 (u1, U1), #39 (u2), #98 (u3), tile #40 (u1), tile #97 (u2, U1), Test connection (u3, U2).
- Not red under a plugin revert, case by case: #80 old path shows the bug's original condition (OpenClaw 2026.11 refuses `plugins update` while the Gateway runs), a host behavior with no plugin fix; its plugin side, the README path, is #80 new path. key-actions Remove key: the removal is OpenClaw's own (`models.authLogout`; `src/core/provider-auth.ts`: "OpenClaw's own Remove key removes the profile"), and the plugin has no code on that path; its plugin side is that the key is saved as an auth-store profile at all (#39's fix), and with that fix reverted (u2) the case is red at its first step ("the card does not list the saved key"), before Remove key.

The scratch tooling is outside the repo (`m410/mutate.py`, `m410/mutrun.sh` in the session scratchpad).

## Auto Run Result

- Status: done (2026-11-29).
- Review: quick review pass 1 (one context-free reviewer, 6 findings; 5 patched, the actionlint finding closed by the CI job passing with shellcheck on).
- Proof: CI green on 13abd04 (actionlint, check, Gateway and UI tiers on 2026.10.3 and 2026.11.12); mutation table above on the final code.
- Left: the PROVIDER_LABEL check in `openclaw models auth login` stays deferred (needs a TTY harness).
