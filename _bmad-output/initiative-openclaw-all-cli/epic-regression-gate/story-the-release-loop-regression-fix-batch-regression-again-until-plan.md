---
title: 'The release loop: regression, fix batch, regression again until green'
type: 'feature'
ticket: '8'
created: '2026-11-29'
status: 'in-review'
baseline_revision: 'c7f88142087e6d6108d526a4541eb427ef4ea153'
route: 'full'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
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
- [x] `scripts/release-loop.mjs` + `test/release-loop.test.ts` -- findings, filing against a stub API, next step; every matrix row
- [x] `scripts/release-gate.mjs` + `test/release-gate.test.ts` -- findings.json written
- [x] `.github/workflows/release.yml` + `test/release-workflow.test.ts` -- the `issues` job
- [x] `.github/labels.yml` + `test/sync-labels.test.ts` -- `regression:release`
- [x] docs and `MEMORY.md` -- the loop, the agent rules, the post-merge checks
- [x] rehearsal in a scratch worktree (below)

**Acceptance Criteria:**
- Given a scratch branch with one injected bug, when prepare, the offline tiers on one OpenClaw version and one live scenario run on the prepared `.tgz` and the gate decides, then the gate is red, `file-issues` (rehearsal mode) files exactly one `[rehearsal]` issue in xtimor/openclaw-all-cli, and `next` says fix with that issue.
- Given the fix (the injection reverted, a ledger entry for the issue), when the round repeats, then the gate is green, `next` says release, and `release.sh publish` reaches `npm publish --dry-run` on the prepared `.tgz`.
- Given two red rounds and a third forced red, when `next` runs, then it says stop with a report naming the rounds and issues.
- Given `npm test`, `npm run typecheck`, shellcheck of the workflows' run blocks, then all are green.

## Implementation Notes

- Implemented in this session (no subagent tool here; the 4.7/4.10 precedent), commit `5e2b2c9`, plus the plan and a `docs/release.md` step-6 line in the follow-up commit.
- `scripts/release-loop.mjs` owns the scenario logic; `release-gate.mjs` imports `findingsOf` and `fileErrorFiles` from it (its own copy of the file-error regex is gone), so the gate and the loop cannot read a result row differently. The ledger loads lazily, so the gate never imports `test/regression/ledger.ts`.
- Scenario key = sha256 of tier + file basename + test name, first 16 hex; versions are collected per scenario, so one issue covers every OpenClaw version that is red and the matrix can change freely.
- The issue's second line `<!-- regression-scenario tier=… key=… file=… -->` is what `docs/agents/implement.md` now tells the fix batch to read (tier and file validated: a known tier, a plain `*.test.ts` basename that exists). The body text is never trusted.
- A ledger issue that is open is linked (one comment per run); a closed one gets a new issue that names it ("came back"). This is what keeps #109 from being filed every round.
- Flakes: a live test with `tries > 1`, or a scenario red in one round and green in another on code-identical heads (`git diff --name-only` empty or only `CHANGELOG.md`). Both stop the loop.
- New label `regression:release` marks the loop's own issues (so a re-run finds them even when the issue flow has moved their status labels). Only the `issues` job has `issues: write`; it has no secret.
- Surprises: Node's `fetch` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` (only the local rehearsal needed it; runners have no proxy). The local gate also counted the tiers' `*.vitest.json` reports as results (they match `result-*.json`); CI uploads only `result-<version>.json`, so the rehearsal moved them aside, and no code change was needed.
- Rehearsal (scratch copy of `5e2b2c9` with its own git; scripts in the session scratchpad `rehearsal-48/`):
  - Injected bug, built package only (`src/adapters/cursor/errors.ts`: `resource_exhausted` maps to the spent-quota failure when the module is `.js`), so T1 stays green and T2 catches it. A first injection (session_end hook) turned three scenarios red, so one bug produced three findings; it was dropped for one that reds exactly one.
  - Round 1 (`d11da86`): prepare (real `ci-check.sh` T1 + pack) 108 s green; Gateway (min, 2026.10.3) 720 s red on exactly `#99: a Cursor resource_exhausted throttle …`; Control UI 253 s green; live walking-skeleton (real Cursor, turn cap 10) 60 s green, 1 try. Gate red on T2 only. `file-issues --rehearsal true` opened #111 (`[rehearsal]` title, untrusted `rehearsal` marker, no labels, footer). `next`: **fix**, "round 1 of 3 is red: build one fix batch over #111".
  - Fix batch (`3384bd2`): the injection reverted, a ledger entry for #111 (gateway, the #99 Gateway test, `fixed = true`); ledger and errors unit tests green.
  - Round 2 (`3384bd2`): prepare 108 s, Gateway 739 s, UI 240 s, live 59 s (1 try), all green; gate passed. `file-issues`: nothing to file. `next`: **release**. `scripts/release.sh publish` (dry run) on the round-2 `.tgz`: sha256 and gate verdict checked, `npm publish --dry-run` printed `+ openclaw-all-cli@0.0.1-dryrun.48`, `clawhub package publish --dry-run` checked locally; nothing published, no release, no tag.
  - Changelog stamp: a commit that changes only `CHANGELOG.md` on top of the green head: `next` still says **release**; a further code commit: `next` says **rerun**.
  - Stop path: round 2b = a "fix" commit that does not fix (`5710f68`) with round 1's red results: `file-issues` **commented** on #111 instead of opening another; `next`: fix, "round 2 of 3". Round 3 = the real fix (`600474b`) with force_red on T2 (the `regression-job.sh` jq) on the green round-2 result: gate red; `file-issues` opened forced rehearsal issue #112; `next` over [1, 2b, 3]: **stop**, "3 red rounds: the loop stops after 3", with the rounds table.
  - The repo's issue-flow workflow gave both untrusted rehearsal issues `status:todo` (normal triage), not the regression path. Both were closed as not planned with a closing comment. No file of the rehearsal contains the `CURSOR_API_KEY` value (count checked, not printed).

