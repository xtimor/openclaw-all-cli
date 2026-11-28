---
title: 'On OpenClaw 2026.11, the cursor-cli backend is missing modelProvider'
type: 'bugfix'
ticket: '37'
created: '2026-11-28'
status: 'in-review'
baseline_revision: 'ba790386'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: 'self'
review_source: 'auto'
lenses_ran: [self-review]
review_loop_iteration: 0
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** OpenClaw 2026.11.11 warns `cli backend "cursor-cli" is missing modelProvider; provider-to-runtime binding will be skipped` each time it loads the plugin. The warning appears in the Gateway log and in the `plugins inspect` diagnostics.

**Approach:** The backend names its own id as the canonical model provider of its models (`cursor-cli/<model>`). The field is in the SDK's `CliBackendPluginBase` from 2026.10.3 on.

## Boundaries & Constraints

**Always:** The field comes from the backend id, not a CLI name in the core (AD-2).

**Never:** Name a vendor's API provider: Cursor runs models of many vendors.

</intent-contract>

## Code Map

- `src/core/backend.ts` -- `modelProvider: backendIdFor(adapter)`.
- `test/backend.test.ts` -- the unit test and `STRUCTURAL`.
- `test/regression/gateway/backend-registration.regression.test.ts` -- the "bug 37" scenario.
- `test/live/operations.live.test.ts` -- `listingSkip` skips only after the catalog fetch fails (review item 4).

## Tasks & Acceptance

**Execution:**
- [x] Gateway scenario (red on the old build on 2026.11.11), the fix, and the unit test
- [x] Offline listing rechecked with the field set: still no rows (not this bug)
- [x] Listing skip verified by fetching the catalog
- [x] docs (Models: 2026.11 listing), CHANGELOG, MEMORY

**Acceptance Criteria:**
- Given 2026.11.11, when the Gateway loads the plugin and runs a turn, then no `missing modelProvider` line appears in its log or in `plugins inspect`.

## Implementation Notes

- The host source (`warnOnMissingCliBackendModelProvider`, `addCliRuntimeModelBinding`): the binding maps `<modelProvider>:<runtime>`. The bundled `claude-cli` sets `anthropic` and `google-gemini-cli` sets `google`. With `cursor-cli:cursor-cli`, `listCliRuntimeProviderIds` leaves it out (it keeps only bindings where the runtime differs from the provider), and model rows of provider `cursor-cli` get the runtime choice `cursor-cli`.
- Offline (no catalog.openclaw.ai; `curl` gets a proxy 403 on CONNECT; Node fetch fails "Request was cancelled." in about 300 ms), the Gateway logs `remote model catalog refresh failed` and lists no models, with or without the field. The operations listing checks now fetch the catalog URL (`models.catalogRefresh.url`, else the default) and skip only when that fails. Otherwise a missing listing is a failure.

## Plan Change Log

## Review Triage Log

### 2026-11-28 — self-review (the build's own session, no reviewer subagents)
- `[low]` `[defer]` Whether the `cursor-cli:cursor-cli` binding changes anything the Control UI shows with a reachable catalog was not checked here (no network to the catalog).

## Verification

**Results (2026-11-28):**
- Gateway scenario on 2026.11.11: red on the old build (the warning appears in the Gateway log and in `plugins inspect`), green on the fix.
- Gateway tier, fixed: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped.
- `npm test`: 2207 passed. `npm run typecheck`: green.
- Live operations listing checks:
  - 2026.11.11: both skipped, the cause verified by the catalog fetch.
  - 2026.10.3: both passed.

## Auto Run Result

Status: built
Blocking condition: none
Review: self-review in the build's session; the coordinator's review is next.
