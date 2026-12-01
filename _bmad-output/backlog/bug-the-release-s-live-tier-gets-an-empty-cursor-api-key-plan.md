---
title: "The release's live tier gets an empty CURSOR_API_KEY"
type: 'bugfix'
ticket: '44'
created: '2026-12-01'
status: done
baseline_revision: 'f3f4bf1748742b7d43105957c1366627b9e723cf'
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

**Problem:** `release.yml` calls `regression.yml` for the live tier with `uses:` and no `secrets:`. In release dry run 46260369274 the called job `live / live (latest = 2026.11.12)` (`environment: regression`, `${{ secrets.CURSOR_API_KEY }}`) printed `CURSOR_API_KEY is not set` in its "Cursor key" step, while a `workflow_dispatch` of `regression.yml` with `tier: live` from `main` (46447371421, 2026-11-30) read the key. The 4.7 plan and `docs/release.md` had listed exactly this as checked only on GitHub after merge: it failed, so every release is red on T4.

**Approach:** Add `secrets: inherit` to the `live` call only. Pin in `test/release-workflow.test.ts` that only that call has a `secrets:` key, and that `regression.yml` names only `secrets.CURSOR_API_KEY`, only in its `live` job, and never the whole `secrets` context, so the inherited repository secrets reach no expression there. Record the finding, the fix and the reasoning in `docs/release.md`, the workflow comments, the 4.7 plan (dated note) and `MEMORY.md`.

</intent-contract>

## Boundaries & Constraints

**Always:** Only the `live` job of `regression.yml` names the Cursor key; only `publish` names `NPM_TOKEN` and `CLAWHUB_TOKEN`; `gateway`, `ui` and every other job of `release.yml` have no `secrets:` key; the key handling and scrubbing of the live job are unchanged.

**Never:** Change the `regression` environment, its deployment branches, the gate's rules or the calls' inputs.

## Implementation Notes

Oneshot: one workflow key, comments, one test rewritten and one added, doc lines; no plugin code.

