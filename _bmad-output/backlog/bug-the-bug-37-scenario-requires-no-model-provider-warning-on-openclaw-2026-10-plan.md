---
title: "The bug 37 scenario requires no missing-modelProvider warning on OpenClaw 2026.10.x, where the owner keeps it"
type: 'bugfix'
ticket: '46'
created: '2026-12-01'
status: in-review
baseline_revision: 'c7baa3cce0d0ebfc7776c7e2faeffdbc42412d3b'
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

**Problem:** The bug 37 scenario ("the Gateway and plugins inspect --runtime show no missing-modelProvider warning, and a chat's second turn stays in its chat") was red on OpenClaw 2026.10.34 in release dry run 46260369274 (#118). 2026.10.34 warns about a CLI backend without `modelProvider` but lacks 2026.11.5's self-binding filter, so setting the field would hide the `cursor-cli` models from the configure model picker (bug 37). The plugin leaves the field out below `OWN_MODEL_PROVIDER_FROM` (2026.11.5) on purpose, so the scenario's "no warning" cannot hold there.

**Approach:** Owner decision: keep the warning on 2026.10.x. Split the scenario at `OWN_MODEL_PROVIDER_FROM` (through `namesOwnModelProvider(OPENCLAW_VERSION)`, no second version literal). From it on: no warning, as before. Below it: a host whose code has the check reports the warning for `cursor-cli` (2026.10.3, which has no check, warns about nothing). On every version: the host's own model picker predicate shows `cursor-cli` with the backend the installed (packed) plugin registers for that host, and the second-turn chat check runs. No plugin code changes.

</intent-contract>

## Boundaries & Constraints

**Always:** The scenario pins behavior on every version (no skip); the second-turn check is unchanged; plugin code, `OWN_MODEL_PROVIDER_FROM` and the AD-10 guard tests stay as they are.

**Never:** Set `modelProvider` on 2026.10.x; duplicate the version floor in the test.

## Implementation Notes

- Decision: owner decision (Tim, 2026-12-01, decision card): keep the missing-modelProvider warning on OpenClaw 2026.10.x and do not set `modelProvider` there.
- Decision: "the models stay visible" is checked with the host's own `createModelPickerVisibleProviderPredicate` from the isolated host's dist (`test/fixtures/host-code.ts`, the host-contract loader; `OPENCLAW_ALL_CLI_HOST_DIST` set to `SPIKE_DIR`'s dist before a dynamic import), with the backend the installed plugin registers pushed into the host's active registry, on every version (review round 1). The Gateway itself exposes no picker (only the interactive `openclaw configure` wizard uses it), and `models.list` is not filtered by it, so a Gateway call would not observe bug 37. The warning in `plugins inspect --runtime` (and the Gateway log) is the Gateway-side proof that the packed plugin left the field out.
- Decision: whether the host has the check is read from its code (a dist file containing `is missing modelProvider; provider-to-runtime binding will be skipped`), not from a version: 2026.10.3 has none, 2026.10.34 has it. Below the floor, with the check: at least one `plugins inspect` diagnostic names the missing modelProvider, every such diagnostic is for `cursor-cli`, and every warning line (log and report; the report escapes the quotes) names `cursor-cli`.
- Decision (review round 1): the backend comes from the installed plugin, not from `src/`: the scenario imports `<SPIKE_DIR>/state/extensions/openclaw-all-cli/dist/plugin.js` (the packed .tgz the tier installed, a `--tgz` run's own; its `node_modules/openclaw` links the isolated host) and calls its `register` with a minimal `setup-only` API whose `runtime.version` is `OPENCLAW_VERSION` (the host's `resolveRuntimeServiceVersion` reads that variable first), capturing `registerCliBackend`. It also asserts that backend's `modelProvider` matches `namesOwnModelProvider(OPENCLAW_VERSION)`, so the warning checks per branch rest on the loaded build. Lowering the installed build's floor to 2026.10.9 turns the scenario red on 2026.10.34 (picker hides `cursor-cli`).
- Decision (review round 1): `test/fixtures/host-code.ts` also finds a declaration and an export list in a minified chunk (after `;` or `}`, `export{`): 2026.11.13 ships minified chunks, so the picker check on every version needs it. `test/host-contract.test.ts` stays green on the default host (21 passed).
- The scenario title changes (it now states the per-version picker check and the split, with #118); the #110 ledger entry follows it, and a #118 entry is added (family `backend-registration`, `fixed = false`: no plugin change).
- A first run on 2026.10.34 failed the "every line names cursor-cli" check on the report's JSON line (`\"cursor-cli\"`); the check now allows the escaped quotes.
- Records: `test/regression/ledger.toml` (#110 test name, #118 entry), `MEMORY.md` (the decision and the split), ticket 45's plan (its #118 note points here). No CHANGELOG line: the change is test-only (docs/agents/implement.md).
- Live check: not applicable (gateway tier, fake CLI).

## Verification

**Commands:**
- `OPENCLAW_ALL_CLI_REGRESSION=1 npx vitest run test/regression/gateway/backend-registration.regression.test.ts` with `OPENCLAW_VERSION`, `SPIKE_DIR` and `PATH` of each isolated host (the environment `scripts/regression.sh` sets; the hosts' state installed by that script or the same build and install steps) -- expected: green on 2026.10.34, 2026.10.3 and 2026.11.13
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Before (`c7baa3c`, full gateway tier on 2026.10.34): bug 37 red (the warning in the Gateway log and in `plugins inspect`).
- After: 2026.10.34 2 passed (below the floor, host with the check: warning reported for `cursor-cli`, picker shows `cursor-cli`); 2026.10.3 2 passed (below the floor, no check in the host: no warning, picker shows `cursor-cli`); 2026.11.13 2 passed (from the floor on: no warning).
- After review round 1: 2026.10.34 2 passed; 2026.10.3 2 passed; 2026.11.13 2 passed (picker check now runs there too). Red check: with the installed build's `OWN_MODEL_PROVIDER_FROM` set to 2026.10.9 on 2026.10.34, bug 37 failed (`installed backend's modelProvider "cursor-cli": the model picker hides cursor-cli`); restored after. `scripts/ci-check.sh` green (2372 tests passed, 114 skipped; install smoke `status=loaded`).
- `scripts/ci-check.sh`: green (`npm test` 79 files passed and 35 skipped, 2372 tests passed and 114 skipped; build, allowlist, pack, install smoke `status=loaded`).

## Auto Run Result

- 2026-12-01: built by an implementer subagent after the owner's decision on #118; scenario green on 2026.10.34, 2026.10.3 and 2026.11.13, `scripts/ci-check.sh` green; status in-review for the coordinator's quick review.

## Review Triage Log

- Round 1 (coordinator, quick review of 17a41e2), all patch:
  1. Ledger #118 `fixed = true` contradicted the header (no plugin change): now `fixed = false`, comment reworded.
  2. The scenario could not catch a wrong `OWN_MODEL_PROVIDER_FROM`: the picker check now runs on every version with the backend the installed plugin registers for the host; red with a floor of 2026.10.9 on 2026.10.34. Warning assertions stay per branch.
  3. The backend came from `src/`: it now comes from the packed plugin's `dist/plugin.js` in the regression state (see Decision), plus an assertion that its `modelProvider` matches the floor.
  4. `OPENCLAW_ALL_CLI_HOST_DIST` was set and never restored: saved and restored around the loader's import (try/finally).
  5. #118 is test-only: removed from CHANGELOG; AC4 now names the ledger, `MEMORY.md` and the plan.
