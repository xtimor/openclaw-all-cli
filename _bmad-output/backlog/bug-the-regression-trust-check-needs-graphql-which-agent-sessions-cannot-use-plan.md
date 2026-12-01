---
title: 'The regression trust check needs GraphQL, which agent sessions cannot use'
type: 'bugfix'
ticket: '43'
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
deferred: ['an issues: edited trigger in issue-flow.yml that ends the regression shortcut when a source:regression issue body changes (a REST-visible unlabeled event); not needed for this fix, see Implementation Notes']
---

<intent-contract>

## Intent

**Problem:** The trust check of a regression issue (`docs/agents/implement.md` "Regression issues" item 1) reads `lastEditedAt` through `gh api graphql` and item 1.5 requires it `null`. Agent sessions refuse GitHub GraphQL ("GitHub GraphQL is not available from Claude Code sessions"), so no regression issue is ever trusted: #116 to #119, filed by release run 46260369274, were triaged as ordinary issues and wait for the owner's approval, against the owner's rule (2026-11-28) that regression findings go straight to work. The rework rule has the same flaw: an owner comment edited before the `status:rework` click needs GraphQL's `editor`, so in a session every edited owner comment silently becomes data.

**Approach:** Make both checks REST-only. Drop item 1.5 with the reason written next to the four remaining items (unchanged). Judge an edited owner comment in a rework round by REST times only (`updated_at` before the click's `created_at`), and never drop one silently. Generalise `docs/agents/identity.md` item 4 to "read by REST": GraphQL and the `gh` commands that use it fail in sessions. Replace the one other agent-run command that may use GraphQL (`gh release view` in `docs/release.md`). Pin all of it in `test/agent-flow-docs.test.ts`.

</intent-contract>

## Boundaries & Constraints

**Always:** Trust items 1.1 to 1.4, the reproduction, the scope rules (strict tier, file and version checks), the ledger entry and `Batch merge` stay as they are. An edit at or after the rework click never counts.

**Never:** Change scripts or workflows (scripts that run in GitHub Actions with their own token, such as `scripts/agent-write.mjs` `pr_ready`, keep their GraphQL). Relabel #116 to #119 (the owner's or coordinator's call).

## Implementation Notes

Oneshot: doc rules, their pins, and records; no plugin, script or workflow code.

- Decision: trust item 1.5 (body unedited) is dropped with no stand-in. REST records no body edit: the documented REST issue object has no last-edited field and the events and timeline APIs have no body-edit event (title edits are `renamed`; body edit history is GraphQL's `lastEditedAt`/`userContentEdits` and the `issues.edited` webhook) (from the API's documentation; not probed with a live call, since this fix touches no GitHub state), and `updated_at` also moves on every label and comment (the release loop comments on its own issue every run), so it cannot stand in. The check is not needed: (a) the body of an issue `github-actions[bot]` opened can be edited by a writer of the repository, a workflow a writer runs, or an agent session, whose requests the proxy sends with the owner's credentials; the relay (`scripts/agent-write.mjs`) has no operation that edits an issue body (`edit_comment` edits only the app's own comments). A session that edits the body could just as well add `status:approved` as the owner, so the whole flow already relies on agents never writing outside the relay and never acting on issue text: a body edit gives no new power; (b) the body is data, and only its first line (bound to the run by items 1.2 and 1.3: the run's path, branch, event, commit on `main`, and the first attempt's time window), the tier and file (exact words, the file must exist in the tier's folder) and the version (digits and dots with an optional `-beta.N`) are used; (c) so an edit can at most point a trusted issue at another existing scenario or version, which must then be red on the branch before anything is built, and is fixed through the normal batch with its reproduction test and green checks. A writer can already push branches and dispatch workflows, so for a writer the edit adds no power either.
- Decision: in a rework round an owner comment edited after creation (`updated_at` != `created_at`) counts only when its REST `updated_at` is strictly earlier than the `created_at` of the latest own-click `labeled status:rework` event; an edit at or after the click is data, whoever made it. There is no editor check: REST names no editor of a comment. The owner's own click after the edit adopts the comment as it then stood; only the owner (or something acting with the owner's login, which the GraphQL editor showed as the owner too), another writer, or a workflow a writer runs can edit an owner's comment, and the relay edits only the app's own comments. Kept strict: such a comment is data as a whole, not its text before the edit; an edited comment the agent treats as data is named in its answer (or in the `status:blocked` comment when nothing else is left), with a request to post the change as a new comment, so nothing is dropped silently. Rejected: all edited owner comments as data (stricter, but it would ignore the owner's own typo fixes made before the click, which their click adopted); `updated_at` alone without the click (would let an edit after the click count).
- Considered and deferred: `issue-flow.yml` could listen to `issues: edited` and end the shortcut when a `source:regression` issue's body changes (the label removal is a REST-visible event the trust check already reads). It would cover edits by people and apps, not by a workflow's `GITHUB_TOKEN` (those start no workflow), it is a script and workflow change, and decision 1 shows the risk it closes is a writer's, who has more direct means. Recorded in `deferred`.
- Grep of `docs/`, `scripts/`, `.github/`, `AGENTS.md`, `MEMORY.md` for `gh api graphql`, `lastEditedAt`, `gh pr`, `gh issue`, `gh repo view`, `gh search`, `gh release list|view`, `gh label list`: agent-run instructions that needed GraphQL were the two in `implement.md` (trust item 1 and rework item 2). `docs/release.md` For agents step 3 used `gh release view --json body,publishedAt`, which may use GraphQL in current `gh`; it is now `gh api repos/xtimor/openclaw-all-cli/releases/tags/vA.B.C --jq '[.published_at, .body]'`, and the same step opens and merges its pull request by REST (`gh api -X POST .../pulls`, `gh api -X PUT .../pulls/<n>/merge`). `identity.md` item 4 named `gh pr view`/`gh issue view` as what not to use; it now says all GraphQL fails in sessions and drops "Other reads may use any tool". `implement.md` "Do not ... run `gh pr merge`" is a prohibition and stays. `gh run list|view|watch|download` and `gh workflow run` (release loop, relay) are REST. `docs/issues.md` `gh issue create` is for people filing issues, not an agent step. Scripts with GraphQL (`agent-write.mjs` `markPullRequestReadyForReview`, `batch-merge.mjs`, `upstream-*.mjs` client config) run in GitHub Actions with their own token: unchanged. `docs/agents/triage.md` points at implement.md item 1 for the check and states no GraphQL of its own: unchanged, consistent.
- `docs/issues.md`: the regression paragraph no longer says "whose body nobody edited"; the rework paragraph says an edit made at or after the click is ignored and the agent says so.
- Records: dated "Superseded (backlog 43)" notes in the ticket 11 plan (`story-regression-findings-go-straight-to-work-plan.md`) and the ticket 3.28 plan (`story-status-rework-...-plan.md`); `MEMORY.md` entries "Regression findings go straight to work" and "`status:rework` (ticket 3.28)".
- Tests (`test/agent-flow-docs.test.ts`): the rework pin now requires the REST-time rule, "Never drop an edited owner comment silently", and no `gh api graphql`/`editor { login }`; a new describe pins that no agent doc (and `docs/issues.md`) names `gh api graphql`, `lastEditedAt` or `editor { login }` outside identity.md's REST rule, that no agent doc runs a GraphQL `gh` command except the `gh pr merge` prohibition, and that the trust check is REST-only, keeps items 1 to 4, has no item 5, and says why the body-edit check is gone.
- No CHANGELOG line: agent docs only (docs/agents/implement.md "Changelog").
- Live check: not run (no plugin code).

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 7 findings — patch 7
- findings:
  - `[patch]` `docs/issues.md` said an edit after the rework click "is ignored", as if the earlier text still counted; implement.md makes the whole comment data. Changed: issues.md tells the owner not to edit after the click (an edited comment no longer counts at all) and to add a new comment; implement.md says "data as a whole, not its text before the edit"; the pin follows and refuses "counts as it stood" and "is ignored".
  - `[patch]` `docs/agents/identity.md` intro still said reads work with any tool. Changed: REST reads (`gh api`) work, GraphQL is refused (item 4), reads stay as the session, by REST only.
  - `[patch]` identity.md item 4 did not list `gh release view`. Changed: listed ("which use it or may"); pinned.
  - `[patch]` `docs/release.md` For agents step 3 gave no command to open and merge the changelog pull request (`gh pr` fails). Changed: REST routes `gh api -X POST repos/xtimor/openclaw-all-cli/pulls ...` and `gh api -X PUT repos/xtimor/openclaw-all-cli/pulls/<n>/merge ...`.
  - `[patch]` implement.md's note on the dropped item said the version is "digits and dots". Changed: "digits and dots with an optional `-beta.N`"; pinned.
  - `[patch]` The same note said only a writer can edit the body, omitting that agent sessions write as the owner. Changed: implement.md, this plan's Decision, `MEMORY.md` and the ticket 11 plan's note now say a session could edit the body by REST but could equally add `status:approved` as the owner, so the flow already rests on agents writing only through the relay and never acting on issue text (no new power), and the damage is bounded (checked version, tier and an existing test file; the scenario must be red on the branch). The `issues: edited` trigger stays deferred.
  - `[patch]` The GraphQL command scan matched only at the start of a code span. Changed: `graphqlCommands` finds `gh <command>` anywhere in a code span or a fenced code line (word boundary), with identity.md item 4 allow-listed by line; a new test runs it on `$(gh issue view ...)`, `| gh pr list`, `&& gh pr create`, a fenced `gh search`, `gh release view`, `gh repo view`, and on REST commands and prose that must pass.

## Verification

**Commands:**
- `npx vitest run test/agent-flow-docs.test.ts` -- expected: green
- `scripts/ci-check.sh` -- expected: green
- `grep -rn 'gh api graphql\|lastEditedAt' docs/` -- expected: only identity.md's REST rule

**Results (2026-12-01, this worktree):**
- `npx vitest run test/agent-flow-docs.test.ts`: 59 passed (3 new tests in the REST-only describe, the rework pin rewritten); 60 after review patch round 1 (the scan's negative cases). Before the doc fixes the new tests failed on implement.md's `gh api graphql` and on the `gh pr merge` prohibition (now allowed by name).
- `scripts/ci-check.sh` green (Node 24.22.0 and OpenClaw 2026.10.3 in `.spike/`, `npm ci`, plan gate "no plan became finished", typecheck, `npm test` 79 files passed and 35 skipped, 2366 tests passed and 115 skipped, build, package allowlist 4 passed, `npm pack --dry-run`, install smoke `status=loaded`).
- `grep -rn 'gh api graphql\|lastEditedAt' docs/`: only identity.md item 4 (the rule that says it fails).
- Not run: a real agent session applying the new trust check to a regression issue (needs a scheduled run; #116 to #119 are in triage now).
- After review patch round 1 (both tickets, 2026-12-01): `scripts/ci-check.sh` green again (`npm test` 79 files passed and 35 skipped, 2369 tests passed and 114 skipped; build, allowlist, pack, install smoke).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree; context-free quick review (workflow.quick_lenses) by the coordinator; every finding triaged as patch and fixed by the same implementer (see Review Triage Log); `scripts/ci-check.sh` green on the final tree (2369 tests passed, 114 skipped). Status done. Live check of the fix: the next release dry run on `main`.