- Decision: the `live` call in `release.yml` passes `secrets: inherit`; `gateway` and `ui` pass nothing. Explicit `secrets: CURSOR_API_KEY: ${{ secrets.CURSOR_API_KEY }}` was not used: it needs a `secrets:` declaration under `on.workflow_call` in `regression.yml`, and a caller job with `uses:` has no `environment`, so the caller cannot read the `regression` environment's secret to pass it; `inherit` is the form that lets the called job resolve its own environment's secret, which the direct dispatch shows works.
- Decision (exposure): `secrets: inherit` puts the caller's repository and organization secrets (here `NPM_TOKEN` and `CLAWHUB_TOKEN`, while they exist; both are meant to be deleted after the first release) into `regression.yml`'s `secrets` context for that call. Environment secrets of other environments (`agent`: `AGENT_APP_PRIVATE_KEY`, `GH_PUBLIC_TOKEN`) are not inherited: a caller job has no environment. A job's steps reach a secret only through an expression that names it (whether the runner is also sent unnamed secrets is GitHub's detail; nothing in the job can read them); `regression.yml` names only `secrets.CURSOR_API_KEY`, only in its `live` job (four step `env` entries), and never `toJSON(secrets)` or `secrets[...]`. The new test pins those three facts, so a later edit that names another secret in `regression.yml` fails CI. The `live` job runs only on `main` or a tag and in the `regression` environment (deployment branches `main` and `v*`), so code that could name another secret has to be on `main` first, where a writer could already name it in `release.yml`. Net: no secret reaches a job that did not reach one before; the key reaches the job it was meant for.
- `.github/workflows/release.yml`: `secrets: inherit` under the `live` call; the comment above the tier calls says why (run 46260369274), that only `live` has it, and the exposure reasoning in short; the header's secrets sentence names the `live` call's `inherit`.
- `.github/workflows/regression.yml`: the header says `release.yml`'s `live` call inherits secrets, so this workflow must keep naming no other secret and never the whole `secrets` context.
- `test/release-workflow.test.ts`: the old "no secrets: inherit" assertion becomes its own test: exactly one `secrets:` key in `release.yml`, `secrets: inherit` in the `live` job, none in any other job. New test: `regression.yml` names only `secrets.CURSOR_API_KEY`, only in its `live` job, through `secretUses`: outside whole comment lines, every word `secrets` in any case (GitHub context names are case-insensitive) must be exactly `secrets.CURSOR_API_KEY` in the `live` job, so `toJSON(secrets)`, `join(secrets.*, ...)`, `contains(secrets, ...)`, a bare `${{ secrets }}`, an index, `SECRETS.X` and any use in another job or at the top level fail; a second test runs the checker on small workflows with each of those forms (review finding 1). The per-job secrets and write-permission test is unchanged.
- `docs/release.md`: a "The live call's secrets (backlog 44)" paragraph in "Release gate" (finding with both runs, the fix, the exposure reasoning, checked by the next release run); the "Checked only on GitHub" line now says "with `secrets: inherit`"; the `live` row of the jobs table names the inherit.
- 4.7 plan (`epic-regression-gate/story-the-release-gate-nothing-publishes-while-a-tier-is-red-plan.md`): one dated "Superseded (backlog 44)" line in Implementation Notes and a dated result in parentheses after its post-merge check; its Always line stays as the record.
- `MEMORY.md`: the release gate entry says `inherit` on the `live` call only, with the evidence and the pin.
- Not verifiable here: that the key now reaches the called job (GitHub only; the next release dry run's "Cursor key" step). If it is still empty with `inherit`, the cause is elsewhere (for example the environment's deployment rule for a called job) and this fix should be revisited.
- No CHANGELOG line: CI-only (`docs/release.md` "Changelog").
- Live check: not run (no plugin code; the live tier runs only on GitHub here).

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 3 findings — patch 3
- findings:
  - `[patch]` The `regression.yml` secrets pin missed `toJSON(secrets.*)`, `join(secrets.*, ...)`, `contains(secrets, ...)`, a bare `${{ secrets }}`, and case variants (`SECRETS.X`; context names are case-insensitive), and the non-live check was case-sensitive. Changed: `secretUses` in `test/release-workflow.test.ts` strips whole comment lines and requires every case-insensitive word `secrets` to be exactly `secrets.CURSOR_API_KEY` inside the `live` job; a new test runs it on small workflows with each refused form.
  - `[patch]` The 4.7 plan's note lacked the reason `inherit` exposes nothing else and that the post-merge check is open again (AC 4). Changed: a dated note in its Implementation Notes (a job gets a secret only through an expression naming it; the test pins that only `CURSOR_API_KEY` is named) and the post-merge line says the next release run checks the `inherit` form.
  - `[patch]` `docs/release.md` and the `release.yml` comment said `inherit` passes repository secrets only. Changed: both say repository and organization secrets (and `docs/release.md`: not other environments' secrets); `MEMORY.md` too.

## Verification

**Commands:**
- `npx vitest run test/release-workflow.test.ts` -- expected: green
- `scripts/ci-check.sh` -- expected: green
- actionlint on `.github/workflows` -- expected: no finding (CI's `actionlint` job)

**Results (2026-12-01, this worktree):**
- `npx vitest run test/release-workflow.test.ts`: 16 passed (one test split out and rewritten, one added); 17 after the review patch (the checker's negative cases). Mutation check: `SECRETS.CURSOR_API_KEY` in `regression.yml`'s live job fails the pin. A first version failed because the new comment above the tier calls (inside `prepare`'s block for the test's parser) spelled `secrets.CURSOR_API_KEY`; the comment now says "the secret CURSOR_API_KEY".
- `scripts/ci-check.sh` green (Node 24.22.0 and OpenClaw 2026.10.3 in `.spike/`, `npm ci`, plan gate "no plan became finished", typecheck, `npm test` 79 files passed and 35 skipped, 2366 tests passed and 115 skipped, build, package allowlist 4 passed, `npm pack --dry-run`, install smoke `status=loaded`).
- actionlint: not run here (not installed; fetching it was refused in this session); CI's `actionlint` job runs it on the pull request.
- Not verifiable here: the key reaching the called `live` job; the next release dry run's "Cursor key" step shows it.
- After review patch round 1 (both tickets, 2026-12-01): `scripts/ci-check.sh` green again (`npm test` 79 files passed and 35 skipped, 2369 tests passed and 114 skipped; build, allowlist, pack, install smoke).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree; context-free quick review (workflow.quick_lenses) by the coordinator; every finding triaged as patch and fixed by the same implementer (see Review Triage Log); `scripts/ci-check.sh` green on the final tree (2369 tests passed, 114 skipped). Status done. Live check of the fix: the next release dry run on `main`.
