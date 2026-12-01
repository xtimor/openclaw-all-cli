---
title: "On OpenClaw 2026.11, models.list lists no cursor-cli model and the plugin's listing never runs"
type: 'bugfix'
ticket: '50'
created: '2026-12-01'
status: done
baseline_revision: 'ae2329ad67d8b34527e15cea9a5f927ec609d6af'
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

**Problem:** In release dry run 46680316375, the live tier on OpenClaw 2026.11.13 failed six tests (#123-#128). The Gateway's `models.list` never listed a cursor-cli model, and the plugin's listing never ran. MEMORY's suspicion (the remote catalog refresh being skipped under memory pressure) was wrong. In OpenClaw 2026.11, `resolvePluginDiscoveryProvidersRuntime` replaces the provider-catalog entry's provider (`dist/provider-discovery.js`, which has `catalog`) with the plugin's runtime `api.registerProvider` provider once the plugin is loaded. `resolveRuntimePluginDiscoveryProviders` then drops a provider that has neither `catalog` nor `staticCatalog`, and the runtime provider had neither.

**Approach:** Give the runtime provider the same catalog hook as the entry: `createSyntheticAuthProvider(adapter, createModelCatalog(adapter, { warn })).catalog`. Pin it with a unit test and a Gateway scenario that are red on the old build. Adapt the scenarios that the now-running catalog touches, without weakening them.

</intent-contract>

## Boundaries & Constraints

**Always:**
- One catalog: the same listing, order and provider filter for the entry and the runtime provider.
- 2026.10.x unchanged.

**Never:**
- Change the listing (`createModelCatalog`), the auth hooks or the provider-catalog entry.
- Weaken a test's assertion.

## Implementation Notes

Oneshot.

- Host evidence (2026.11.13 dist, the same code in 2026.11.10):
  - In `provider-discovery.runtime-C5AzoG5n.mjs`, `resolvePluginDiscoveryProvidersRuntime` merges an `entries` plan with the loaded registry (`registryScope: "loaded"`). It replaces a provider of the same id and plugin with the registry's.
  - 2026.10.3 and 2026.10.34 do `if (plan.kind === "entries") return plan.providers`.
  - Instrumented `resolveImplicitProviders`: provider ids `["cursor-cli"]`, owner `["openclaw-all-cli"]`, and an empty provider list after the filter.
  - With the fix, `catalog.run` runs on 2026.11.13 and `models.list` lists `auto`, `fake-fast` and the other fake models offline, while catalog.openclaw.ai is unreachable (403 through the proxy here).
- `src/core/register.ts`: the runtime provider gets `catalog` (cast `as never`, because the SDK's `ProviderPluginCatalog` type wants `maxTokens` on every row and the rows leave limits to the host, as the entry's do). This type-checks against the plugin SDK of 2026.10.3 and of 2026.11.13.
- `src/core/catalog.ts`: `sharedModelCatalog(adapter, warn)` is the process's one catalog per adapter (one TTL cache, one in-flight listing and one warn-once flag). Both `src/provider-discovery.ts` and `registerAdapters` take it, so one listing serves both providers. The last caller's `warn` is the sink.
- `test/backend.test.ts`: new test "gives the runtime provider the account's model catalog, the same as the provider-catalog entry's".
  - The runtime provider's catalog has the entry's `order`, lists the fake's five models for `cursor-cli`, and returns null for another provider id.
  - Red on HEAD (`expected undefined to be 'late'`).
- `test/backend.test.ts`: new test "serves the runtime provider and the provider-catalog entry from one listing". The two catalogs run at once, then the runtime one again, and the fake logs one `session/new`. It is red with a separate `createModelCatalog` in `register.ts` (2 listings).
- `test/regression/gateway/backend-registration.regression.test.ts`: new scenario "#123: the Gateway's models.list lists the CLI's own models as available cursor-cli rows, with no remote model catalog".
  - It uses refreshed rows, so the rows are this Gateway's listing.
  - It checks that every row is `available === true` and that this file's fake ran a listing (`listingPids`).
  - Red on HEAD on 2026.11.13 (rows `[]`).
- `test/regression/harness.ts`:
  - `refreshedCursorRows(port, holds, timeoutMs)`: `models.list {refresh: true}` until `holds`. 2026.11 keeps the prepared catalog in its state and serves it at the next start, so a plain read can show an earlier Gateway's rows. On timeout it throws with the last rows and the last failed call's error.
  - `listingPids(lines, listingCwd = tmpdir())`: pids whose `session/new` `cwd` is the Gateway's temp dir, where `listModels` opens its throwaway session. A chat opens in its workspace.
  - `useRegressionGateway` starts its Gateway with `requireCatalog: true` on every version. Its files' fakes have a working login, so a start that never lists cursor-cli throws instead of ending `empty`.
  - The `runsOfflineCatalog` and `startRegressionGateway` comments match the code. The checks still gated on `runsOfflineCatalog()` (auth-setup's Test connection and #98, managed-cli, update-path, the UI tier) stay 2026.10-only; enabling them on 2026.11 is a follow-up.
- Adapted because the catalog now runs on 2026.11 (both were green there before only because nothing was listed):
  - `context-usage` #12/#46 reads refreshed rows until this file's `fake-mini` is listed. Before, it read the stored rows of an earlier file's fake. Its skip on an `empty` catalog is gone: it runs on every version.
  - `lost-chat` bug 36 leaves out the Gateway's listing processes (by cwd) from the processes it counts for the lost chat.
  - `backend-registration` bug 37 counts the new chats without the listing processes (by cwd), so its count does not depend on whether the catalog cache was warm.
- `test/live/turn-latency.live.test.ts`, P4 "keeps one cursor-agent process for four turns, starting with the first": once listings ran, the check reached its real assertion and failed once on 2026.11.13.
  - It saw 2 `cli live session start` lines and a `cli session reset: provider=cursor-cli reason=prompt-tools` before turn 2.
  - Its wait read the main agent's stored rows, but 2026.11 keeps a catalog per agent.
  - The wait now asks `models.list {agentId: <new agent>, refresh: true}`. Both parameters exist on 2026.10.3 too. The assertion is unchanged.
  - That the first turn ran before the new agent had rows is inferred from bug 8's mechanism, not traced.
- Ledger:
  - #123-#128, family `model-catalog`, tier live. Each issue's live test has `reproduces = true`.
  - The gateway scenario has `reproduces = true` for #123 and `false` for the others.
  - The unit test has `reproduces = false` and is named for every issue from #123 to #128.
- Docs: `docs/providers/cursor.md` (2026.11 without catalog.openclaw.ai still lists cursor-cli; the list is kept across restarts), `CHANGELOG.md` (Fixed) and `MEMORY.md` (the wrong suspicion corrected, plus the cause, the stored and per-agent catalog, and the P4 wait).

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 10 findings for this ticket, all patch
- findings:
  - `[patch]` (1) The #129/#130 ledger entries and the P7/P3 MEMORY note were in this ticket's commit, and its message said #123-#130. Changed: the two local commits were rebuilt, so they and the backlog 51 files are in the ticket-51 commit, and this commit's message says #123-#128.
  - `[patch]` (2) Ledger #126, #127 and #128 did not name the unit test (AC4). Changed: they now name "gives the runtime provider the account's model catalog…" beside the gateway scenario.
  - `[patch]` (3) The #123 scenario accepted rows without `available`. Changed: `row.available === true`, as the live test requires.
  - `[patch]` (4) `listingPids` went by call shape (no prompt, no load), so a lost-chat process that died after `session/new` would have been hidden. Changed: a listing is a `session/new` whose `cwd` is the Gateway's temp dir (`listModels` uses `cwd: tmpdir()`); a chat opens in its workspace. The `#123` scenario's `listingPids(...).size > 0` check shows the cwd match holds in the tier.
  - `[patch]` (5) Bug 37 counted `session/new` across all pids, so its result depended on whether the #123 scenario had warmed the catalog cache. Changed: it counts new chats without the listing pids (by cwd).
  - `[patch]` (6) The third skip on 2026.11.13 is not #12/#46, which ran and passed on 2026.11.13 in the first tier run. The three skips there are auth-setup's PR #96 Test connection and its two #98 checks, all gated on `runsOfflineCatalog()` (OpenClaw 2026.11 answers `models.probe` with `format` offline without starting the CLI, and those checks were never shown to hold on 2026.11; their skip text, which still said 2026.11 runs no provider catalog, now says so). The two skips on 2026.10.3 are reply-prompt #102 `tools.fs.workspaceOnly` and update-path's 2026.11-only #80 check. Still changed, so #12/#46 cannot skip silently: `useRegressionGateway` requires the listing on every version, #12/#46 has no skip, and the harness comments match the code.
  - `[patch]` (7) `refreshedCursorRows` swallowed the call error. Changed: it keeps the last error and throws with it and the last rows when the wait times out.
  - `[patch]` (8) The runtime provider had its own `createModelCatalog` (its own cache, in-flight map and warn flag). Changed: `sharedModelCatalog` gives one catalog per adapter to both providers. A new unit test shows that one listing serves both; it is red with two catalogs.
  - `[patch]` (9) MEMORY: the sub-bullet that pointed at a deleted bullet now stands alone. The provenance-invalid sub-bullet is back under "Live tier on OpenClaw 2026.11.13", before the two new top-level notes. The older notes that said 2026.11.10 offline lists no model, or runs no plugin catalog without catalog.openclaw.ai, now say it was the plugin bug fixed here.
  - `[patch]` (10) `docs/providers/cursor.md` said "two ways (seen on 2026.11.11)" over three items. Changed: "three ways (the first seen on 2026.11.11, the other two checked on 2026.11.13)".

## Verification

**Commands:**
- `npx vitest run test/backend.test.ts test/regression/ledger.test.ts` -- expected: green
- `scripts/regression.sh gateway --openclaw 2026.11.13` and `--openclaw min` -- expected: green
- Live on 2026.11.13 with `--retry=0`: the three model-catalog tests, the two operations listing tests, and P4 -- expected: green
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Unit: `test/backend.test.ts` and the ledger test passed, 123 tests. The new test was red on the HEAD `register.ts`.
- Gateway tier, HEAD build, 2026.11.13: only the #123 scenario failed (rows `[]`), and 24 passed.
- Gateway tier, fixed build, 2026.11.13: 26 passed, 3 skipped, plugin sha256 821039b7…
- Gateway tier, fixed build, 2026.10.3: 27 passed, 2 skipped.
- Live on 2026.11.13 (cursor-agent 2026.11.11 pinned, fixed plugin, `--retry=0`):
  - model-catalog: "lists the account's Cursor models…", "appears in `openclaw models list --provider cursor-cli`" and "runs a turn on the selected non-auto model…" passed.
  - operations: "locks the model listing's process…" and "stops a hung model listing…" passed.
  - P4: failed once with the old wait (above), then passed 2 of 2 with the per-agent wait.
- `scripts/ci-check.sh` green: plan gate, typecheck, 79 files passed and 35 skipped, 2386 tests passed and 115 skipped, build, allowlist, pack, install smoke `status=loaded`. The first run failed `import-boundary` (the new `register.ts` comment named the CLI); the comment was reworded, which changes no behavior. The tier and live runs above used the build before that rewording.
- After review patch round 1 (final tree):
  - `npx vitest run test/backend.test.ts test/regression/ledger.test.ts test/import-boundary.test.ts src/core`: 649 passed. The new one-listing test is red with a separate catalog in `register.ts` (2 listings).
  - Gateway tier on 2026.11.13: 26 passed, 3 skipped (auth-setup PR #96 and two #98, gated on `runsOfflineCatalog()`), plugin sha256 0794f584…. The #123, #12/#46, bug 36 and bug 37 scenarios passed.
  - Gateway tier on 2026.10.3: 27 passed, 2 skipped (reply-prompt #102 `workspaceOnly`, update-path's 2026.11-only #80).
  - `scripts/ci-check.sh` green: plan gate, typecheck, 79 files passed and 35 skipped, 2387 tests passed and 115 skipped, build, allowlist, pack, install smoke `status=loaded`.
  - The live checks were not rerun after the patch round. The plugin change in it (the shared catalog) is covered by the unit test and the two tiers.

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (fix wave after release dry run 46680316375). The coordinator ran a quick review, and the same implementer fixed all 10 findings as patches (see Review Triage Log). `scripts/ci-check.sh` is green on the final tree, and so is the Gateway tier on 2026.11.13 and on 2026.10.3. Status done.
