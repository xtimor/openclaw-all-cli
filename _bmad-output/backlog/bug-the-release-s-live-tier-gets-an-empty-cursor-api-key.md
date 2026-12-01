---
id: 44
type: bug
title: "The release's live tier gets an empty CURSOR_API_KEY"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P1
---

# The release's live tier gets an empty CURSOR_API_KEY

## Description

`release.yml` calls `.github/workflows/regression.yml` for the live tier with `uses:` and no `secrets:`. The called `live` job has `environment: regression` and reads `${{ secrets.CURSOR_API_KEY }}`, but in release dry run 46260369274 the job `live / live (latest = 2026.11.12)` printed `CURSOR_API_KEY is not set` in its "Cursor key" step (the env showed it empty). A `workflow_dispatch` of `regression.yml` itself with `tier: live` from `main` (run 46447371421, 2026-11-30) passed the same check. `docs/release.md` listed "the environment secret reaching the called `live` job without `secrets: inherit`" as checked only on GitHub after merge: it failed. Every release is red on T4 until it is fixed.

## Acceptance Criteria

1. **The live call inherits secrets**
   **Given** `release.yml`
   **When** its `live` job calls `regression.yml`
   **Then** it has `secrets: inherit`, and `gateway`, `ui` and every other job have no `secrets:` key
2. **Only the live job names the Cursor key; only publish holds other secrets**
   **Given** `regression.yml` and `release.yml`
   **When** they are read
   **Then** `regression.yml` names only `secrets.CURSOR_API_KEY`, only in its `live` job, and never the whole `secrets` context; in `release.yml` only `publish` names `NPM_TOKEN` and `CLAWHUB_TOKEN`
3. **The workflow test pins it**
   **Given** `test/release-workflow.test.ts`
   **When** `npm test` runs
   **Then** it requires `secrets: inherit` on the `live` call only, forbids it everywhere else, and pins the rules of criterion 2
4. **Recorded**
   **Given** `docs/release.md`, the 4.7 plan and `MEMORY.md`
   **When** a reader looks up how the release's live tier gets its key
   **Then** they read the finding (run 46260369274), the fix, why `inherit` exposes no other secret, and that the next release run checks it

## Boundaries

- Must not change: the `regression` environment and its deployment branches, the live job's key handling and scrubbing, the gate's rules, the other calls' inputs.
- Done plans get a dated note only; their records stay.
- No CHANGELOG line (CI-only).

## References

- release gate plan — _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-the-release-gate-nothing-publishes-while-a-tier-is-red-plan.md (Always line, post-merge checks)
- doc — docs/release.md, "Release gate"

## Notes

- Evidence: release dry run 46260369274 (key empty in the called job); `regression.yml` dispatch 46447371421 (key read).
