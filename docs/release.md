# Release

A release is a version tag. `.github/workflows/release.yml` runs `scripts/release.sh` when the workflow is dispatched on `main` (it creates the tag) or when a tag `vX.Y.Z` is pushed. Nothing publishes while a regression tier is red ([Release gate](#release-gate)):

1. `prepare` (`scripts/release.sh prepare`): validates the tag (`vMAJOR.MINOR.PATCH`, optional prerelease such as `-rc.1`) and, for a real release: on a tag push, that the tag's commit is on `origin/main` and is the checked-out commit; on a dispatch, that the checked-out commit is the head of `origin/main` and the tag is new.
2. Refuses a version that is already on npm.
3. Sets the version from the tag (`package.json` stays `0.0.0` in git; the script restores it).
4. Runs the same checks as CI (`scripts/ci-check.sh`: the unit tier, T1).
5. Packs once, prints the sha256 of the `.tgz`, and uploads it as the run's artifact `release-tgz`.
6. The regression tiers test that `.tgz`: Gateway (T2) and Control UI (T3) on OpenClaw `min`, `extended-stable` and `latest`, live (T4: the real `cursor-agent` and Cursor) on `latest` only. The `gate` job decides and writes one combined summary; on a dispatch from `main` the `issues` job files each red scenario as an issue ([Release loop](#release-loop)).
7. `publish` (`scripts/release.sh publish`), only when the gate passed: checks the tag and npm again, that the `.tgz` is the prepared one (sha256) with the tag's version, and that the gate passed that sha256; takes the release notes from [`CHANGELOG.md`](../CHANGELOG.md) (see [Changelog](#changelog)): the version's section, else `Unreleased`, else GitHub's generated notes, plus the gate's note when the owner released despite a red live tier.
8. Publishes that tarball to npmjs.com with provenance (see below), then creates a GitHub release with the same `.tgz` and those notes, then publishes the same `.tgz` to ClawHub and waits until ClawHub's checks publish it (see [ClawHub](#clawhub)).

A prerelease (`v1.2.3-rc.1`) publishes under the npm and ClawHub tag `next` and is marked as a prerelease on GitHub; `latest` moves only with a stable version. Nothing publishes on a pull request or a branch push. CI never pushes commits or moves tags; a dispatched release creates its new tag through the GitHub release.

## Cut a release

One action, whenever you like: tell an agent "release" (optionally "minor" or "major"; the default is a patch), or run it yourself: Actions, `Release`, `Run workflow` on `main`, `tag` empty, `bump` (`patch`, `minor`, or `major`), `dry_run` off. With the tag empty the script reads the stable `vX.Y.Z` tags on origin, takes the highest (none: `0.0.0`), raises it by `bump`, and prints the result (`release: no tag given; patch bump of v0.1.1 gives v0.1.2`). The run checks that the tag is new, releases `main`'s head, and the GitHub release creates the tag at that commit once publish or stage worked. A failed run creates no tag. A tag created this way starts no second run.

**For agents.** Only on the owner's explicit "release" in chat (optionally "minor" or "major"; the issue agents never release). The release runs as a loop of dry runs and fix batches until the gate is green ([Release loop](#release-loop)):

1. Compute the next version the way the script does (the highest stable `vX.Y.Z` tag on origin, raised by the bump; none means `0.0.0`) and tell the owner the version.
2. Run the [Release loop](#release-loop): a dry run on `main`'s head, its red scenarios filed as issues by the run itself, one fix batch over them, the dry run again, until `scripts/release-loop.mjs next` says `release` (or `stop`: then report to the owner and wait).
3. Stamp the changelog in a pull request. First check that `Unreleased` was not released already: an owner dispatch from the Actions UI can have used it as the notes of the latest release (by REST, `gh api repos/xtimor/openclaw-all-cli/releases/tags/vA.B.C --jq '[.published_at, .body]'`; the body then holds those lines). If so, stamp those lines as `A.B.C` with that release's date, and re-add by hand any line added since under `Unreleased`. Then, on a branch from `main`, `node scripts/changelog.mjs stamp X.Y.Z $(date -u +%F)`, `npm run ci`, commit `Changelog: X.Y.Z`, push the branch, open the pull request by REST (`gh api -X POST repos/xtimor/openclaw-all-cli/pulls -f title='Changelog: X.Y.Z' -f head=<branch> -f base=main -f body='Stamps the changelog for vX.Y.Z.'`; REST only, [identity.md](agents/identity.md#for-the-agents) item 4), and merge it by REST once its checks are green (`gh api -X PUT repos/xtimor/openclaw-all-cli/pulls/<n>/merge -f merge_method=merge -f sha=<head sha>`) (the owner's "release" is the approval; if the merge is refused, tell the owner and wait for them to merge). The pull request changes only `CHANGELOG.md`, so `main`'s new head holds the code the green dry run tested (`next` checks it). With nothing under `Unreleased` the stamp refuses: skip this step, the release then uses GitHub's generated notes.
4. Dispatch `Release` on `main` with that explicit `tag` and `dry_run: false` (after the merge, `main`'s head is the stamped commit), watch the run (about an hour and a half: the live tier runs on one OpenClaw version), save it as the loop's next round (with `jobs` in `run.json`) and run `next` again. For a real round `next` first says what was published, from the gate and the `publish` job, whatever happened to the issues job: `done` means its gate passed and `publish` succeeded (without `jobs` it says it cannot tell whether publish succeeded: check the job): report the npm version and the release link `next` names, and with them any flake of that run (a test that passed only after a retry is filed as a bug for the owner; the release still happened), code the green dry run never tested, or an issues job that refused, failed, or wrote no findings; `stop` means either its gate was red, so `publish` never ran and nothing was published (a red after a green dry run on the same code is a flake), or the gate passed but `publish` ended otherwise, so `next` cannot tell what reached npm, the GitHub release and ClawHub: check the job, and report it. Set `live_red_reason` only after the owner's explicit "release despite red" in chat, with the owner's own reason, and only when the live tier alone is red with named test failures (the gate's summary says when an override cannot apply: then fix the run, for example the key, and dispatch again; see [Release gate](#release-gate)). The loop never sets it.

To pick the version yourself, fill `tag` (`vX.Y.Z`); `bump` is then ignored. Or push the tag:

```sh
git switch main && git pull
git tag vX.Y.Z
git push origin vX.Y.Z
```

Then:

1. Watch the `Release` run in GitHub Actions. The summary shows the prepared tarball, every tier's results (the gate's table), the version (the computed tag when `tag` was empty), the npm tag, the npm and ClawHub results, and the one sha256 that every tier tested and npm, the GitHub release, and ClawHub got.
2. Check: `npm view openclaw-all-cli@X.Y.Z dist.shasum` matches the `.tgz` attached to the GitHub release (`sha1sum` of the file), and the package page shows the provenance badge.

A failed run before the publish step is safe to repeat; a red gate is such a run. One case is not: if the publish worked but the GitHub release failed, no tag exists, so every later run with an empty `tag` computes the same version and stops with "already on npm". Finish that release by hand as described below (its `--target` creates the tag); the next empty-tag run then moves on. A dispatched run: fix the cause, then dispatch a new run on `main` (a re-run keeps its old commit: its `prepare` is refused once `main` moved; re-running only the failed jobs keeps the prepared tarball and the gate's verdict, and `publish` still needs the commit on `main` and the tag new). A tag-push run: the tag stays on origin, so delete it (`git push origin :refs/tags/vX.Y.Z`), fix, and push the tag again, or dispatch the same version on `main` after deleting it. If the publish succeeded and only the GitHub release failed, do not publish again: the log line `release commit: <sha>, tarball sha256: <sha256>` before the failure gives both values; take the tarball from npm (`npm pack openclaw-all-cli@X.Y.Z`, after approval on a first release), check its sha256, then `gh release create vX.Y.Z openclaw-all-cli-X.Y.Z.tgz --target <sha> --generate-notes --notes "sha256: <sha256>"` (add `--prerelease` for a prerelease; `--target` also creates the tag; for the changelog notes, run `node scripts/changelog.mjs section X.Y.Z > notes.md`, append the `sha256:` line, and pass `--notes-file notes.md` instead of `--generate-notes --notes ...`). A run that fails at the ClawHub step has already published to npm and created the GitHub release and tag: do not run it again; finish ClawHub as in [ClawHub](#clawhub).

## Regression tier in CI

The Gateway regression tier (`scripts/regression.sh gateway`, see [Setup](setup.md)) runs in GitHub Actions through the reusable workflow `.github/workflows/regression.yml`: a `resolve` job turns the requested versions (`min`, `latest`, `extended-stable`, `beta`, or `X.Y.Z`) into OpenClaw versions with the script's own rules (`scripts/regression.sh resolve`), then one `gateway (<request> = <version>)` job runs the tier per distinct version (a tag that resolves to the same version as another runs once, and the job name lists both), and `summary` writes a table of requested and resolved versions, result, time, and plugin sha256 to the run summary. A red version fails only its own job. A failed job uploads `regression-logs-<version>` (the tier's console output, the Vitest JSON report, the Gateway logs). The gateway and ui jobs have no secret: they run on the fake `cursor-agent`, and the script unsets any Cursor key for them.

The workflow's `tier` input picks the tier: `gateway` (the default), `live` (below), or `ui`, the Control UI tier (`scripts/regression.sh ui`, ticket 4.6): the same Gateway setup, then `test/regression/ui/` drives that Gateway's Control UI in Playwright's headless Chromium (the provider's icon and name, the card after a saved and a refused key, Test connection, Remove key, the chat's context tile). Its job is `ui (<request> = <version>)`; it installs the pinned Playwright's Chromium (`npx playwright install --with-deps chromium`, the browser cached per Playwright version), and its artifacts are named `regression-ui-result-<version>`, `regression-ui-logs-<version>`, and, on failure, `regression-ui-screenshots-<version>` with the screenshot and page text of every failing check (each failure message names its file). Checks that need OpenClaw's offline catalog (Test connection, the context tile) skip on 2026.11.x with the reason in the skip.

- **Pull requests and pushes to `main`**: `ci.yml` job `regression` runs `min` and `latest` (`regression / gateway (min = 2026.10.3)`, `regression / gateway (latest = …)`).
- **Pull requests and pushes to `main`, Control UI**: `ci.yml` job `regression-ui` runs the `ui` tier on `latest` (`regression-ui / ui (latest = …)`); `min` (2026.10.3) runs by hand or in a release.
- **Weekly beta run**: `.github/workflows/regression-beta.yml` runs `beta` on Mondays (05:37 UTC) and by hand (Actions, `Regression beta`, `Run workflow`). When it is red, its `issue` job (`scripts/regression-beta-issue.mjs`, `issues: write` on that job only) opens one issue labelled `regression:beta`, `source:regression`, `type:bug`, and `status:todo` with the beta version, the failing scenarios, and the run link (a regression finding is fixed at once: the next implementation run builds it with no triage and no approval, [issues.md](issues.md#what-happens-when)); while that issue is open, later red runs comment on it instead. A green run changes nothing; close the issue once it is settled. `force_red` (dispatch only) fails the run on purpose to try the issue path; that issue is marked `forced`, gets no `source:regression`, and goes through triage. A re-run (a new attempt of a run) files no issue and says to dispatch a new run instead: the issue flow never trusts an issue from a re-run attempt ([implement.md](agents/implement.md#regression-issues)). Scheduled and dispatched runs start only once the file is on `main`.
- **By hand**: Actions, `Regression`, `Run workflow`, with the versions and the tier to test (empty versions: `min latest`; for `live`, `latest`).
- **Live, by hand only** (ticket 4.5): `tier` `live` runs `scripts/regression.sh live` ([Setup](setup.md#develop)): `test/live/` against the `cursor-agent` build the plugin pins and the real Cursor, in the job `live (<request> = <version>)`. No pull request, push or schedule runs it; `ci.yml` never does. Only that job has the key: it uses the GitHub environment `regression`, whose secret `CURSOR_API_KEY` is the owner's Cursor key (Settings, Environments, `regression`; replace it there when the key changes). **Set that environment's deployment branches to `main` and the release tags** (Settings, Environments, `regression`, Deployment branches and tags: selected, `main` and `v*`): that is what keeps the key from code that is not on `main`. The workflow also refuses on its own: on any other ref the `live-ref` job fails with "the live tier runs only on main or a tag" and the `live` job never starts (for a `workflow_call`, the caller's ref counts). Without the key the job fails in its first step with ``CURSOR_API_KEY is not set: the live tier needs the `regression` environment``, before any install or turn. In the job, only the live tests, the token reader and the result writer get the key, never npm, the OpenClaw install or the build; the result file and the logs are scrubbed of it before any upload. Each test gets up to 3 tries; `live_turn_cap` (default 400) caps the cursor-agent turns per version (later turns fail with `turn cap N reached` and the run is red), and the job stops after 120 minutes. The summary adds, per version, the time, turns and Cursor tokens of the run and a table of files with result (passed, failed, or skipped when every test of the file skipped; a failed `beforeAll` fails its file), tests, tries and time, and lists the tests that needed a retry and the skipped tests with their reasons. Artifacts: `regression-live-result-<version>`, and on failure `regression-live-logs-<version>` (console output, Gateway logs, the run's turn log, tries, tokens and measurements, with the key scrubbed by `scripts/scrub-key.mjs`). Cost: the first full run (local, 2026-11-28, OpenClaw 2026.11.11, a loaded 4-core container) took 86 minutes, 139 cursor-agent turns and about 8.5 million Cursor tokens, almost all cache reads (input 770, output 51,549, cache read 6,921,047, cache write 1,491,615), with retries of its red tests included; MEMORY.md keeps the numbers. Several versions in one dispatch run one after another.
- **Release** (ticket 4.7): `release.yml` calls `regression.yml` three times (gateway, ui, live) with `tgz_artifact: release-tgz`, the artifact that holds the one `.tgz` it will publish, so every tier tests that exact tarball (`scripts/regression.sh <tier> --tgz <file>`); the `results` outputs feed the [Release gate](#release-gate).

## Release gate

`release.yml` publishes nothing while a tier is red (epic-regression-gate ticket 4.7). Its jobs:

| Job | What it does |
| --- | --- |
| `prepare (unit checks, pack)` | `scripts/release.sh prepare`: the tag and npm checks, `scripts/ci-check.sh` (T1 unit), one `npm pack`; uploads the `.tgz` as `release-tgz`. No secret, and nothing about one: on a first release it only prints that `publish` will need `NPM_TOKEN`. |
| `gateway / gateway (<request> = <version>)` | T2, the Gateway tier on `min`, `extended-stable` and `latest`, on that `.tgz` |
| `ui / ui (<request> = <version>)` | T3, the Control UI tier on the same versions, on that `.tgz` |
| `live / live (<request> = <version>)` | T4, the live tier on `latest` only, on that `.tgz` (the key from the `regression` environment, through `secrets: inherit` on this call only, see "The live call's secrets" below; main or tags only, [above](#regression-tier-in-ci)) |
| `gate` | `scripts/release-gate.mjs decide`: the verdict and the combined summary, and `gate-input.json` (what it decided on) for the [Release loop](#release-loop); the gate imports nothing of the loop |
| `issues` | `scripts/release-loop.mjs file-issues`, only on a dispatch from `main` and only in the run's first attempt: names the red scenarios (`findings.json`) and files each as one regression issue (or a comment on its open one); `issues: write` and the run's `GITHUB_TOKEN`, no secret ([Release loop](#release-loop)) |
| `publish` | `scripts/release.sh publish`, only on the gate's pass: npm, the GitHub release and ClawHub with that `.tgz`, or their dry runs |

**The rule.** A tier is green only when its jobs succeeded, it has a result for every version, every result passed, and every result tested the prepared tarball (its sha256). T1, T2 or T3 red (a failed or skipped job, a missing result, another tarball): the gate is red and there is no override. T4 red: the gate is red unless the dispatch input `live_red_reason` holds the owner's reason **and** the live tier's red is only named test failures on the release tarball: the live jobs ran and failed, there is a live result for every requested version (`latest` in a release), every live result tested the prepared sha256, and every red result is `failed` with at least one failed test by name (no turn cap refusal, no test file that failed outside its tests; a `force_red` counts only on a dry run). A live tier that did not test the tarball is red with no override, the same as T1 to T3: no `CURSOR_API_KEY`, the `live-ref` refusal, the `regression` environment refusing the job, a cancelled or skipped call, a job failure with no result, a missing version, an `error` result (the tier stopped before its tests), or a result for another tarball. The override exists so a known product bug does not block a release, never to skip testing the tarball. The agent sets `live_red_reason` only on the owner's explicit "release despite red" in chat, with the owner's words; when it applies, the gate passes, and the release notes get a section "Released despite a red live tier" with the reason and the red live tests by name (no failure messages), above the sha256 line. A reason while T4 is green is not used and changes nothing. A tag push has no inputs, so it never overrides. With an override the run still ends red (the live job failed) after it published; its summary says why. `publish` checks again that the gate file passed the sha256 of the `.tgz` it got and that the tarball's version is the tag's, so it never publishes a tarball the tiers did not test. Running `scripts/release.sh` without an argument is only a local dry run (no tiers); it refuses a real release.

**The summary.** The `gate` job writes one table for the whole release: every tier and OpenClaw version, requested tag, result, time, and Cursor tokens (live), with T1's check time from `prepare`, the totals (tier time added up, Cursor tokens, `unknown` when one live run's count is unknown), the red tiers with their failing tests (the live tier's by name only, as in the notes, since a live failure message can quote Cursor's answers), why an override cannot apply when it cannot, and the override when it was used. Each tier's own summary (per-file tables of the live tier, tries, skips) follows it in the run. The verdict file `gate.json` and `gate-notes.md` are the run's artifact `release-gate`.

**Dry run.** A dry run runs every job the same way, the live tier included (its Cursor turns cost the same), and `publish` then runs `npm publish --dry-run` and `clawhub package publish --dry-run` on the prepared `.tgz`, printing the notes with the gate's note. `force_red` (`gateway`, `ui` or `live`; dispatch with `dry_run` only, a real run with it is refused) fails that tier on purpose to show the gate stops the run before publish.

**Time and cost.** The tiers run in parallel, and the live tier runs on `latest` only. One full live run was measured at 86 minutes and about 8.5 million Cursor tokens (above; MEMORY.md), so expect a release round to take about an hour and a half and about those tokens; the gate's summary shows the real numbers of each release. Decision (owner, 2026-11-29): the release's live tier runs on `latest` only, not `min` and `latest`, for cost; the oldest supported OpenClaw (`min`, 2026.10.3) stays covered by the Gateway and Control UI tiers on `min`, `extended-stable` and `latest`. A dispatch of `Regression` by hand can still run the live tier on `min` or any other version. The `release` concurrency group queues a second release behind a running one.

**Known red (2026-11-29).** The live check `history-continuity` (c) "a lost cursor-cli chat gets the host's history prompt" is red on OpenClaw `min` and `latest` because of an upstream OpenClaw bug (#109, host half). The gate treats it as red: until it is fixed, a release needs the owner's "release despite red". The release loop links each run to #109 (the regression ledger names that test for it) instead of filing it again, and stops for the owner when it is the only red.

**The live call's secrets (backlog 44).** The first release dry run (run 46260369274, 2026-11-30) showed that the environment secret does **not** reach the called `live` job without `secrets: inherit`: its "Cursor key" step found `CURSOR_API_KEY` empty, while a dispatch of `Regression` itself with `tier: live` from `main` (run 46447371421) read it. So the `live` call, and only that call, passes `secrets: inherit`; `gateway` and `ui` get no secret. Inherit puts the repository's and the organization's secrets into the called workflow's `secrets` context (not the secrets of other environments), but a job reaches a secret only by naming it, and `regression.yml` names only `CURSOR_API_KEY`, only in its `live` job; `NPM_TOKEN` and `CLAWHUB_TOKEN` are named in `publish` alone (`test/release-workflow.test.ts` pins all three rules). That the key now reaches the called job is checked by the next release run.

**Checked only on GitHub** (after merge): the environment secret reaching the called `live` job with `secrets: inherit` (backlog 44, above), the artifacts passed between the jobs, and the whole run. To try it: a dispatch on `main` with `dry_run` on and `force_red: gateway` stops at the gate (and its `issues` job opens one `forced` issue: close it as not planned); one with `live_red_reason` reaches both publish dry runs and prints the reason in the notes.

## Release loop

Epic-regression-gate ticket 4.8: on the owner's "release" a red regression becomes work at once, the fixes are built as one batch, and the dry run repeats until it is green. Two pieces: the `issues` job of `release.yml` files the red scenarios, and `scripts/release-loop.mjs next` tells the agent what comes next.

**The issues job.** On a dispatch from `main` whose gate decided (green or red), `issues` reads the gate's `gate-input.json`, names the run's findings (`findings.json`, in its artifact) and handles each one. A **scenario** is one test of one tier (tier, test file, test name), whatever OpenClaw versions it is red on; the tiers and versions are whatever the run tested, so the `release.yml` matrix can change without the loop. Per scenario, in this order:

1. The regression ledger (`test/regression/ledger.toml`) names that test for an issue that is **open** (a known bug, such as #109): one comment on that issue per run, with the run link. No new issue.
2. An open issue the job opened for the same scenario (label `regression:release`, its markers on the first two lines): one comment there per run. When the owner stopped it (`status:blocked`, `status:declined`, or its `source:regression` is gone), the comment says so and no fix batch takes it: the owner's stop holds, and no new issue goes around it.
3. Otherwise one new issue, labelled `regression:release`, `source:regression`, `type:bug` and `status:todo`, whose first line names the run (`<!-- regression-release run=<id> -->`), with the tier, the test file and name, the OpenClaw versions, the tarball's sha256 and the run link. It skips triage and approval ([issues.md](issues.md#what-happens-when)): the issue flow trusts the label only because a run of `release.yml` on `main` opened it ([implement.md](agents/implement.md#regression-issues)). A test the ledger names for a **closed** issue is that bug come back: the new issue says so.

Live tests go by name only, never by failure message. A live test that passed only after a retry is a **flake**, which counts as a bug: it is filed the same way (title "is flaky"). A red that is not a test (T1, a tier with no or a missing result, an `error` result, a result for another tarball, the turn cap, a cancelled or skipped tier, a tier job that failed although every result passed, a failure with no test to name) files nothing; a result for another tarball or with refused turns, and every result of a cancelled or skipped tier, files none of its failed tests either (they are not this tarball's complete run). A `force_red` run is no finding: everything red in it goes into one issue marked `forced`, with only `regression:release` and `status:todo` (never trusted), which names only the tier actually forced (or, when no usable result shows the forced failure, only the dispatch input) and lists the run's other reds apart, as "also red in this run (not filed)"; a forced round is neither green nor red for flake detection; while that issue is open, a later forced run comments on it instead of opening another (close it as not planned). A tag push files nothing (its issue would not be trusted). A re-run attempt of the run files nothing and says so (the issue flow trusts only a run's first attempt, [implement.md](agents/implement.md#regression-issues)): dispatch a new dry run instead. When the GitHub API fails, the job still writes `issues.json` with the error and every issue it filed before it, and fails. The job writes the artifact `release-issues` (`findings.json` and `issues.json`: what it did per scenario) and lists it in its summary.

**The rounds.** The agent runs them in the session where the owner said "release", in a scratch folder of its own (`<loop>` below), never committed:

1. Dispatch the dry run: `gh workflow run release.yml --ref main -f tag=vX.Y.Z -f dry_run=true` (the version of step 1; `force_red` stays `none`, `live_red_reason` empty). Find the run (`gh run list --workflow release.yml --branch main --event workflow_dispatch -L 1 --json databaseId,headSha,url`) and watch it (`gh run watch <id>`, about an hour and a half).
2. Save the round: `gh run view <id> --json databaseId,url,headSha,jobs > <loop>/round-N/run.json` (`jobs` tells `next` how the `publish` job ended), `gh run download <id> -n release-gate -D <loop>/round-N` (`gate.json`) and `gh run download <id> -n release-issues -D <loop>/round-N` (`findings.json`, `issues.json`) (a missing artifact stays missing: `next` says what that means).
3. Decide: `git fetch origin main`, then `node scripts/release-loop.mjs next --round <loop>/round-1 ... --round <loop>/round-N --main "$(git rev-parse origin/main)" --out <loop>/round-N/decision.json`, with every round of this loop, oldest first. It prints the report and the action. When the decision lists `flakes` (a scenario red in one round and green in another on the same code), mark their issues first: `GITHUB_TOKEN="$(gh auth token)" node scripts/release-loop.mjs mark-flaky --decision <loop>/round-N/decision.json` (one comment per issue saying it is a flake, which counts as a bug):
   - `fix`: one fix batch over the issues it names, built now in this session by the implementation run ([implement.md](agents/implement.md), with only these issues in its list: the trust check, the reproduction at the issue's tier, a ticket each, `dev-orchestrator`, a ledger entry each, the batch pull request, `Batch merge` on green checks). Wait for the merge ([implement.md](agents/implement.md#open-the-pull-request) step 5). When the batch blocks an issue (it does not reproduce, which is a flake, or the fault is in OpenClaw), turns red, or does not merge: stop and report. After the merge: back to 1.
   - `rerun`: `main` moved with code changes after a green dry run; back to 1 (the real release must test the code the dry run tested).
   - `release`: steps 3 and 4 of For agents above (stamp the changelog, dispatch the real release), then save that run as the next round and decide again: `done` or `stop`.
   - `done`: the real release's gate passed and its `publish` job succeeded (or `run.json` has no `jobs`: then `next` says it cannot tell whether publish succeeded, so check the job): report the npm version and the release link `next` names, plus whatever else it names: a flake in that run (filed as a bug for the owner), that the release ran code the green dry run never tested (`next` compares its commit with the last green dry run's; only `CHANGELOG.md` may differ), or that the issues job refused, failed, or wrote no findings (the release still happened). For a real round `next` decides what was published first, from the gate and the `publish` job, and only then looks at the issues job. A real round whose `publish` job ended otherwise is `stop`: `next` says it cannot tell what reached npm, the GitHub release and ClawHub; check the job and report.
   - `stop`: post `next`'s report to the owner in chat (the rounds with their run links, the red scenarios, the issues, the reason) and wait for the owner.

**It stops** after 3 red dry rounds; at a flake (a live test that passed only after a retry, or a scenario red in one round and green in another on the same code, including the real release after a green dry run); at a red that is not a test; when the issues job failed or refused a re-run attempt; when every red scenario is a known open issue, an issue the owner stopped, or forced (nothing the loop can fix); after 6 dry runs. A known open issue that is the only red (today #109 on the live tier) stops it for the owner's decision: fix it, wait, or say "release despite red" with a reason, after which the agent stamps the changelog and dispatches the real release with `live_red_reason` set to the owner's words ([Release gate](#release-gate)). **The loop never sets `live_red_reason` itself**, and it never reads `CURSOR_API_KEY` (the `issues` job has no secret at all). Live runs happen only inside a release, never nightly.

**Checked only on GitHub** (after merge): the `issues` job on a real dispatch (the trusted issue, its labels, the issue flow leaving `source:regression` on it), `gh run download` of the two artifacts, and a whole loop.

## Changelog

[`CHANGELOG.md`](../CHANGELOG.md) is the user-facing history, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) layout: `## Unreleased` first, then `## X.Y.Z - YYYY-MM-DD`, newest first, with `### Added`, `### Changed`, `### Deprecated`, `### Removed`, `### Fixed`, or `### Security` inside.

**Every change keeps it current.** A change that alters what a user of the plugin sees adds one line under `Unreleased`, in the same pull request: behavior, setup or configuration, docs a user follows, a fixed issue (link it, `([#12](https://github.com/xtimor/openclaw-all-cli/issues/12))`). Write what the user gets in plain words, not how it was built. Internal-only changes add nothing: CI, the agent flow, tests, tickets and plans, run logs, refactors. This binds the issue agents ([implementation agent](agents/implement.md)), the BMAD builds (`_bmad/custom/bmad-build.toml` and `bmad-build-auto.toml` carry the rule), and contributors. `npm test` checks the layout (`scripts/changelog.mjs check`).

**A release uses it.** `scripts/release.sh` runs `scripts/changelog.mjs section X.Y.Z` and gives the GitHub release that text plus the sha256 line:

| `CHANGELOG.md` has | Release notes | `main` afterwards |
| --- | --- | --- |
| lines under `## X.Y.Z - date` (the agent's flow stamped it) | that section | names the version and date |
| no such section, lines under `Unreleased` | `Unreleased` (the log and summary say so) | still lists the lines under `Unreleased`: stamp them in a pull request, or the next release repeats them |
| nothing usable (empty, missing, unreadable) | GitHub's generated notes, as before | unchanged |

The changelog never fails a release: an owner dispatch from the Actions UI works with any state of the file. CI never pushes to `main`, so naming the version in the file is a pull request: the agent's "release" flow does it after the green dry run, before the real release (step 3 of For agents above); by hand, `node scripts/changelog.mjs stamp X.Y.Z YYYY-MM-DD` in a pull request, before the dispatch or, after an owner dispatch that used `Unreleased`, with the released version and date. A dry run prints the notes it would use.

## Dry run

Run the workflow by hand: Actions, `Release`, `Run workflow`, a tag name such as `v0.0.1` (or empty, to see the computed next version), `dry_run` on (the default). It runs every step, the regression tiers and the gate included ([Release gate](#release-gate)), including `npm publish --dry-run` and `clawhub package publish --dry-run` (ClawHub's package checks, run locally with no token and no registry call; the log and summary also print the real ClawHub command), and stops before publishing; no GitHub release is created, and it needs no tag. A ClawHub dry run that fails fails the run. A pushed tag that matches `v*-dryrun.*` (for example `v0.0.1-dryrun.1`) is always a dry run too. Delete such a tag afterwards (`git push origin :refs/tags/v0.0.1-dryrun.1`).

A dry run still fails on a bad tag name and on a version that is already on npm. A tag push needs its tag; only a dispatch may leave it empty.

`Run workflow` with `dry_run` off is a real release (see Cut a release): run it on `main` with `tag` empty (next version) or a new tag.

`Run workflow` appears only once `release.yml` is on `main`; before that, use a `v*-dryrun.*` tag.

## ClawHub

Every real release also publishes to [ClawHub](https://clawhub.ai), the OpenClaw plugin registry, as `openclaw-all-cli` (family `code-plugin`). `scripts/release.sh` does it with the `clawhub` CLI pinned to an exact version (`CLAWHUB_VERSION`, the same in `ci.yml`, `release.yml`, and the script; a test keeps them equal), installed into the run's work dir without install scripts or credentials:

- It runs only after the npm publish and the GitHub release succeeded, so a ClawHub problem never leaves npm and the tag out of step. It publishes the same `.tgz` (`clawhub package publish <tgz> --family code-plugin --wait --json --tags latest|next --source-repo/--source-commit/--source-ref`), waits for ClawHub's security checks (the CLI's default deadline, 30 minutes), and checks that ClawHub's `artifactSha256` is the tarball's sha256. ClawHub may leave that field out: the run then passes, and the summary says ClawHub reported no sha256 and gives the check, `clawhub package verify openclaw-all-cli-X.Y.Z.tgz --package openclaw-all-cli --version X.Y.Z` (run it on the GitHub release's tarball, see below).
- A ClawHub failure (refused, blocked, timed out, a reported sha256 that differs) fails the run after writing the summary: npm and the GitHub release are done, ClawHub failed, with the CLI's last error. Nothing is undone.
- The first npm release (staged, not published) skips ClawHub; the summary says so. A dry run publishes nothing (see [Dry run](#dry-run)); pull requests only run the CI dry run.

**Credentials.** The repository secret `CLAWHUB_TOKEN` (a ClawHub API token: sign in at clawhub.ai with GitHub and create one) is used for the first publish. The script writes it into a mode-600 config file in its work dir that only the `clawhub` commands read; the checks, the changelog step, and the CLI's install never see it, and it is never printed. With the token set it publishes as a manual publish (`--manual-override-reason`, which ClawHub requires for a token publish once a trusted publisher exists), then sets the trusted publisher:

```sh
clawhub package trusted-publisher set openclaw-all-cli --repository xtimor/openclaw-all-cli --workflow-filename release.yml
```

After that run, delete the `CLAWHUB_TOKEN` secret and revoke the token on clawhub.ai. Later releases publish through GitHub Actions OIDC with no token (`id-token: write` is already set). If setting the trusted publisher fails, the run stays green and its summary shows a warning with that command: run it yourself after `clawhub login`, then delete the secret. Without the secret and without a trusted publisher, ClawHub refuses the publish (`Not logged in`); add the secret again for one release.

**When the ClawHub step fails.** npm and the GitHub release are done, so do not dispatch the version again (it stops with "already on npm"). Fix the cause, then publish the release's own tarball by hand, signed in with `clawhub login`:

```sh
gh release download vX.Y.Z -p '*.tgz'           # the tarball npm and the GitHub release got
sha256sum openclaw-all-cli-X.Y.Z.tgz             # must match the run's summary
clawhub package publish "$PWD/openclaw-all-cli-X.Y.Z.tgz" --family code-plugin --wait --tags latest \
  --source-repo xtimor/openclaw-all-cli --source-commit <sha> --source-ref refs/tags/vX.Y.Z \
  --manual-override-reason "Finish release vX.Y.Z after a failed ClawHub step"
```

Use an absolute path (the CLI reads a relative `dir/file.tgz` as a GitHub repository), `--tags next` for a prerelease, and the release commit (`release commit: <sha>` in the log) for `<sha>`. Drop `--manual-override-reason` only when no trusted publisher exists yet.

- **Blocked**: ClawHub's security review did not accept the version (`ClawHub publication blocked ...`). `clawhub package moderation-status openclaw-all-cli` shows its moderation state. If the finding is a false positive, `clawhub package recover <attempt-id> --manual-override-reason "<why>" --wait` runs fresh checks on that attempt; otherwise fix the code and release a new patch version.
- **Timed out**: the error names the attempt (`Attempt <id> is still pending`). ClawHub may still publish it; check `clawhub package inspect openclaw-all-cli` before publishing again.
- **Refused login** (`Unauthorized`, `Not logged in`, a trusted publisher mismatch): check the secret, or `clawhub package trusted-publisher get openclaw-all-cli` against `xtimor/openclaw-all-cli` and `release.yml`.
- **Different sha256** (ClawHub reported a sha256 that is not the tarball's): ClawHub stored other bytes than the release's tarball. Do not leave it as is: download the release's tarball (above) and run `clawhub package verify openclaw-all-cli-X.Y.Z.tgz --package openclaw-all-cli --version X.Y.Z`; if it fails, report it to ClawHub and release a new patch version. A summary that says ClawHub reported no sha256 is not a failure; run the same check once.

**Rollback.** Never delete a ClawHub package or version (`clawhub package delete` is not part of a release, and deleting `latest` breaks installs). Release a fixed patch version instead, as for npm.

## First release

npm can set a trust only on a package that exists, and `openclaw-all-cli` is not on npm yet. So the first release is staged by CI with a stage-only token, and you approve it once:

1. On npmjs.com create a granular access token that can write `openclaw-all-cli` and does **not** bypass 2FA (it can only stage). Store it as the repository secret `NPM_TOKEN` (Settings, Secrets and variables, Actions). If the package does not exist yet and npm will not issue a token for it, create the token with the narrowest scope npm allows.
2. Cut the release as above. The workflow runs `npm stage publish <tgz> --provenance` with npm 12.2.1 (npm 11's docs say staging needs an existing package; npm 12's say it creates one); the run summary says the version is staged, not published. The GitHub release is created at this point.
3. Approve the staged version with 2FA: on npmjs.com (the package, staged versions), or `npm stage list openclaw-all-cli` then `npm stage approve <id>`.
4. Set the trust, so later releases need no token:

   ```sh
   npm trust github openclaw-all-cli --file release.yml --repo xtimor/openclaw-all-cli --allow-publish
   ```

5. Delete the `NPM_TOKEN` secret and revoke the token on npmjs.com. Set the package access to "Require two-factor authentication and disallow tokens".
6. Check that `npm view openclaw-all-cli dist.shasum` matches the attached tarball.

If `NPM_TOKEN` is missing on the first release, the `publish` job fails before staging and names the secret. That check runs only in `publish`, the one job with secrets, so it comes after the regression tiers: set the secret before you dispatch the first release.

If npm refuses to stage a package it has never seen, the run stops before the GitHub release, so no tag and no release exist. Publish the first version yourself, with 2FA, from the commit the run used (its head SHA in the Actions run):

```sh
git fetch origin && git switch --detach <sha>
npm ci && npm version X.Y.Z --no-git-tag-version && npm run build && npm pack
npm publish openclaw-all-cli-X.Y.Z.tgz          # asks for the 2FA code
gh release create vX.Y.Z openclaw-all-cli-X.Y.Z.tgz --target <sha> --generate-notes --notes "sha256: $(sha256sum openclaw-all-cli-X.Y.Z.tgz | cut -d' ' -f1)"
```

Then continue at step 4. That version has no provenance; later ones do.

`npm trust` and `npm stage` need npm 11.15 or later on your machine (`npm install -g npm@latest`).

Later releases (the package is on npm) run `npm publish <tgz> --provenance` through trusted publishing: the job asks GitHub for an OIDC token and npm accepts it because of the trust above. No token is used. If npm rejects the login, the trust is missing or points at another repository or workflow file: run `npm trust list openclaw-all-cli` and compare with step 4.

## Rollback

Never run `npm unpublish`: it breaks everyone who depends on the version and the registry does not allow reusing it. To retire a bad version:

```sh
npm deprecate openclaw-all-cli@X.Y.Z "<reason; use X.Y.(Z+1)>"
```

then release a fixed patch version from a new tag; the same release moves ClawHub's `latest` (see [ClawHub](#clawhub), Rollback). Move the `latest` tag only by releasing (`npm dist-tag add openclaw-all-cli@X.Y.Z latest` is a manual repair with 2FA). Edit the GitHub release notes to point at the fix.

## Rotate the credential

- Trust (normal state): `npm trust list openclaw-all-cli` shows it; `npm trust revoke --id <id> openclaw-all-cli` removes it, and `npm trust github ...` from the first release sets a new one. The registry holds one trust per package.
- Token (only before the first release is approved): create a new stage-only token, replace the `NPM_TOKEN` secret, revoke the old token on npmjs.com. After the trust is set there is no token to rotate.
- ClawHub: `clawhub package trusted-publisher get openclaw-all-cli` shows the trusted publisher, `... delete` removes it, `... set` (see [ClawHub](#clawhub)) sets a new one. The `CLAWHUB_TOKEN` secret exists only until the first ClawHub publish set the trusted publisher; if it leaked, revoke it on clawhub.ai.

If a token may have leaked, revoke it first, then check `npm stage list openclaw-all-cli` for versions you did not stage and reject them.
