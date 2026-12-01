---
title: 'The release gate: nothing publishes while a tier is red'
type: 'feature'
ticket: '7'
created: '2026-11-29'
status: done
baseline_revision: '28846330d9ca900f3ebd34115702bfab72921744'
route: 'full'
route_source: 'auto'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_loop_iteration: 2
followup_review_recommended: true
context: []
warnings: ['oversized']
deferred: ['ticket 4.10: enable shellcheck on workflow run blocks (actionlint runs with -shellcheck= today)']
---

<intent-contract>

## Intent

**Problem:** `release.yml` packs and publishes in one job right after the unit checks; the Gateway, Control UI and live tiers never run before a publish, so a past bug can ship again.

**Approach:** Split the release into `prepare` (validate, unit checks = T1, pack once, upload the `.tgz`), three calls of `regression.yml` on that artifact (T2 Gateway and T3 Control UI on `min extended-stable latest`, T4 live on `min latest`), a `gate` job that decides from every tier's result and writes one combined summary, and `publish`, which runs only on the gate's pass and publishes the same `.tgz`. A dry run runs the same jobs. An owner override exists only for T4 and writes its reason into the release notes.

## Boundaries & Constraints

**Always:** T1-T3 red, missing, or not run: the gate is red, no override. T4 red: red unless the dispatch input `live_red_reason` is non-empty AND the live red is only named test failures on the release tarball (the live call ran and failed, a live result for every requested version, every live sha256 the prepared one, every red result `failed` with at least one failed test by name, no turn cap refusal, no file failed outside its tests, `force_red` only on a dry run); then it passes and the reason, with the red live tests by name (no messages), goes into the release notes and the summary. A live tier that did not test the tarball (no key, `live-ref`, an environment refusal, a cancel, no or a missing result, `error`, another sha) is red with no override, like T1-T3. The summary names live failures by name only. A tier is green only when its call job succeeded, it has at least one result and one for every requested version, every result is `passed`, and every result's `sha256` is the prepared tarball's. `publish` checks again (script side) that the gate file says pass for the sha256 of the `.tgz` it got, and that the `.tgz`'s version is the tag's. Secrets (`NPM_TOKEN`, `CLAWHUB_TOKEN`) and `contents: write`/`id-token: write` only in `publish` (no other job reads any secret, not even whether one is set); no `secrets: inherit` (the live job reads `CURSOR_API_KEY` from its `regression` environment itself). `CURSOR_API_KEY` is never printed; key scrubbing in `regression.yml` stays as is. Min OpenClaw stays 2026.10.3. Action pins by full sha; `defaults: run: shell: bash`. English.

**Never:** change `src/`, `test/live/` or any live assertion (history-continuity (c) stays red: the gate treats it as red, the override lets a release through); run the live tier with real Cursor for this ticket; let a real (non-dry) publish happen in a single `release.sh` invocation that did not get a gate verdict; let `force_red` reach a real release.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| All green | every tier passed, same sha | gate pass, publish (or its dry run) runs; combined summary: tier, OpenClaw, requested, result, time, tokens, totals | none |
| T1 red | ci-check fails in prepare | no tiers run, gate red, no publish | gate exits 1 |
| T2/T3 red | a Gateway or UI version failed (or `force_red`) | gate red, no publish, even with `live_red_reason` | exit 1, summary says the override covers T4 only |
| T4 red, no reason | history-continuity (c) red | gate red, no publish | exit 1, summary names the input |
| T4 red, reason | `live_red_reason` set, red = named test failures on the prepared sha, every live version has a result | gate pass ("released despite a red live tier"), notes get the reason and red test names | none |
| T4 did not test the tarball, reason | `live_red_reason` set; no key / `live-ref` / environment refusal / cancel (no result), a missing version, an `error` result, another sha, the turn cap, a file failed outside its tests | gate red, no publish | exit 1, summary says why the override cannot apply |
| Reason, T4 green | `live_red_reason` set | pass; notes unchanged; summary: override not used | none |
| Sha mismatch | a result tested another tarball | tier red | exit 1 |
| Missing result | a version job wrote none | tier red ("no result") | exit 1 |
| force_red on a real run | `dry_run: false`, `force_red != none` | prepare refuses | exit 1 |
| Gate file wrong | publish gets a fail verdict or other sha | publish refuses before npm | exit 1 |

