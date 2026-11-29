---
id: 42
type: story
title: "The release's live tier runs on OpenClaw latest only"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
---

# The release's live tier runs on OpenClaw latest only

## Description

A release runs its live tier (T4: the real `cursor-agent` and Cursor) on OpenClaw `latest` only, instead of `min` and `latest`, to halve its Cursor cost and time. The oldest supported OpenClaw (`min`, 2026.10.3) stays covered by the offline Gateway (T2) and Control UI (T3) tiers, which keep `min extended-stable latest`. The docs and records that state the old live versions or the old release time and cost follow.

## Acceptance Criteria

1. **The release calls the live tier on latest**
   **Given** `release.yml`
   **When** its `live` job calls `regression.yml`
   **Then** it requests `versions: latest`, and the gate's `GATE_LIVE_VERSIONS` is `latest`
   **And** the workflow's header comment says the live tier runs on latest
2. **The offline tiers keep three versions**
   **Given** `release.yml`
   **When** its `gateway` and `ui` jobs call `regression.yml`
   **Then** both still request `min extended-stable latest`, and the gate's versions for them are unchanged
3. **The workflow test pins it**
   **Given** `test/release-workflow.test.ts`
   **When** `npm test` runs
   **Then** it expects `latest` for the live call and still checks that each tier's gate versions equal that call's `versions`
4. **The docs say one live version**
   **Given** `docs/release.md`, `docs/setup.md` and `MEMORY.md`
   **When** a reader looks up what a release's live tier runs and what a release costs
   **Then** they read `latest` only, the time of one live version (about 1.5 hours) and the tokens of one live run (about 8.5 million), and the reason (owner decision, cost; `min` covered offline)
5. **No hidden min assumption**
   **Given** `scripts/release-gate.mjs` and `scripts/release-loop.mjs`
   **When** they are read
   **Then** neither assumes a live result for `min`; any comment that names `min latest` as the live versions is corrected

## Boundaries

- Must not change: the Gateway and Control UI tiers' versions in a release, the gate's rules (a result per requested version, the live override), the turn cap, the live job's key handling, and the pull-request CI tiers.
- `regression.yml`'s own dispatch keeps its version input: a manual live dispatch can still pick any versions, `min` included.
- No live run; no CHANGELOG line (a CI-only change, `docs/release.md` "Changelog").

## References

- release gate plan — _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-the-release-gate-nothing-publishes-while-a-tier-is-red-plan.md (Decision on live versions)
- release loop plan — _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-the-release-loop-regression-fix-batch-regression-again-until-plan.md
- doc — docs/release.md, "Release gate", "Regression tier in CI", "Cut a release", "Release loop"

## Notes

- Decision (owner, Tim, 2026-11-29): the release's live tier runs on OpenClaw `latest` only, not `min latest`. Reason: cost; one live round on one version is about 8.5 million Cursor tokens and 1.5 hours. `min` (2026.10.3) stays covered by the offline Gateway and Control UI tiers on `min extended-stable latest`.
- Decision (2026-11-29): `regression.yml`'s dispatch default for the live tier is already `latest` (empty versions: `latest` for live); it stays, and a manual dispatch can still name other versions.
