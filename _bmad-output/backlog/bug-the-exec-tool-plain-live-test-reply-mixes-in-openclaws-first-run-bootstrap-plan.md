---
title: "The exec-tool plain live test passes only on a retry: its reply mixes in OpenClaw's first-run bootstrap"
type: 'bugfix'
ticket: '56'
created: '2026-12-02'
status: done
baseline_revision: '053aeffd89788504c0e9ecfa370dc9e50d6de0a1'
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

**Problem:** exec-tool's "runs a command through OpenClaw exec in the workspace, while Cursor's home still denies Shell" passed only on a retry in release dry run 46779634792 (OpenClaw 2026.11.13, #137). The first try's reply began "Running the requested command first (…" and did not hold the script's secret, though the script ran. The CI reply is not readable here (artifacts are on a blocked host). On HEAD the row passed 6 of 6 local `--retry=0` runs, but the Gateway's transcript shows why it can fail: 5 of 6 replies talk about OpenClaw's first-run bootstrap ("Running the requested command first; bootstrap can wait until after that result.", "... then handling bootstrap.", one ending "I'm your new assistant here. What would you like to call me?"), and two drop the script's `out:` prefix. The file runs in the main agent's workspace, which holds BOOTSTRAP.md, so the system prompt asks for the first-run onboarding and the model restates the output around it.

**Approach:** The file gets a workspace of its own with no bootstrap: `agents.defaults.workspace` = a fresh directory in the file's temp root and `agents.defaults.skipBootstrap` = true, both set before the Gateway starts and restored with the file's other config keys. `skipBootstrap` stops OpenClaw from seeding any file, so the file seeds the workspace itself with the instruction files OpenClaw writes (AGENTS.md, SOUL.md, IDENTITY.md, USER.md, from OpenClaw's `docs/reference/templates` without their frontmatter), never BOOTSTRAP.md, and makes it a git repository as OpenClaw does for a new workspace: the turns see the same instructions in the same kind of directory as before, less the onboarding. Every turn of the file checks the workspace has no BOOTSTRAP.md. The shared workspace keeps its BOOTSTRAP.md, because the #38/#44 latency test measures the main agent with its bootstrap. The row's assertions stay; they now carry the reply and tools as evidence.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion of the file stays. The shared state's config and workspace are as before the file afterwards.

**Never:** Touch the plugin. Delete the shared workspace's BOOTSTRAP.md. Print or log CURSOR_API_KEY.

## Implementation Notes

- `test/live/exec-tool.live.test.ts`: `WORKSPACE` is set in `beforeAll` (`realpathSync` of a `mkdtemp` in `root`, so `pwd` matches) and seeded from `TEMPLATES_DIR` with `SEEDED_FILES` (a missing template throws a setup error naming it), then `git init -q` (a failure throws); `ask` asserts after every turn that the workspace holds no BOOTSTRAP.md (AC2: whatever row runs first, its turn is checked); `CONFIG_KEYS` adds `agents.defaults.skipBootstrap` and `agents.defaults.workspace`; the plain row's three reply checks carry `tools` and the reply as their message (the CI message showed only the reply's first 37 characters).
- Why the seeding: with `skipBootstrap` alone the workspace had no AGENTS/SOUL/IDENTITY/USER, and the 60 s call-limit row failed 2 of 3 (four exec calls, then the 240 s timeout; HEAD 2 of 2). The template text without its frontmatter equals the files 2026.11.13 wrote into the shared workspace (compared byte for byte).
- What OpenClaw's seeding does on 2026.11.13 (`ensureAgentWorkspaceOwned`, `workspace-*.mjs`): writes the bootstrap files, records the workspace's setup state (its own store, plus an attestation of the generated files' hashes), and for a new workspace runs `ensureGitRepo` (`git init`, `workspace-git-*.mjs`; skipped when git is missing). The shared workspace holds `.git` (no commit) and an empty `.openclaw/tmp`. The file mirrors the files and the git repository; the setup state and attestation are OpenClaw's internal records, not mirrored, and `.openclaw/tmp` is made at run time.
- OpenClaw reads `agents.defaults.skipBootstrap` on 2026.10.3 (`ensureBootstrapFiles: !skipBootstrap`) and 2026.11.13 (`config set` accepts it, applied without restart).
- Ledger #137: family `live-first-run-bootstrap`, tier live, `fixed = false` (no plugin change), the row `reproduces = false` with a `no_test_reason` (the CI red was never seen locally; the bootstrap text was in 5 of 6 HEAD replies and in none after).
- MEMORY: one line on the bootstrap in live replies.
- Decision: no CHANGELOG line (test-only change).
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the test's setup, not the plugin: the file ran in the shared workspace whose BOOTSTRAP.md put OpenClaw's onboarding into the system prompt (5 of 6 HEAD replies talk about it; the CI reply starts with the same words), while the command itself ran through OpenClaw `exec` as the row requires.

## Verification

**Commands:**
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'` -- expected: green 5 of 5, no bootstrap in the replies
- The whole `test/live/exec-tool.live.test.ts` once with `--retry=0`, then `-t 'runs a command through OpenClaw exec in the workspace|60 s call limit'` -- expected: no row broken by the workspace change
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.11.13 in `.regression/live-2026.11.13`, pinned cursor-agent 2026.11.11 behind the turn meter):**
- Before (HEAD, `--retry=0`): 6 of 6 green; 5 of 6 replies mention the bootstrap (transcripts above). The CI red did not reproduce.
- First approach, `skipBootstrap` alone (`--retry=0`): the plain row 1 + 5 of 5 green (93-110 s each), no reply mentions the bootstrap. The whole file once: 12 passed, 1 skipped, 1 failed, the 60 s call-limit row (four exec calls, then the 240 s timeout); that row then failed 1 of 2 more runs with the plain row (HEAD 2 of 2), so the workspace is now seeded with the instruction files. (The row run alone failed twice at `config set tools.deny` right after the Gateway start on 2026.11.13: "config.patch persisted but was not applied to the active Gateway (unclaimed)"; not this change, it runs with the plain row before it.)
- After, with the seeded workspace (`--retry=0`, the plain row and the 60 s call-limit row together): 5 of 5 runs green, both rows each time (153-274 s per run); none of the 10 replies mentions the bootstrap; afterwards the config has no `workspace` or `skipBootstrap` and the shared workspace still holds BOOTSTRAP.md.
- The whole file was not run again with the seeding before the quick review (live turns cost the owner's quota): its other rows passed with the barer `skipBootstrap`-only workspace. After the review's patches: see the Auto Run Result.
- `scripts/ci-check.sh` with the fix wave's three tickets (55, 56, 57) in the tree: all checks passed.

## Review Triage Log

| # | Finding (quick review, coordinator) | Severity | Verdict | Route |
|---|---|---|---|---|
| 5 | Ledger #137 claims `reproduces = true`, but the CI red was never seen locally | medium | accepted | patched: `reproduces = false` with a `no_test_reason` (6 of 6 HEAD first tries green; the bootstrap text in 5 of 6 HEAD replies) |
| 6 | AC2 (no BOOTSTRAP.md in the file's workspace) is not asserted | medium | accepted | patched: `ask` asserts after every turn that the workspace holds no BOOTSTRAP.md, so the file's first turn is checked whatever row runs first |
| 7 | A missing template is skipped silently | low | accepted | patched: it throws a setup error naming the template |
| 8 | The temp workspace is no git repository, unlike the one OpenClaw makes | low | accepted | patched: `git init -q` after the seeding (OpenClaw's `ensureGitRepo` for a new workspace, skipped with `skipBootstrap`); the rest of OpenClaw's seeding is its own setup state and attestation, not mirrored (Implementation Notes) |
| 9 | The plan's Verification asks for the whole file once on the final version | medium | accepted | run: see the Auto Run Result |
| - | Process: an unreproduced issue and a test-only fix are the owner's decision (implement.md Regression issues items 2 and 3) | medium | accepted | a `Decision:` line in this plan and the ticket; the coordinator asks the owner |

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46779634792. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- 2026-12-02: the coordinator's quick review (items 5-9 and the process note) patched in the same worktree; see the Review Triage Log. Review: quick, run by the coordinator; every finding accepted.
- Item 9 (the whole file once on the final version) did not run: the session's permission check refused the full-file live run twice (as unwanted use of the owner's Cursor quota), so only the affected rows ran. It stays open for the owner or the next live tier run. The last full-file run (12 passed, 1 skipped, 1 failed: the 60 s call-limit row) was on the `skipBootstrap`-only workspace, before the seeding.
- Checks after the patches (`--retry=0`, OpenClaw 2026.11.13): the plain row and the 60 s call-limit row together, 1 run, both green (281 s), with BOOTSTRAP.md checked after each turn; no reply mentions the bootstrap; afterwards the config has no `workspace` or `skipBootstrap` and the shared workspace still holds BOOTSTRAP.md.
- `scripts/ci-check.sh` with all three tickets' patches in the tree: all checks passed. `node scripts/plan-gate.mjs` on this plan: ok (done).
- Status: done. Decision pending with the owner: test-only fix of an unreproduced regression issue (Implementation Notes).
