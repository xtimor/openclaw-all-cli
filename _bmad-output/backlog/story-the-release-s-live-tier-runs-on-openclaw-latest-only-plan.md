---
title: "The release's live tier runs on OpenClaw latest only"
type: 'chore'
ticket: '42'
created: '2026-11-29'
status: done
baseline_revision: '593a8ab751e9b322474af3ca856949219d6c6041'
route: 'oneshot'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick]
review_loop_iteration: 1
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** A release runs its live tier (T4, the real Cursor) on OpenClaw `min` and `latest`, one after the other: about 17 million Cursor tokens and three hours per round. The owner decided (Tim, 2026-11-29) that this costs too much: the oldest supported version is already covered offline by the Gateway and Control UI tiers on `min extended-stable latest`.

**Approach:** In `release.yml`, the `live` call's `versions` and the gate's `GATE_LIVE_VERSIONS` become `latest`, and the header comment follows; `test/release-workflow.test.ts` expects `latest` for live and keeps checking that each gate's versions equal its call's. Every doc and record that states the live tier of a release runs on `min` and `latest`, or the old release time and cost, follows, with a Decision line naming the owner decision.

</intent-contract>

## Implementation Notes

Oneshot: a two-value workflow change, one test expectation, and doc lines (well under 100 lines); no plugin code.

- Decision (owner, Tim, 2026-11-29): the release's live tier runs on OpenClaw `latest` only, not `min latest`. Reason: cost; one live round on one version is about 8.5 million Cursor tokens and 1.5 hours. `min` (2026.10.3) stays covered by the offline Gateway and Control UI tiers, which keep `min extended-stable latest`.
- `.github/workflows/release.yml`: the `live` call's `versions` and `GATE_LIVE_VERSIONS` are `latest`; the header comment says latest only, with the reason. `gateway` and `ui` keep `min extended-stable latest`.
- `test/release-workflow.test.ts`: the expected live versions are `latest`; the existing check that each tier's `GATE_<TIER>_VERSIONS` equals that call's `versions` is unchanged and passes.
- `scripts/release-gate.mjs`, `scripts/release-loop.mjs`: no hard-coded live `min`. Both read the requested versions from the gate's env (`GATE_LIVE_VERSIONS`, then `gate-input.json`). Only the gate's header comment gave `min latest` as the example; it now gives `min extended-stable latest`, or `latest` for live.
- Decision: `test/release-gate.test.ts` keeps its two-version live fixture (`min`, `latest`). The gate is version-agnostic, and its cases (a missing version, one red of two) need two versions; the release's actual versions are pinned by `test/release-workflow.test.ts`. `test/release-loop.test.ts` already uses `live: ["latest"]`.
- Decision: `regression.yml` stays as it is. Its live default (empty versions) is already `latest`, a release passes `latest` explicitly, and a manual dispatch can still name any versions, `min` included (docs/release.md says so).
- `docs/release.md`: steps list, agents' step 4 and the loop's step 1 (time now about an hour and a half), the job table, the rule's live versions, "Time and cost" (one version, about those tokens, with the owner's Decision line), and "Known red" (names `min` and `latest` instead of "both versions").
- `MEMORY.md`: the release gate entry says live `latest` only (backlog 42, owner decision, was `min latest`) and ~1.5 h.
- 4.7 plan (`epic-regression-gate/story-the-release-gate-...-plan.md`): one "Superseded (backlog 42)" line at the end of Implementation Notes; its old Decision and residual-risk lines stay as the record. The 4.8 plan states no live versions or release cost as current: unchanged. `docs/setup.md` states no release live versions: unchanged. The epic's Done when 3 names no live versions: unchanged.
- No CHANGELOG line: CI-only (docs/agents/implement.md "Changelog", docs/release.md "Changelog").
- Live check: not run (the change adds no live test and no plugin code; owner said no live runs).

## Verification

**Results (2026-11-29):** `npm run ci` green in this worktree (sets up `.spike/`, `npm ci`, plan gate, typecheck, `npm test` 79 files passed and 35 skipped, 2361 tests passed and 115 skipped, build, package allowlist, pack, install smoke). A bare `npm run typecheck` before `npm ci` failed with 103 errors for the missing `openclaw` dev dependency (the worktree had no `node_modules`), not for this change. `grep` finds no `min` on a live line of `release.yml`.


**Commands:**
- `npm run typecheck` -- expected: no errors
- `npm test` -- expected: green, `test/release-workflow.test.ts` included
- `grep -rn 'min latest' .github/workflows/release.yml` -- expected: no live line names `min`

## Review Triage Log

- 2026-11-29, quick review pass 1 (one context-free reviewer): 1 finding. `MEMORY.md` line 13 still said the known red is "on both versions" in the release gate entry. [patch] reworded to "on every OpenClaw version", with the upstream issue openclaw/openclaw#208264. No other findings.

## Auto Run Result

- Status: done (2026-11-29). Review: quick pass 1, one finding patched. `npm test` and typecheck green.
