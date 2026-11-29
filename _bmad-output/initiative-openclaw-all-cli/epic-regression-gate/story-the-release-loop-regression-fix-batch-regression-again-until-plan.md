---
title: 'The release loop: regression, fix batch, regression again until green'
type: 'feature'
ticket: '8'
created: '2026-11-29'
status: 'in-progress'
baseline_revision: 'c7f88142087e6d6108d526a4541eb427ef4ea153'
route: 'full'
route_source: 'auto'
risk: 'high'
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: ['oversized']
deferred: []
---

<intent-contract>

## Intent

**Problem:** On the owner's "release" the agent dispatches one real release and reports; a red gate ends there. Nothing turns a red scenario into work, so the owner has to read the gate summary, ask for fixes, and ask again for a release.

**Approach:** The release run files its red scenarios itself: a new `issues` job in `release.yml` (the only job with `issues: write`, on a dispatch from `main`) turns every red scenario of the gate into one trusted `type:bug` + `source:regression` issue with the run link (ticket 11's run binding), links a known open issue instead of opening a duplicate, and comments on its own open issue instead of opening another. A dependency-free `scripts/release-loop.mjs` computes the scenarios (`findings`, written by the gate), files them (`file-issues`), and decides the agent's next step from the rounds so far (`next`: fix, rerun, release, done, or stop with a report). `docs/release.md` For agents becomes the loop: dry run on main's head, one fix batch over the filed issues, dry run again, green dispatches the real release (its own gate re-runs before publish), 3 red rounds or a flake stops with the report.

## Boundaries & Constraints

**Always:** an issue is trusted only as ticket 11 defines it (author `github-actions[bot]`, first line `<!-- regression-release run=<id> -->`, a run of `release.yml` on `main` by dispatch), so only the workflow files `source:regression` issues; the agent never adds that label. One issue per scenario (tier + test file + test name), across OpenClaw versions and rounds. A red scenario that a ledger entry's test names and whose issue is open is linked (a comment with the run link, once per run), never filed again. Live scenarios go by name only, never a failure message. Non-scenario reds (T1, a tier with no or a missing result, `error`, another tarball, the turn cap, a cancel) file nothing and stop the loop. A flake (a live test that passed only after a retry; a scenario red and green on code-identical commits) is a bug: filed, and the loop stops. The loop never sets `live_red_reason`; only the owner's explicit "release despite red" does (the existing 4.7 rule). The loop reads versions from the results, never from a fixed list, so the `release.yml` matrix can change without it. `CURSOR_API_KEY` is never read, printed or logged by the loop. Min OpenClaw stays 2026.10.3; English.

**Never:** change `src/`, `test/live/`, or any live assertion (history-continuity (c) stays red); change the `release.yml` tier matrix; auto-apply the live override; push to main, publish, or tag; let a forced red (`force_red`) file a trusted issue; trust an issue body beyond the validated tier, file, version and test name.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| One new red | gateway test red on two versions, no issue | one issue: marker, scenario line, labels `regression:release source:regression type:bug status:todo`, versions, run link | API failure: exit 1, issues.json says so |
| Same scenario next round | own open issue with that scenario key | one comment on it (run marker), no new issue | re-run of the job: nothing new |
| Known open | live (c) red, ledger #109 open | comment on #109 with the run link, no new issue; `next`: stop, owner decision | - |
| Ledger issue closed | red test of a closed ledger bug | new issue naming the earlier one (the bug came back) | - |
| Flaky live | test passed after retries | issue of kind flaky; `next`: stop (flake) | - |
| Red then green, same code | consecutive rounds, code-identical heads | `next`: stop (flake) | - |
| Infra red | prepare failed, no result, error, other tarball, turn cap | no issue; `next`: stop with the cause | - |
| Forced | `force_red` | one issue, `forced` marker, no `source:regression`/type; counts as a red round, not fixable | - |
| Red, new issues | round 1 or 2 red | `next`: fix, with the issue numbers | - |
| Third red | 3 red dry rounds | `next`: stop, report | - |
| Green dry | pass, main head code-identical | `next`: release (stamp changelog, dispatch real) | main moved with code: rerun |
| Real release | pass / red | done / stop (red after green on the same code is a flake) | - |
| Rehearsal | `--rehearsal` | `[rehearsal]` title, no labels, untrusted marker, Claude Code footer | - |

</intent-contract>

## Code Map

- `scripts/release-gate.mjs` -- `runDecide` writes `gate.json`/`gate-notes.md`; add `findings.json` (from `findingsOf(input)` of the new module) in GATE_OUT. Reuse nothing else; keep its exports and tests.
- `scripts/release-loop.mjs` (new) -- `findingsOf`, `fileIssues` (GitHub REST via `fetch`, `GITHUB_API_URL` override like `scripts/regression-beta-issue.mjs`), `nextStep`; CLI `findings` is not needed (the gate writes them), `file-issues`, `next`. Ledger through a lazy `import("../test/regression/ledger.ts")` (`loadLedger`, as `scripts/regression-ledger.mjs` does), so `release-gate.mjs` does not load it.
- Result rows (`scripts/regression-result.mjs`): Gateway/UI `failed` = `<basename> > <full name>` or `<basename>: <message>` (file error), `force_red: ...`; live adds `tests` (file basename, name `<describe> > <test>`, state, tries), `neededRetries`, `refusedTurns`, `files`; live `failed` entries carry messages (never use them). Ledger tests are repo-relative: match `basename(file)` and tier, `name` as a substring of the scenario name.
- `.github/workflows/release.yml` -- add job `issues` (needs `[prepare, gate]`, `if: !cancelled() && workflow_dispatch && refs/heads/main && gate ran`, `contents: read`, `issues: write`, `GITHUB_TOKEN`, no secret), downloads `release-gate`, runs `file-issues`, uploads `release-issues`. Matrix untouched.
- `test/release-workflow.test.ts` -- job list gains `issues`; only it has `issues: write`; still only publish has secrets.
- `.github/labels.yml` + `test/sync-labels.test.ts` (count 20 -> 21) -- `regression:release`.
- `scripts/issue-flow/transitions.mjs` -- comment only (release.yml now files issues).
- Docs: `docs/release.md` (For agents = the loop; Release loop section; jobs table; Known red), `docs/agents/implement.md` Regression issues (a release issue's tier and file from its second line; reproduce per tier; remove "release.yml files no issue yet"), `docs/issues.md` (regression findings), `epic-distribution/issue-flow.md` (one line), `MEMORY.md`.

## Tasks & Acceptance

**Execution:**
- [ ] `scripts/release-loop.mjs` + `test/release-loop.test.ts` -- findings, filing against a stub API, next step; every matrix row
- [ ] `scripts/release-gate.mjs` + `test/release-gate.test.ts` -- findings.json written
- [ ] `.github/workflows/release.yml` + `test/release-workflow.test.ts` -- the `issues` job
- [ ] `.github/labels.yml` + `test/sync-labels.test.ts` -- `regression:release`
- [ ] docs and `MEMORY.md` -- the loop, the agent rules, the post-merge checks
- [ ] rehearsal in a scratch worktree (below)

**Acceptance Criteria:**
- Given a scratch branch with one injected bug, when prepare, the offline tiers on one OpenClaw version and one live scenario run on the prepared `.tgz` and the gate decides, then the gate is red, `file-issues` (rehearsal mode) files exactly one `[rehearsal]` issue in xtimor/openclaw-all-cli, and `next` says fix with that issue.
- Given the fix (the injection reverted, a ledger entry for the issue), when the round repeats, then the gate is green, `next` says release, and `release.sh publish` reaches `npm publish --dry-run` on the prepared `.tgz`.
- Given two red rounds and a third forced red, when `next` runs, then it says stop with a report naming the rounds and issues.
- Given `npm test`, `npm run typecheck`, shellcheck of the workflows' run blocks, then all are green.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

- Real release on the same code: after a green dry run the agent stamps the changelog (a pull request that changes only `CHANGELOG.md`), then dispatches the real release on main's head; `next` accepts that head when `git diff --name-only <dry sha> <head>` is empty or only `CHANGELOG.md`. The real run's own gate re-runs on that commit before publish (4.7).
- Round input for `next`: one dir per round with `run.json` (`gh run view --json databaseId,url,headSha`), the `release-gate` artifact (`gate.json`, `findings.json`) and the `release-issues` artifact (`issues.json`). Stateless: the agent passes all rounds of this loop.
- Order in `next`: green without flakes -> release/done; flake -> stop; 3 red rounds -> stop; infra -> stop; nothing fixable (known open, forced) -> stop; else fix. At most 6 dry runs.

## Verification

**Commands:**
- `npx vitest run test/release-loop.test.ts test/release-gate.test.ts test/release-workflow.test.ts test/sync-labels.test.ts` -- expected: green
- `npm test`, `npm run typecheck` -- expected: green
- shellcheck of every `run:` block of `release.yml` (actionlint's options) -- expected: no findings
- rehearsal (scratch worktree, scripts in the scratchpad) -- expected: the three ACs above