</intent-contract>

## Code Map

- `.github/workflows/release.yml` -- today one job `release` running `scripts/release.sh`; becomes jobs `prepare`, `gateway`, `ui`, `live`, `gate`, `publish`. Keep env `NODE_VERSION`, `OPENCLAW_VERSION`, `CLAWHUB_VERSION` (test/clawhub-package.test.ts reads `CLAWHUB_VERSION` from it), `concurrency: release`, triggers and inputs; add inputs `live_red_reason` (string) and `force_red` (choice none|gateway|ui|live).
- `.github/workflows/regression.yml` -- read only. `workflow_call` inputs `versions`, `tier`, `live_turn_cap`, `tgz_artifact` (artifact of this run with exactly one `.tgz`), `force_red`; output `results` (JSON array per version: version, requests, result, seconds, sha256, failed, live: tier, tokens, turns, files, tests). Artifacts `regression-result-<v>`, `regression-ui-result-<v>`, `regression-live-result-<v>`. The `live` job runs only for `refs/heads/main` or tags, with `environment: regression`.
- `scripts/release.sh` -- all release logic; env test hooks `RELEASE_CI_CHECK`, `RELEASE_NODE_BIN`, `RELEASE_OUT`, `RELEASE_STAGE_NPM`, `RELEASE_CLAWHUB`. Split into `prepare` and `publish` subcommands sharing tag/mode validation and the npm checks; no argument keeps a local dry run (prepare + publish dry run in one process) and refuses a real release.
- `scripts/release-gate.mjs` (new, dependency-free) -- `decide` (needs results, results JSON per tier, artifact fallback, prepared sha/version/T1 seconds, reason) writes `gate.json`, `gate-notes.md`, the summary; `check` (used by release.sh publish) verifies a gate file for a sha256 and prints the notes addendum.
- `test/release-script.test.ts` -- ~50 stubbed cases of the single-run script; its `release()` helper runs the script once; adapt it to run prepare, a stub gate file, then publish, keeping every assertion's meaning.
- `scripts/issue-flow/transitions.mjs` `REGRESSION_WORKFLOWS` (+ `test/issue-flow.test.ts` line ~1805) -- add `.github/workflows/release.yml` with marker `<!-- regression-release run=<id> -->` (coordinator's rule: release.yml now calls the regression run); no job in release.yml gets `issues: write` (ticket 8 files issues).
- `docs/release.md` (steps list, Cut a release, Dry run, Regression tier in CI "Release" bullet), `docs/issues.md` and `docs/agents/implement.md` (allow-list wording), `MEMORY.md`.

## Tasks & Acceptance

**Execution:**
- [x] `scripts/release-gate.mjs` + `test/release-gate.test.ts` -- the decision and summary, every matrix row
- [x] `scripts/release.sh` -- `prepare` / `publish` split, gate check in publish, `force_red` guard, outputs to `GITHUB_OUTPUT`
- [x] `test/release-script.test.ts` -- helper runs the phases; new cases: publish refuses without/with a bad gate file, notes get the override, prepare writes outputs, force_red refused on a real run
- [x] `.github/workflows/release.yml` -- the job graph; `test/release-workflow.test.ts` checks it textually (needs, ifs, permissions, secrets only in publish, tgz artifact to every call, versions)
- [x] `scripts/issue-flow/transitions.mjs` + test -- allow-list entry
- [x] `docs/release.md`, `docs/issues.md`, `docs/agents/implement.md`, `MEMORY.md` -- the gate, the override rule, post-merge checks
- [x] local end-to-end proof: prepare (stub checks) -> real `scripts/regression.sh gateway --tgz` on the prepared `.tgz` -> gate -> publish dry run; and the same with a red result

**Acceptance Criteria:**
- Given a release dry run whose Gateway result is red, when the gate runs, then it exits 1, publish never starts, and the summary names the red test.
- Given the same run green (and T4 red with `live_red_reason`), when it ends, then `npm publish --dry-run` ran on the prepared `.tgz`, the combined summary lists every tier with time and tokens, and the printed notes hold the reason.
- Given `npm test`, `npm run typecheck`, actionlint on the workflows, then all are green.

## Implementation Notes

- Decision (process): the full route asks for an implementing subagent; this session has no subagent tool, and the coordinator dispatched this session as the implementer and runs the independent review itself. So the plan was implemented here from the plan, and step 4's review subagents were not launched (see Review Triage Log).
- `scripts/release.sh`: subcommands `prepare` and `publish`; no argument = `local`, a dry run of both in one process with no gate ("Regression gate: not run (a local dry run ...)"), and a real release in that mode is refused before any check. Shared: tag computing/validation (publish refuses an empty tag), `RELEASE_FORCE_RED` (none|gateway|ui|live; anything else exit 1; not none needs a dry run), the npm checks. Real dispatch: prepare keeps the strict `HEAD == origin/main` check; publish needs `merge-base --is-ancestor HEAD origin/main` and the tag still new (local and origin). First release: prepare reads no secret and only prints that publish needs `NPM_TOKEN`; publish fails before staging without the token (review pass 1 removed prepare's `RELEASE_STAGE_TOKEN_SET`). The check never runs in the local mode: that mode refuses a real release (`DRY_RUN=false`) before it, and the check is for a real first release only. prepare writes `tag, version, sha256, tarball, dry_run, checks_seconds` to `GITHUB_OUTPUT` and a short summary, then exits. publish: `RELEASE_TGZ` (file or a dir with exactly one `.tgz`), its sha256 must equal `RELEASE_SHA256`, the version inside (`tar -xzOf … package/package.json`) must be the tag's, then `node scripts/release-gate.mjs check` (no job credentials) must pass for that sha256 and version; the gate's notes addendum goes into the changelog notes before the sha256 line, or into `--notes` with `--generate-notes`; a dry run prints it; the summary gains "Regression gate: <line>". `NO_CREDENTIALS` array for the `env -u` list in the new code; the two old `env -u` lines were left as they were.
- `scripts/release-gate.mjs` (dependency-free): `decide` reads `GATE_*` env (tests: every name the script reads is set by the gate job and no other), writes `gate.json`, `gate-notes.md`, the combined summary (also to stdout), `verdict=` to `GITHUB_OUTPUT`; exit 0 pass, 1 red, 2 usage. The live override applies only to named test failures on the prepared sha with a result per requested live version (review pass 1). Rows: the call's `results` output when it parses to a non-empty array, else the uploaded `result-*.json` files (an unreadable one is a row `unreadable`). Release notes list red live tests by `file > name` only (never messages), plus files failed outside their tests, the turn cap, force_red, "a different tarball was tested", capped at 20 per version; the reason is one line, no HTML comment, at most 500 chars. `check` refuses a non-pass verdict, another sha256 or version, an unreadable file, and an overridden gate without a reason; when `gate-notes.md` is lost it still writes `Reason: …`.
- `.github/workflows/release.yml`: jobs `prepare (unit checks, pack)`, `gateway`, `ui`, `live` (calls of regression.yml with `tgz_artifact: release-tgz`), `gate` (`!cancelled()`), `publish` (explicit `if`, Design Notes). `defaults: run: shell: bash`. New inputs `live_red_reason` and `force_red`; the reason reaches the gate only on `workflow_dispatch`. publish timeout 90 min (it no longer runs the checks). The release-tgz and release-gate artifacts keep 14 days.
- Decision: live versions `min latest` (the two lines the plugin supports; the known red history-continuity (c) is on both), Gateway and UI `min extended-stable latest` (epic Done when 3). The live turn cap stays 400 per version.
- Decision: `REGRESSION_WORKFLOWS` gained `.github/workflows/release.yml` with its own marker `<!-- regression-release run=<id> -->` (coordinator's rule: release.yml now calls the regression run). It changes nothing today: no job in release.yml has `issues: write` (asserted in `test/release-workflow.test.ts`), and a marker only matches runs of its own workflow (`regressionRunVerdict` compares `run.path`; new test: cross-markers and a tag-push release run are untrusted). Docs: `docs/agents/implement.md` items 1.2/1.3, `docs/issues.md`, `epic-distribution/issue-flow.md`.
- Decision: no CHANGELOG line: the release workflow is CI (internal), and no user-facing behavior of the plugin changes.
- `test/release-script.test.ts`: the stub `npm pack` now writes a real gzip tarball with `package/package.json`, the clawhub stub reads the version from it; the helper runs prepare (own summary file and `GITHUB_OUTPUT`), writes a gate file (pass by default, custom, or none), then publish with prepare's outputs; `mode: "local"` runs the no-argument path. One old assertion changed meaning by design: the dispatch's `git ls-remote --tags origin refs/tags/v1.0.1` now runs twice (prepare and publish). 17 new cases.
- `test/release-gate.test.ts` (28 cases), `test/release-workflow.test.ts` (10 cases: job list, prepare upload and outputs, every call's tier, versions, tgz artifact, force_red, the gate's needs/if/env, the artifact patterns regression.yml names, regression.yml's inputs and output, publish's if and env, secrets and write permissions only in publish, no `secrets: inherit`, no `issues: write`, triggers and inputs).
- Superseded (backlog 42, 2026-11-29): Decision (owner, Tim): the release's live tier runs on `latest` only, not `min latest`, for cost (one live version is about 8.5 million Cursor tokens and 1.5 hours); `min` stays covered by the Gateway and Control UI tiers on `min extended-stable latest`. The live-versions decision above and the residual risk's "about three hours and about twice one live run's Cursor tokens" below are this ticket's record, no longer current.
- Superseded (backlog 44, 2026-12-01): the Always line "no `secrets: inherit`" did not hold on GitHub. The first release dry run (46260369274) gave the called `live` job an empty `CURSOR_API_KEY` from its `regression` environment, while a dispatch of `regression.yml` itself read it (46447371421). The `live` call, and only that call, now passes `secrets: inherit`; `regression.yml` names no secret but `CURSOR_API_KEY` in its `live` job, and only `publish` names `NPM_TOKEN` and `CLAWHUB_TOKEN`.
- Note (backlog 44 review, 2026-12-01): `secrets: inherit` exposes no other secret to a job. It puts the repository's and the organization's secrets into `regression.yml`'s `secrets` context, but a job gets a secret only through an expression that names it, and `test/release-workflow.test.ts` pins that `regression.yml` names only `secrets.CURSOR_API_KEY` (any case, any form of the context counts), only in its `live` job. The post-merge check of the live key is open again: the next release run checks that the key reaches the called `live` job through the `inherit` form.

## Plan Change Log

- 2026-11-29 (implementation, not a review loopback): added `scripts/regression.sh` (not in the Code Map, which called regression.yml read only; the script was not named). The local end-to-end run found that `--tgz` left `.regression/pack` empty, so the Gateway scenario `update-path` #80, which installs "the tarball this run installed" from `.regression/pack`, failed with `ENOENT ... scandir .regression/pack` on the prepared release tarball (608 s run on OpenClaw 2026.10.3, 25 passed, 1 failed). On a fresh GitHub runner that would make every release's T2 red. Fix: with `--tgz` the given file becomes the one `.tgz` in `.regression/pack` (copied unless it already lives there; any other `.tgz` there removed). The scenario is unchanged. Docs: `docs/setup.md`, the script header (usage range now lines 2-22).

## Review Triage Log

### 2026-11-29 — Review pass 2 (coordinator, independent)

CI on 4a7c028 green so far; the new `actionlint` job passed (job 141213453140, run 46220369798): AC 3's actionlint part is proven.

- verdicts: 5 findings, all `[patch]`, all patched (one by deferring its follow-up) — high 1, medium 2, low 2
- findings:
  - `[high]` `[patch]` a file-level error (module error or a describe's `beforeAll`, merged into `files` from the tries reporter's `fileErrors`) was missed when the same file also had a failed test, so the override could pass a file whose other tests never ran — patched: `fileErrorFiles` reads the writer's `<file>: <message>` entries in `failed` (and any failed file with no failed test); `namedFailure` refuses any of them, and `liveRedNames` names each as `<file> (failed outside its tests)` in the notes and the summary, never the message. Tests: one failed test plus a `beforeAll` error in the same file is red with no override, named without the message; a `force_red` entry is not read as a file error.
  - `[medium]` `[patch]` the actionlint image was pinned by tag — patched: `docker://rhysd/actionlint@sha256:a0383f60d92601e2694e24b24d37df7b6a40bed7cedbc447611c50009bf02d94 # 1.7.9` (the digest the passing job's `docker pull rhysd/actionlint:1.7.9` printed); the workflow test requires the digest form.
  - `[medium]` `[patch]` the `ci.yml` comment claimed the `run:` scripts are checked by their own tests, false for the inline bash in `regression.yml` and `release.yml` — chose to correct the comment (and `docs/setup.md`) and defer "enable shellcheck on workflow run blocks" to ticket 4.10 (frontmatter `deferred`): turning shellcheck on cannot be tried in this container (no shellcheck, no actionlint here), and its findings would span workflows other epics added.
  - `[low]` `[patch]` the "did not test the tarball" fixtures for no key, `live-ref` and an environment refusal used `live: []`, not the rows regression.yml's `summary` job emits — patched: one row per resolved version `{version, result: "no result", failed: [], requests}`; one `live: []` case stays for a truly missing result (no `results` output and no artifact); comments fixed.
  - `[low]` `[patch]` Implementation Notes said the `release.sh` token check also runs in the local mode; it never does (that mode refuses a real release first) — corrected here and in the pass 1 entry.

### 2026-11-29 — Review pass 1 (coordinator, independent)

- verdicts: 5 findings, all `[patch]`, all patched — high 1, medium 3, low 1
- findings:
  - `[high]` `[patch]` the live override let through a tarball T4 did not test: a live tier with no result (no key, the `live-ref` refusal, an environment refusal), a job failure with no result, or results for another sha passed with a reason — patched: `release-gate.mjs` applies the override only when the live call ended `failure` after running, there is a live result for every requested version (new `GATE_LIVE_VERSIONS`, also `GATE_GATEWAY_VERSIONS`/`GATE_UI_VERSIONS`, which make a missing Gateway/UI version red), every live sha256 is the prepared one, and every red row is `failed` with at least one failed test by name (no refused turns, no file failed outside its tests; `force_red` counts only on a dry run). Anything else is red with no override, and the summary lists why (`T4 live, no override: ...`). Tests: the old "never ran" and "other tarball" cases that passed with a reason now expect red; 9 new "did not test the tarball" cases (no key, live-ref, environment refusal, skipped, cancelled, error, missing version, failed with no failed test, failed job with all rows passed), turn cap and outside-file refusals, `GATE_LIVE_VERSIONS` missing, force_red dry vs real, a Gateway version missing; `release.yml` sets the three `GATE_*_VERSIONS` equal to the calls' `versions` (workflow test). `docs/release.md` "The rule" and the agent step 3, MEMORY.md.
  - `[medium]` `[patch]` actionlint never ran — patched: new `ci.yml` job `actionlint` (`docker://rhysd/actionlint:1.7.9`, the official image at an exact version; read-only, no secret; shellcheck and pyflakes passes off so the job proves the workflow structure); a workflow test asserts it; `docs/setup.md`. AC 3's actionlint part is proven by that CI job on the pull request (the coordinator checks the run after the push), not in this container.
  - `[medium]` `[patch]` Gateway and UI ran with `--tgz` only on `min` — patched: both also ran on `latest` on the same prepared tarball (Verification).
  - `[medium]` `[patch]` `prepare` read `secrets.NPM_TOKEN != ''`, breaking "secrets only in publish" — patched: removed from `release.yml` and `release.sh` (`RELEASE_STAGE_TOKEN_SET` gone); the first-release token check runs only in publish (pass 2: not in the local mode, which refuses a real release first); prepare prints that publish needs `NPM_TOKEN`. Tests: the workflow test now allows no secret outside publish; the release-script cases expect prepare to run and publish to refuse. `docs/release.md` (jobs table, First release).
  - `[low]` `[patch]` `summaryOf` printed the live failure messages, while the plan says live tests go by name only — patched: the summary's Red section lists live failures with the notes' name-only form; tests assert `d.summary` has no message text (red without a reason, and with the override).

### 2026-11-29 — Self-review (implementer), independent review pending

No review subagent was launched: the coordinator runs the independent review of this change (its instruction), and this session has no subagent tool. `lenses_ran` stays empty until that review. The implementer's own inspection of the diff against the Quick lens's questions (acceptance criteria, AGENTS.md and docs/agents/implement.md rules, bugs):

- verdicts: 4 findings — high 1, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` `scripts/regression.sh --tgz` left `.regression/pack` empty, so `update-path` #80 failed on every prepared release tarball (found by the local end-to-end run, not by reading) — patched: the given `.tgz` becomes the one tarball in `.regression/pack`; the Gateway tier on the same tarball went from 1 failed / 25 passed to 26 passed (Plan Change Log).
  - `[medium]` `[patch]` the gate summary said "the override is not used" when a reason was given, T4 was green and T2 or T3 red, instead of "T1 to T3 have no override" — patched (branch order in `summaryOf`), caught by `test/release-gate.test.ts`.
  - `[low]` `[patch]` `test/release-gate.test.ts` failed the typecheck (row literals inferred `failed: never[]`), caught by T1 in the first end-to-end prepare (the gate working) — patched with a `Row` type.
  - `[low]` `[patch]` the `regression.sh` usage text range (`sed -n '2,21p'`) missed the header's new last line — patched to `2,22p`.

## Design Notes

- Publish `if` must not rely on the implicit `success()`: the live call fails on a red T4, and `success()` covers ancestors, so an override would never publish. Use `!cancelled() && needs.prepare.result == 'success' && needs.gate.result == 'success' && needs.gate.outputs.verdict == 'pass'`. A run with an override ends red (the live job) although it published; the summary says why.
- A dispatched real release: prepare requires HEAD = origin/main's head (as today); publish, hours later, requires HEAD on origin/main and the tag still new, so a merge during the gate does not fail the release.
- The empty-tag path computes the tag in prepare; publish gets that tag, never recomputes.

## Verification

**Commands:**
- `npx vitest run test/release-gate.test.ts test/release-script.test.ts test/release-workflow.test.ts test/issue-flow.test.ts test/clawhub-package.test.ts` -- expected: green
- `npm test`, `npm run typecheck` -- expected: green
- actionlint on `.github/workflows/*.yml` -- expected: clean (since review pass 1: the `ci.yml` job `actionlint` on the pull request)
- local end-to-end with `scripts/regression.sh gateway --openclaw latest --tgz <prepared>` -- expected: gate pass on green, exit 1 on red

**Results (2026-11-29, this container):**
- `npm run typecheck`: clean. `npm test`: 77 files passed (35 skipped), 2268 tests passed (114 skipped); among them `test/release-gate.test.ts` 28, `test/release-script.test.ts` 94 (77 kept, 17 new), `test/release-workflow.test.ts` 10, `test/issue-flow.test.ts` 173 (1 new), `test/clawhub-package.test.ts`.
- actionlint (pass 0): **not run** here. Since review pass 1 the `ci.yml` job `actionlint` proves it on the pull request (AC 3's actionlint part). The scratchpad binary (1.7.9, used by tickets 4.4 to 4.6) and a fresh download were both refused by this session's permission check. `release.yml` was checked by `test/release-workflow.test.ts` and by reading it against GitHub's rules for reusable-workflow calls (only `uses`, `with`, `needs`, `if`, `permissions` on call jobs; boolean and number inputs; `needs.<call>.outputs.results`). Run actionlint before merge.
- Local end-to-end on the real pieces (scratchpad `e2e-47/`, scripts `e2e-47-tiers.sh`, `e2e-47-gate.sh`): `RELEASE_TAG=v0.0.1-dryrun.47 DRY_RUN=true scripts/release.sh prepare` with the real `scripts/ci-check.sh` (T1: plan gate, typecheck, 2267 tests, build, pack checks, install smoke; 101 s) packed `openclaw-all-cli-0.0.1-dryrun.47.tgz`, sha256 `fd690826…2d2b`. On that file: `scripts/regression.sh gateway --openclaw min --tgz` first red (#80, `.regression/pack` empty; 607 s), then after the fix green (26 passed, 2 skipped, 636 s); `scripts/regression.sh ui --openclaw min --tgz` green (8 passed, 220 s); both results name the release sha256. The live tier was not run (no real Cursor for this ticket): its rows were synthetic, with the prepared sha256, green, or red on history-continuity (c) on 2026.10.3 and 2026.11.11. Then `release-gate.mjs decide` and, only where release.yml's `if` would let it, `release.sh publish` (dry run; a stand-in `clawhub`, which this sandbox refuses):
  - A, `force_red` on the Gateway result (as regression.yml writes it) plus an owner reason: gate exit 1, verdict fail, "T1 to T3 have no override"; publish not started; `release.sh publish` with that gate file anyway: exit 1, no npm call.
  - A2, the real red Gateway result from before the fix: gate exit 1, the summary names the #80 test; publish refuses the same way.
  - B, green: gate exit 0; `release.sh publish` ran `npm publish --dry-run` on `openclaw-all-cli-0.0.1-dryrun.47.tgz` (62 files) and the ClawHub dry run; the combined summary lists T1 1m 41s, T2 2026.10.3 10m 36s, T3 2026.10.3 3m 40s, T4 two versions with tokens, total time and 16,929,962 tokens (synthetic live numbers).
  - C, live red, no reason: gate exit 1; the summary names history-continuity (c) on both versions and says how the owner can override.
  - D, live red with a reason: gate exit 0, "Passed with the owner's override"; the publish dry run printed the notes with "Released despite a red live tier", the reason, and the red test by name on both versions; the publish summary says so.

**Results after review pass 1 (2026-11-29, this container):**
- `npm run typecheck`: clean. `npm test`: 77 files passed (35 skipped), 2283 tests passed (114 skipped); `test/release-gate.test.ts` 41, `test/release-workflow.test.ts` 12.
- On `latest` (OpenClaw 2026.11.11), same prepared tarball (sha256 `fd690826…2d2b`): `scripts/regression.sh gateway --openclaw latest --tgz` green (11 files, 24 passed, 4 skipped, 843 s); `scripts/regression.sh ui --openclaw latest --tgz` green (3 files, 5 passed, 3 skipped, 154 s); both results name the release sha256. With `min` above, T2 and T3 are green on both lines on the release tarball; `extended-stable` stays for the real run.
- actionlint: the new `ci.yml` job `actionlint` passed on 4a7c028 (job 141213453140, run 46220369798); since pass 2 it is pinned by digest.
- Gate end-to-end again (`e2e-47-gate.sh`, now with the real `min` and `latest` Gateway and UI results and `GATE_*_VERSIONS` `min latest`): A, A2, C exit 1 and publish nothing as before; B green reaches `npm publish --dry-run` with the combined summary (T2 and T3 on both versions); D, live red with a reason, passes and the published notes and summary carry the reason. New, each with the owner's reason, gate exit 1, verdict fail, `release.sh publish` with that gate file exit 1 and no npm call, the summary listing `T4 live, no override: ...`: E the live tier never ran (no result), F a live result for another sha, G no result for `latest`, H an `error` result on `latest`. No gate summary holds a live failure message (`session_expired`: 0 in all nine).

**Post-merge checks (GitHub only):** the real `release.yml` run (all of the following). a `Release` dispatch on `main` with `dry_run` on: red live tier stops it before publish; with `live_red_reason` it reaches both publish dry runs and the notes show the reason; `force_red: gateway` stops it even with a reason. Environment secret reaching the called `live` job without `secrets: inherit`. (Post-merge result, 2026-12-01: it did not reach it; backlog 44 adds `secrets: inherit` to the `live` call. Open again: the next release run checks that the key reaches the called `live` job with `inherit`.) The `results` output of a call whose jobs failed (the gate falls back to the result artifacts when it is empty). The `release-tgz` artifact reaching every call (`tgz_artifact`) and `publish`. The `ui` tier on `extended-stable` (2026.10.34), which no run has tried yet. The publish job's OIDC publish to npm and ClawHub from the `publish` job of `release.yml` (the trusts name the workflow file, not the job).

## Auto Run Result

Status: in-review (implemented, self-reviewed, review passes 1 and 2 patched; the coordinator's re-check is pending).

- **Summary:** `release.yml` is now `prepare` -> `gateway`, `ui`, `live` (regression.yml on the prepared `.tgz`) -> `gate` -> `publish`. `scripts/release.sh` has `prepare` and `publish` phases (no argument: a local dry run only); `scripts/release-gate.mjs` decides (T1-T3 red: red, no override; T4 red: red unless `live_red_reason`) and writes the combined summary and the notes addendum; `publish` runs only on the gate's pass and checks the gate file, the sha256 and the version again. `scripts/regression.sh --tgz` now puts the given tarball in `.regression/pack` (found red by the end-to-end run). `REGRESSION_WORKFLOWS` lists release.yml with its own marker.
- **Files:** `.github/workflows/release.yml` (the job graph, inputs `live_red_reason`, `force_red`); `scripts/release.sh` (phases, gate check, notes addendum); `scripts/release-gate.mjs` (new); `scripts/regression.sh` (`--tgz` into the pack dir); `scripts/issue-flow/transitions.mjs` (allow-list); tests `test/release-gate.test.ts` (new), `test/release-workflow.test.ts` (new), `test/release-script.test.ts`, `test/issue-flow.test.ts`; docs `docs/release.md` (Release gate section, steps, agent flow, dry run, re-runs), `docs/setup.md`, `docs/issues.md`, `docs/agents/implement.md`, `epic-distribution/issue-flow.md`, `MEMORY.md`.
- **Review:** self-review, 4 findings, 4 patched (high 1, medium 1, low 2); review pass 1 (coordinator), 5 findings, 5 patched (high 1, medium 3, low 1); review pass 2 (coordinator), 5 findings, 5 patched (high 1, medium 2, low 2), one follow-up deferred to ticket 4.10 (shellcheck on workflow run blocks); 0 rejected.
- **Follow-up review recommended:** true: a high was patched (`--tgz` pack), and the workflow-level behavior runs for real only on GitHub.
- **Residual risks:** the workflows' inline bash is not linted (shellcheck deferred to ticket 4.10); the GitHub-only checks above; a release now takes about three hours and about twice one live run's Cursor tokens; until history-continuity (c) is fixed upstream every release needs the owner's "release despite red", and a run with an override ends red after it published.