## Plan Change Log

## Review Triage Log

### 2026-11-29 — Review pass (self-review; the caller runs the independent review, so no lens was launched)
- verdicts: 5 findings — high 0, medium 0, low 2, false 1, maybe-false 0, plus 2 for the owner
- findings:
  - `[low]` `[reject]` `next` treats a `run.json` `headSha` that is not a full commit (the rehearsal's own typo) as different code and says rerun — the safe direction; `gh run view --json headSha` always gives the full sha.
  - `[low]` `[reject]` One bug can red several scenarios and so file several issues (seen in the first injection) — by design (one issue per scenario, the ticket's rule); the fix batch takes them all at once. Listed for the owner.
  - `[false]` `[reject]` A rehearsal issue could be taken as trusted by the issue flow — it has the `rehearsal` marker, which `regressionRunRef` never trusts, and the author is a person; the rehearsal confirmed the flow labeled them `status:todo` only.
  - `[owner]` A loop whose only red is #109 (live (c)) links #109 and stops for the owner every time, until #109 is fixed or the owner says "release despite red".
  - `[owner]` A flake stops the loop even when the gate is green (owner rule "flakes count as bugs"); the release then waits for the owner.
  - Not exercised end to end: the real (non-dry) round (`done` / red-after-green) and the trusted `issues` job on GitHub — covered by `test/release-loop.test.ts` and the post-merge checks below.

## Auto Run Result

- Summary: the release loop. `release.yml` gains an `issues` job (dispatch from `main` only, `issues: write`, no secret) that files each red scenario of the gate as one trusted `type:bug` + `source:regression` + `regression:release` issue with the run link, links an open ledger issue (#109) instead of duplicating it, and comments on its own open issue on later rounds. `scripts/release-loop.mjs` (`file-issues`, `next`) and the gate's new `findings.json`; `docs/release.md` For agents is the loop (dry run, fix batch, dry run, stamp the changelog, real release; stop at 3 red rounds, a flake, an infra red, or nothing fixable).
- Files: `scripts/release-loop.mjs` (new: findings, filing, next step), `scripts/release-gate.mjs` (writes `findings.json`, shares the row parsing), `.github/workflows/release.yml` (the `issues` job; matrix untouched), `.github/labels.yml` (`regression:release`), tests (`release-loop` new with 40 tests; `release-gate`, `release-workflow`, `release-script`, `sync-labels`), docs (`docs/release.md`, `docs/agents/implement.md`, `docs/issues.md`, `epic-distribution/issue-flow.md`), `scripts/issue-flow/transitions.mjs` (comments), `MEMORY.md`.
- Review: self-review only (above), no patches, nothing deferred; independent review pending with the caller. `followup_review_recommended: false`.
- Verification: `npm test` 79 files / 2336 tests passed (115 skipped); `npm run typecheck` clean; shellcheck of the new `run:` block clean; the rehearsal met all three acceptance criteria (Implementation Notes).
- Post-merge checks: dispatch `release.yml` dry run on main and confirm the `issues` job runs with `issues: write`, a red scenario's issue is trusted by the issue flow (`source:regression` kept, triage skipped) and `gh run download` gives `release-gate` and `release-issues` for `next`; a second dry run comments instead of duplicating; the #109 red links #109; then one whole loop to the real release.
- Residual risks: the real `issues` job and the trusted path were never run on GitHub (dispatch works only from `main`); the loop stops on #109 alone until the owner decides.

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
