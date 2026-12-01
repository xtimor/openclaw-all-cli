---
title: "Without a login, OpenClaw 2026.10.34 lists cursor-cli/auto and counts it on the provider card"
type: 'bugfix'
ticket: '45'
created: '2026-12-01'
status: in-review
baseline_revision: '7855b422828bc9ca14f11c88a035eb7e1a6acdee'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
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

**Problem:** Release dry run 46260369274 found three #98 scenarios red only on OpenClaw 2026.10.34 (`extended-stable`), issues #116, #117 (T2) and #119 (T3). With no working login (a refused `CURSOR_API_KEY`, a degraded `status`), the plugin's catalog returned `cursor-cli/auto` as a placeholder row. OpenClaw 2026.10.3 hides a row it has no auth for; 2026.10.34's `prepareLogicalVisibleModelCatalog` (the same rule is in the code of 2026.10.10 and 2026.11.13; 2026.11.x runs no catalog offline, so the tier only shows it on 2026.10.34) keeps a catalog entry visible when it is a configured model (`configuredKeys.has(key) || authBacked`), so the Gateway's `models.list` kept `cursor-cli/auto` (`available: false`, `missing-auth`) and the Control UI card read "0 of 1 models available". The scenarios require no `cursor-cli` row and no model count on the card.

