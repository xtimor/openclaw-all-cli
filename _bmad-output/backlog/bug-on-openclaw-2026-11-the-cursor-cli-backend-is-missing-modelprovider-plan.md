---
title: 'OpenClaw 2026.10.9 and later warn that the cursor-cli backend is missing modelProvider'
type: 'bugfix'
ticket: '37'
created: '2026-11-28'
status: 'in-review'
baseline_revision: 'fc223f2cf0bc1908cfbcbd98276055bda8874e4f'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick, self-review, quick, quick]
review_loop_iteration: 3
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** OpenClaw warns `cli backend "cursor-cli" is missing modelProvider; provider-to-runtime binding will be skipped` when it loads the plugin: from 2026.10.9 on in `plugins inspect --runtime` and `plugins doctor` (#51, openclaw/openclaw#172969; 2026.10.34 has the check too), on 2026.11.x also in the Gateway log. 2026.10.3 has no check.

**Approach:** The backend names its own id as the canonical model provider of its models (`cursor-cli/<model>`), only on OpenClaw 2026.11.5 and later (`api.runtime.version`; its prereleases count). Before that the field's `cursor-cli:cursor-cli` binding makes the host hide the `cursor-cli` models from its model picker. The field is in the SDK's `CliBackendPluginBase` from 2026.10.3 on.

## Boundaries & Constraints

**Always:** The field comes from the backend id, not a CLI name in the core (AD-2).

**Never:** Name a vendor's API provider: Cursor runs models of many vendors. Set the field on a host that would hide the models.

</intent-contract>

## Code Map

- `src/core/backend.ts` -- `OWN_MODEL_PROVIDER_FROM`, `namesOwnModelProvider`, `modelProvider` when the host version allows it; `hostVersion` option.
- `src/core/register.ts` -- passes `api.runtime.version`.
- `test/backend.test.ts` -- the version unit test and the registration test.
- `test/host-contract.test.ts` -- the host's model picker with the backend built for the host's version (2026.10.3 `.spike`).
- `test/regression/gateway/backend-registration.regression.test.ts` -- the "bug 37" scenario (`--runtime`, status 0, a real report, second turn in its chat).
- `test/live/operations.live.test.ts` -- `listingSkip` (ticket 35's item, see its plan).

## Tasks & Acceptance

**Execution:**
- [x] Gateway scenario (red on the old build on 2026.11.11), the fix, and the unit test
- [x] Offline listing rechecked with the field set: still no rows (not this bug)
- [x] Listing skip verified by fetching the catalog
- [x] docs (Models: 2026.11 listing), CHANGELOG, MEMORY
- [x] Review pass 2: version claims, the binding's effect on the model picker, model lookups and sessions (probe on 2026.10.3, 2026.10.34, 2026.11.11), gate by host version

**Acceptance Criteria:**
- Given 2026.11.11, when the Gateway loads the plugin and runs two turns of one chat, then no `missing modelProvider` line appears in its log or in `plugins inspect --runtime`, and the second turn stays in the chat.
- Given a host before 2026.11.5, when the plugin registers, then it sets no `modelProvider` and the host's model picker shows `cursor-cli`.

## Implementation Notes

- The host source (`warnOnMissingCliBackendModelProvider`, `addCliRuntimeModelBinding`): the binding maps `<modelProvider>:<runtime>`. The bundled `claude-cli` sets `anthropic` and `google-gemini-cli` sets `google`. With `cursor-cli:cursor-cli`, `listCliRuntimeProviderIds` leaves it out (it keeps only bindings where the runtime differs from the provider), and model rows of provider `cursor-cli` get the runtime choice `cursor-cli`.
- Offline (no catalog.openclaw.ai; `curl` gets a proxy 403 on CONNECT; Node fetch fails "Request was cancelled." in about 300 ms), the Gateway logs `remote model catalog refresh failed` and lists no models, with or without the field. The operations listing checks now fetch the catalog URL (`models.catalogRefresh.url`, else the default) and skip only when that fails. Otherwise a missing listing is a failure.

- Review pass 2 probe (scratch `picker-probe.mjs`: the host's own functions under `withPluginRuntimeRegistryScope` with a registry holding the backend, field absent or `cursor-cli`):
  - 2026.10.3 and 2026.10.34, field set: `listCliRuntimeProviderIds` = `["cursor-cli"]`, `createModelPickerVisibleProviderPredicate()("cursor-cli")` = false (the `openclaw configure` model picker, its allowlist and its fallback selection drop the models), `isCliRuntimeProvider` true. Field absent: `[]`, true, false.
  - 2026.11.11, field set: `[]` (it keeps only bindings whose runtime differs from the provider; 2026.11.10 has the same filter), picker true, `isCliRuntimeProvider` true (used to skip harness compaction; cursor-cli has no harness either way).
  - Model lookups (`resolveCliCatalogCapabilities`, `resolveConfiguredRuntimeModel`) dedupe the provider and the canonical provider: the same id, no change. Session bindings are keyed by the execution provider, `cursor-cli` either way.
  - Review pass 3: the same probe on scratch installs of the early 2026.11 hosts (`npm install --ignore-scripts`): 2026.11.1, 2026.11.3 and 2026.11.4 hide the models like 2026.10.x; 2026.11.5-beta.1, 2026.11.5, 2026.11.6 and 2026.11.9 show them (filter present). So the field is set from 2026.11.5 on (`OWN_MODEL_PROVIDER_FROM`, a 2026.11.5 prerelease counts; an unknown version sets none). On 2026.10.9 to 2026.11.4 the warning stays.
  - #51 recorded `agent --local` logging `session=present reuse=reusable` instead of `session=none reuse=none` with the field (2026.10.3, 2026.10.9). Those versions get no field now. On 2026.11.11 (no `cli exec` line) the gateway scenario checks the chat's second turn stays in its chat; live session-resume ran green with the field in review pass 1.

## Plan Change Log

- 2026-11-29: review pass 3 moved the gate from 2026.11.10 to 2026.11.5, where the probe of the early 2026.11 hosts puts the filter.
- 2026-11-29: review pass 2 found the field hides the `cursor-cli` models from the model picker on OpenClaw before 2026.11.10. The field is now set only from 2026.11.10 on; the warning stays on 2026.10.9 to 2026.10.x. Ticket retitled (the warning is not 2026.11-only).

## Review Triage Log

### 2026-11-28 — Review pass 1 (quick, two reviewers, triaged by the coordinator; the item this ticket came from)
- `[medium]` `[patch]` (4) The operations listing skip was unverified; the `missing modelProvider` warning it ran into is this bug.

### 2026-11-28 — self-review (the build's own session, no reviewer subagents)
- `[low]` `[defer]` Whether the `cursor-cli:cursor-cli` binding changes anything the Control UI shows with a reachable catalog was not checked here (no network to the catalog).

### 2026-11-29 — Review pass 2 (quick, triaged by the coordinator; items for this plan)
- `[medium]` `[patch]` (8) Version claims fixed (backend comment, test comments, CHANGELOG, ticket, plan): the warning is from 2026.10.9 on (#51, openclaw/openclaw#172969), on 2026.11 also in the Gateway log. Ticket and plan retitled.
- `[medium]` `[patch]` (9) The binding's effect checked (probe above): on 2026.10.3 and 2026.10.34 it hid the models from the model picker, a regression of the first fix. Fixed by gating the field on the host version, with unit, registration and host-contract tests (red with the field forced on 2026.10.3, green with the gate). Model lookups and sessions unchanged; documented in docs/providers/cursor.md (Models).
- `[low]` `[patch]` (10) The gateway scenario asserts `plugins inspect --runtime --json` exit 0, a report naming the backend, no modelProvider diagnostic, and a second turn in the same chat. Red on the old build on 2026.11.11 again.
- `[low]` `[patch]` (11) `baseline_revision` is the real parent, fc223f2 (bug 36); this fix was 9c46a41.
- (15) Ledger #110 added.

### 2026-11-29 — Review pass 3 (quick, triaged by the coordinator; items for this plan)
- `[medium]` `[patch]` (4) The gate left 2026.11.0 to 2026.11.9 unchecked. Probed scratch installs: 2026.11.1, 2026.11.3, 2026.11.4 hide the models; 2026.11.5-beta.1, 2026.11.5, 2026.11.6, 2026.11.9 show them. `OWN_MODEL_PROVIDER_FROM` is now 2026.11.5 (its prereleases count); the docs, CHANGELOG, ticket and this plan state that range. Behavior on 2026.10.3 and 2026.11.11 is unchanged (no live run needed).
- `[low]` `[patch]` (5) AD-10 guard: the parity tests build the backend for a host at `OWN_MODEL_PROVIDER_FROM`, `modelProvider` is a listed, version-gated structural field, and a new test checks that only `modelProvider` drops on an older or unknown host. An unlisted field still fails the guard.
- `[low]` `[patch]` (6) Review record: pass 1 section added; `lenses_ran`, `review_loop_iteration` and the Auto Run Result follow the passes.

## Verification

**Results (2026-11-28):**
- Gateway scenario on 2026.11.11: red on the old build (the warning appears in the Gateway log and in `plugins inspect`), green on the fix.
- Gateway tier, fixed: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped.
- `npm test`: 2207 passed. `npm run typecheck`: green.
- Live operations listing checks:
  - 2026.11.11: both skipped, the cause verified by the catalog fetch.
  - 2026.10.3: both passed.

**Results after review pass 2 (2026-11-29):**
- Gateway scenario (now `--runtime`, exit 0, a real report, second turn in its chat): old build red on 2026.11.11 (the warning in the Gateway log and in `plugins inspect --runtime`; the second turn stayed in its chat), green with this build; green before and after on 2026.10.3 (no check there).
- Host contract (model picker, `.spike` 2026.10.3): red with the field forced on (`expected false to be true`), green with the gate. Probe on 2026.10.34 and 2026.11.11: see Implementation Notes.
- `npm test`: 2210 passed, 115 skipped. Gateway tier: `latest` 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped.
- Live session-resume (plugin sha256 82cdff69): green on 2026.11.11 (field set) and 2026.10.3 (field not set).

**Results after review pass 3 (2026-11-29):** `npm run typecheck` green; `npm test` 2211 passed, 115 skipped. Gateway tier: `latest` (2026.11.11) 24 passed, 4 skipped; 2026.10.3 26 passed, 2 skipped; the bug 36 and bug 37 scenarios green on both (`host retry ran: false`). No live run: behavior on 2026.10.3 and 2026.11.11 is unchanged.

## Auto Run Result

Status: built
Blocking condition: none
Review: review pass 1 (quick, two reviewers; the item this ticket came from), self-review, review passes 2 and 3 (quick, triaged by the coordinator); all items patched. The owner's review of the batch is next.
