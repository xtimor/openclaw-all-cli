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

**Problem:** Release dry run 46260369274 found three #98 scenarios red only on OpenClaw 2026.10.34 (`extended-stable`), issues #116, #117 (T2) and #119 (T3). With no working login (a refused `CURSOR_API_KEY`, a degraded `status`), the plugin's catalog returned `cursor-cli/auto` as a placeholder row. OpenClaw 2026.10.3 hides a row it has no auth for; 2026.10.34's `prepareLogicalVisibleModelCatalog` keeps a catalog entry visible when it is a configured model (`configuredKeys.has(key) || authBacked`), so the Gateway's `models.list` kept `cursor-cli/auto` (`available: false`, `missing-auth`) and the Control UI card read "0 of 1 models available". The scenarios require no `cursor-cli` row and no model count on the card.

**Approach:** The catalog's logged-out branch returns the provider with `models: []` instead of the default row; the logged-in listing and its failed-listing fallback (Auto) stay. Reproduce red on 2026.10.34 first, then green on 2026.10.34, 2026.10.3 and latest. Update the two unit tests that pinned the old row, the P2 note, the docs, the changelog, the ledger (#116, #117, #119) and `MEMORY.md`.

</intent-contract>

## Boundaries & Constraints

**Always:** The three #98 scenarios stay as they are; the login probe, the API key method, the logged-in listing, its cache and its failed-listing fallback are unchanged; the provider entry keeps `baseUrl` and `api`.

**Never:** Weaken or skip a scenario; touch bug 37's `modelProvider` gate (#118 is reported to the owner, not built here).

## Implementation Notes

Oneshot: one line of plugin code, two unit tests, records.

- Decision: no row, not `null`. `null` means "not my provider" to the host (the catalog returns it for another provider id), which could keep an earlier result; the provider with an empty `models` list says "this provider, no model". Probed on 2026.10.34 and 2026.10.3 with a scratch gateway-tier file (log in and out with the API key method, then a degraded-status shim): `models.list` has no `cursor-cli` row after 10 s on both (before the fix 2026.10.34 showed `auto`, `available: false`, `missing-auth`, about 10 s after the catalog run), and an `openclaw agent` turn on `cursor-cli/auto` still reaches the backend (fake log: `initialize`, `session/new`, `session/prompt`).
- Decision: the root cause is a host change (2026.10.34 shows configured models without auth), but the plugin-side fix fits the scenarios' intent on every host: the placeholder row was never a model of the account, and 2026.10.3 and 2026.11.x Gateways never showed it. The UX cost: a logged-out user no longer sees `cursor-cli/auto (missing auth)` on hosts that would show it; the provider card still reads "Not configured".
- Decision: the failed-listing fallback (a working login, but the listing failed or the CLI listed nothing) keeps `cursor-cli/auto`: there the account has it and a turn can run.
- `src/core/synthetic-auth.ts`: logged-out branch returns `[]`; the catalog doc comment says why (2026.10.34 rule, the issues); `defaultCatalogRow` import dropped.
- `test/backend.test.ts`: "offers only Auto ... without a login or API key" becomes "offers no model, and does not start Cursor, without a login or API key (issues #116, #117, #119)", now also for the degraded status, and checks the provider keeps `baseUrl` and `api`. `test/profile-key.test.ts`: the no-key fallback expects no model.
- `src/adapters/cursor/manifest.ts` P2 note, `docs/providers/cursor.md` (model list table rows for a refused key and for no login, P2 row), `docs/setup.md` (troubleshooting row), `CHANGELOG.md` (Unreleased, Fixed), `test/regression/ledger.toml` (#116, #117 gateway; #119 ui; family `auth-status`, as #98), `MEMORY.md` (the 2026.10.34 visibility rule; bug 37 on 2026.10.34).
- #118 (bug 37 scenario on 2026.10.34): not built. 2026.10.34 warns about a missing `modelProvider` but lacks 2026.11.5's self-binding filter, so the field hides the `cursor-cli` models from the configure picker (host-contract "bug 37" test run against 2026.10.34's dist). No plugin-side setting clears both; recorded in `MEMORY.md` and reported to the coordinator for the owner.
- Live check: not run (no `CURSOR_API_KEY` in this session; the change is in the offline catalog branch).

## Verification

**Commands:**
- `scripts/regression.sh gateway --openclaw 2026.10.34` -- expected: red before (the two #98 scenarios, plus bug 37 = #118), the two #98 scenarios green after
- `scripts/regression.sh ui --openclaw 2026.10.34` -- expected: #98 red before, green after
- `scripts/regression.sh gateway|ui --openclaw min` and `--openclaw latest` -- expected: green
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Before the fix (baseline `7855b42`), `scripts/regression.sh gateway --openclaw 2026.10.34`: 3 failed, 24 passed, 1 skipped: both #98 scenarios (`models.list: {"cursor":["auto"],"all":1}` where `[]` is required) and bug 37 (#118, the `missing modelProvider` line in the Gateway log). `scripts/regression.sh ui --openclaw 2026.10.34`: 1 failed, 7 passed: #98 (card text `cursor-cli · 0 of 1 models available` matches `/\b[1-9]\d* models?\b/`).
- After the fix, 2026.10.34: gateway 1 failed (bug 37 = #118 only, not in scope), 26 passed, 1 skipped, both #98 scenarios green; ui 8 passed.
- After the fix, min (2026.10.3): gateway 26 passed, 2 skipped (version-gated: #102 workspaceOnly, #80 on 2026.11.x); ui 8 passed.
- After the fix, latest (2026.11.13): gateway 24 passed, 4 skipped (the #98 and PR #96 catalog cases skip on 2026.11.x offline, as before); ui 5 passed, 3 skipped.
- Unit: `npx vitest run test/backend.test.ts test/profile-key.test.ts src/core` green (630 tests); `test/regression/ledger.test.ts` green (21).
- `scripts/ci-check.sh` green (plan gate, typecheck, `npm test` 79 files passed and 35 skipped, 2369 tests passed and 114 skipped, build, package allowlist 4 passed, `npm pack --dry-run`, install smoke `status=loaded`). A first run failed typecheck on the new unit test's env array (a union with optional keys); typed as `Record<string, string>[]`, test-only.
- Live check: not run (no `CURSOR_API_KEY`).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (release dry run 46260369274 findings #116, #117, #119); reproduced red on 2026.10.34 at T2 and T3 before the fix, green after on 2026.10.34, 2026.10.3 and 2026.11.13; `scripts/ci-check.sh` green. Status in-review: the coordinator reviews (quick) and marks it done. #118 was not built (see Implementation Notes).