**Approach:** When the login probe gets an answer that is no login (`missing`, `unreadable`), the catalog returns the provider with `models: []` instead of the default row. A probe with no answer in time (new `AuthStatus` `unanswered`: a `status` or `about` timeout) keeps the default row, as before; the logged-in listing and its failed-listing fallback (Auto) stay. Reproduce red on 2026.10.34 first, then green on 2026.10.34, 2026.10.3 and latest. Update the two unit tests that pinned the old row, the P2 note, the docs, the changelog, the ledger (#116, #117, #119) and `MEMORY.md`.

</intent-contract>

## Boundaries & Constraints

**Always:** The three #98 scenarios stay as they are; the login probe, the API key method, the logged-in listing, its cache and its failed-listing fallback are unchanged; the provider entry keeps `baseUrl` and `api`.

**Never:** Weaken or skip a scenario; touch bug 37's `modelProvider` gate (#118 is reported to the owner, not built here).

## Implementation Notes

Oneshot: one line of plugin code, two unit tests, records.

- Decision: no row, not `null`. `null` means "not my provider" to the host (the catalog returns it for another provider id), which could keep an earlier result; the provider with an empty `models` list says "this provider, no model". Probed on 2026.10.34 and 2026.10.3 with a scratch gateway-tier file (log in and out with the API key method, then a degraded-status shim): `models.list` has no `cursor-cli` row after 10 s on both (before the fix 2026.10.34 showed `auto`, `available: false`, `missing-auth`, about 10 s after the catalog run), and an `openclaw agent` turn on `cursor-cli/auto` still reaches the backend (fake log: `initialize`, `session/new`, `session/prompt`).
- Decision: the root cause is a host change (2026.10.34 shows configured models without auth), but the plugin-side fix fits the scenarios' intent on every host: the placeholder row was never a model of the account, and 2026.10.3 and 2026.11.x Gateways never showed it. The UX cost: a logged-out user no longer sees `cursor-cli/auto (missing auth)` on hosts that would show it; the provider card still reads "Not configured".
- Decision: the failed-listing fallback (a working login, but the listing failed or the CLI listed nothing) keeps `cursor-cli/auto`: there the account has it and a turn can run.
- Decision (review item 2): "no answer" is told apart from "an answer that is no login". `AuthStatus` gets `unanswered` (port doc in `src/core/ports.ts`): the cursor adapter returns it when `status` times out (5 s) or `about` times out (30 s; an aborted run counts the same, `runCommand` resolves `timeout`). Its internal `checkKeyVerdict` returns `unanswered`; the public `checkKey` (the API key method) still maps it to `unknown`. The catalog offers Auto for `unanswered` only. Everything the CLI answered stays no login, including an `about` that exits without a recognized line (`unknown`): cursor-agent 2026.11.11 answers a refused key exactly that way, so it cannot be told from a network error that exits; a missing binary (`spawn-error`) is `missing`, as before. #117's degraded `status` is `unreadable`, so the #98 scenarios stay red before and green after.
- Decision (cache): the `unanswered` key verdict is cached with the `unknown` TTL (30 s), so a CLI whose network recovers is asked again exactly as soon as before; nothing else is cached on that path (the listing cache is only used with a working login). Consumers: `managed-install` (`login !== "missing"` keeps the CLI, "unclear"), the Connect "login" method (the "could not tell" message for `unanswered` too), `prepareSyntheticAuth` (only `available` counts): unchanged in effect.
- `src/core/synthetic-auth.ts`: answered-no-login returns `[]`, `unanswered` keeps `[defaultCatalogRow]`; the catalog doc comment says why (the host rule, the issues).
- `src/core/ports.ts` (`AuthStatus` + doc), `src/adapters/cursor/index.ts` (`unanswered` on timeout, `checkKeyVerdict`), `src/adapters/cursor/auth-probe-cache.ts` (`unanswered` verdict, `unknown` TTL), `src/core/managed-install.ts` (type), `src/core/provider-auth.ts` (message).
- `test/backend.test.ts`: "offers only Auto ... without a login or API key" becomes "offers no model, and does not start Cursor, without a login or API key (issues #116, #117, #119)", now also for the degraded status, and checks the provider keeps `baseUrl` and `api`. `test/profile-key.test.ts`: the no-key fallback expects no model. Review round 1: the cited unit test also covers a key `about` refuses (`FAKE_CURSOR_ABOUT: "invalid"`); new tests: "keeps offering Auto when the login probe gets no answer in time" (`test/backend.test.ts`), "says unanswered, not unreadable, when `status` or the key check gives no answer in time" (`src/adapters/cursor/index.test.ts`), and the `unanswered` cache TTL (`auth-probe-cache.test.ts`).
- `src/adapters/cursor/manifest.ts` P2 note, `docs/providers/cursor.md` (model list table rows for a refused key and for no login, P2 row), `docs/setup.md` (troubleshooting row), `CHANGELOG.md` (Unreleased, Fixed), `test/regression/ledger.toml` (#116, #117 gateway; #119 ui; family `auth-status`, as #98), `MEMORY.md` (the 2026.10.34 visibility rule; bug 37 on 2026.10.34).
- #118 (bug 37 scenario on 2026.10.34): not built. 2026.10.34 warns about a missing `modelProvider` but lacks 2026.11.5's self-binding filter, so the field hides the `cursor-cli` models from the configure picker (host-contract "bug 37" test run against 2026.10.34's dist). No plugin-side setting clears both; recorded in `MEMORY.md` and reported to the coordinator for the owner. Owner decision (2026-12-01): keep the warning on 2026.10.x; built as backlog 46 (a version split of the scenario, no plugin change).
- Live check: not run (no `CURSOR_API_KEY` in this session; the change is in the offline catalog branch).

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 7 findings — patch 7
- findings:
  - `[patch]` `docs/providers/cursor.md`: the "Listing fails (`cursor-agent` missing, ...)" row was wrong after the fix (a missing binary is a `missing` probe: no row, nothing logged). Changed: three rows (probe with no answer in time: Auto, nothing logged; listing fails with a working login: Auto, logged; `cursor-agent` missing: no row, nothing logged).
  - `[patch]` `src/core/synthetic-auth.ts`: `: []` caught every non-`available` status, including a `status`/`about` timeout that used to offer Auto. Changed: new `AuthStatus` `unanswered` (timeout or abort), Auto kept for it; see the Decision lines on why an `about` that exits unclear stays no login, and on the cache TTL.
  - `[patch]` `test/backend.test.ts`: the cited unit test now also covers a key `about` refuses; new unit tests for `unanswered` (catalog keeps Auto; adapter maps a timeout to it; cache TTL).
  - `[patch]` `docs/setup.md`: the "No `cursor-cli` models in the Gateway's list" row now names a missing login and points to the row above.
  - `[patch]` `docs/providers/cursor-card-latest.md`: dated note that the `auto` row without a credential is gone (backlog 45). The host rule is in the code of 2026.10.10, 2026.10.34 and 2026.11.13 (checked in the published dists), so the "only 2026.10.34" wording in the plan, MEMORY, CHANGELOG, code comment, ledger comment and `cursor.md` now says so.
  - `[patch]` AC2 and Verification: on 2026.11.x offline the #98 catalog scenarios skip as before (`catalogRuns` false); stated instead of "green on latest".
  - `[patch]` `cursor.md`: "a turn still reaches the plugin" scoped to what was checked (2026.10.3 and 2026.10.34).

## Verification

**Commands:**
- `scripts/regression.sh gateway --openclaw 2026.10.34` -- expected: red before (the two #98 scenarios, plus bug 37 = #118), the two #98 scenarios green after
- `scripts/regression.sh ui --openclaw 2026.10.34` -- expected: #98 red before, green after
- `scripts/regression.sh gateway|ui --openclaw min` -- expected: green; `--openclaw latest` -- expected: green, with the #98 scenarios skipped as before (2026.11.x runs no provider catalog offline, `catalogRuns` false)
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Before the fix (baseline `7855b42`), `scripts/regression.sh gateway --openclaw 2026.10.34`: 3 failed, 24 passed, 1 skipped: both #98 scenarios (`models.list: {"cursor":["auto"],"all":1}` where `[]` is required) and bug 37 (#118, the `missing modelProvider` line in the Gateway log). `scripts/regression.sh ui --openclaw 2026.10.34`: 1 failed, 7 passed: #98 (card text `cursor-cli · 0 of 1 models available` matches `/\b[1-9]\d* models?\b/`).
- After the fix, 2026.10.34: gateway 1 failed (bug 37 = #118 only, not in scope), 26 passed, 1 skipped, both #98 scenarios green; ui 8 passed.
- After the fix, min (2026.10.3): gateway 26 passed, 2 skipped (version-gated: #102 workspaceOnly, #80 on 2026.11.x); ui 8 passed.
- After the fix, latest (2026.11.13): gateway 24 passed, 4 skipped (the #98 and PR #96 catalog cases skip on 2026.11.x offline, as before: not a green #98 there); ui 5 passed, 3 skipped (context tile x2, Test connection; the #98 card case passes, its plugin-config part guarded by `catalogRuns` does not run there).
- Unit: `npx vitest run test/backend.test.ts test/profile-key.test.ts src/core` green (630 tests); `test/regression/ledger.test.ts` green (21).
- `scripts/ci-check.sh` green (plan gate, typecheck, `npm test` 79 files passed and 35 skipped, 2369 tests passed and 114 skipped, build, package allowlist 4 passed, `npm pack --dry-run`, install smoke `status=loaded`). A first run failed typecheck on the new unit test's env array (a union with optional keys); typed as `Record<string, string>[]`, test-only.
- Live check: not run (no `CURSOR_API_KEY`).
- After review patch round 1: unit `npx vitest run test/backend.test.ts test/profile-key.test.ts test/provider-auth.test.ts test/managed-sweep.test.ts src/adapters/cursor src/core` green (948 tests); 2026.10.34 gateway 26 passed, 1 failed (bug 37 = #118 only, built next as backlog 46), 1 skipped, both #98 green; 2026.10.34 ui 8 passed; min gateway 26 passed, 2 skipped; min ui 8 passed; `scripts/ci-check.sh` green (`npm test` 79 files passed and 35 skipped, 2372 tests passed and 114 skipped; build, allowlist, pack, install smoke `status=loaded`).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (release dry run 46260369274 findings #116, #117, #119); reproduced red on 2026.10.34 at T2 and T3 before the fix, green after on 2026.10.34, 2026.10.3 and 2026.11.13; `scripts/ci-check.sh` green. Status in-review: the coordinator reviews (quick) and marks it done. #118 was not built (see Implementation Notes).
