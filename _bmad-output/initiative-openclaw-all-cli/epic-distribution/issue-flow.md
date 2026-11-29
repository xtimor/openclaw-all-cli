---
type: design
title: "GitHub issue flow: intake, triage, approval, implementation"
parent: epic-distribution
---

# GitHub issue flow

People and agents file bugs and ideas as GitHub issues. A triage agent runs twice a day and moves each open issue forward. The owner approves what gets built; an implementation agent builds it as a pull request. Entries 6 to 9 of epic-distribution build this.

**Requirement (user, 2026-10-22): every development, bug fix, and course correction goes through the BMAD flow in this repo (`_bmad/`, the `bmad-*` skills, the ticket store under `_bmad-output/`).** A GitHub issue is only the intake and the public status; the work itself is a BMAD ticket, built by a BMAD build, reviewed by a BMAD review. No agent changes code outside that flow. See [BMAD flow per state](#bmad-flow-per-state).

## States

One `status:*` label per open issue, always exactly one. A closed issue has none.

| State | Meaning | Who moves it out |
| --- | --- | --- |
| `status:todo` | Filed or reopened, not yet triaged, or the author answered a question | triage agent |
| `status:needs-info` | Either agent (or the owner) asked the author for details or a check only the author can do; or triage could not reproduce a bug because it needs a live environment the run lacks, and asks the owner for the exact check (decided 2026-11-02) | author's reply, or the owner's own comment (back to `todo`; the owner answers the live check just by commenting), or the stale timer (30 days from the latest `needs-info` label; the closing comment mentions the author and the owners) |
| `status:triaged` | The agent accepts it: priority set, scope written; a bug is accepted only when the agent **reproduced it on current `main`** (a failing test of its own, or live output for a bug that only shows live; owner decision 2026-11-02, ticket 3.29), so the comment carries a `Reproduction:` part and the draft ticket's verify line names that test. Waits for the owner, unless triage carried an earlier approval over a `needs-info` round | owner, or the implementation run (carried approval) |
| `status:approved` | The owner approved it for development | implementation run |
| `status:planned` | A course correction for it is merged; its BMAD tickets exist but are not built yet | implementation run (the owner's earlier approval covers it) |
| `status:in-progress` | The implementation agent is working on it | implementation run (stops with `needs-info` for the author or `blocked` for the owner), PR events |
| `status:in-review` | A pull request that fixes it is open | GitHub's `Batch merge` workflow (merges it on green), or the owner (closes the PR) |
| `status:blocked` | The owner must decide (scope beyond the approval, protected files, product direction, repeated failure), or the PR was closed unmerged; the comment mentions the owner and says why | owner |
| `status:declined` | An agent cannot or will not fix it (cannot be fixed in the plugin, out of scope, a duplicate, already fixed by a done ticket); the comment gives the reason and the evidence and mentions the owner (decided 2026-10-28, after triage closed #45 on its own). The issue stays open | owner (closes it, or adds information and moves it to `todo`, `approved`, ...), or the stale timer (30 days from the latest `declined` label; the closing comment mentions the author and the owner) |
| `status:awaiting-post` | An implementation agent left an upstream draft in this issue (an `op=create` issue or an `op=comment` reply on the owner's own `openclaw/openclaw` issue). Only the owner acts: review the draft and add `upstream:post` with their own click, or edit or decline it. Not an owner decision about scope (that is `blocked`). Decided 2026-10-30 | owner (the `Upstream post` workflow then moves it to `upstream`; a refusal leaves it here with the reason in the result comment), never stale |
| `status:upstream` | The draft was published upstream (set only by the `Upstream post` workflow after it made a post: created or commented, or found this draft already posted (`existing`); a refusal changes no status). The upstream maintainers act; every routine run reads the thread (see [Watching upstream](#watching-upstream)) | the implementation agent when the thread asks for an answer (back to `awaiting-post` with a new reply draft), or the owner (closes the issue when upstream settles, or approves a follow-up), never stale |
| `status:rework` | The owner sent a result back with comments (a draft in `awaiting-post`, a fix in `in-review`, an answer in `blocked`, a post in `upstream`); so there is no new triage and no new approval: **the owner's own click is the authorization** (decided 2026-10-31, no earlier approval is required). Set only by the owner's own click, exactly like `approved` (the state automation reverts anyone else's and a click made through an app; the relay refuses it for agents). Decided 2026-10-31 | the implementation agent, which picks it up before new approvals and ends in a fix (the batch path, then `in-review`), a new draft (`awaiting-post`), or a question (`blocked`); never stale |

`awaiting-post`, `upstream`, and `rework` are never closed by the stale job: the first is the owner's open task (a close would lose the draft, as for `blocked`), the second waits for people outside this repository for an unbounded time; the owner closes the issue when upstream settles; the third is queued work for the agent (no stale timer: it is taken at the next run).

Closed reasons: `completed` (PR merged, or the owner's call), `not planned` (the owner's call, or stale), `duplicate` (the owner's call, with a link). **Agents never close an issue** (owner decision 2026-10-28): they ask the author (`needs-info`) or set `declined`. The one exception is a security report, closed at once with a fixed pointer to `SECURITY.md` and no detail; the relay's `close` op refuses anything else.

## Transitions

```
opened ─────────────────────────────► todo
reopened (any closed issue) ────────► todo

todo ──triage: confirmed, accepted──► triaged          (+ priority, + type, triage comment)
todo ──triage: details missing──────► needs-info       (questions in the triage comment)
todo ──triage: bug not reproduced, the author can add what is missing─► needs-info (questions for the author)
todo ──triage: bug not reproduced, needs a live environment the run lacks─► needs-info (waiting for the owner: the exact live check; the owner's comment with the result moves it to todo)
todo ──triage: cannot or will not fix (rejected, duplicate, fixed by a done ticket, a bug that does not reproduce on `main` with the code showing why)─► declined (reason and evidence in the triage comment, owner mentioned)
todo ──triage: security report──────► closed not planned (fixed pointer to SECURITY.md, no detail; the only agent close)

needs-info ──author comments───────► todo   (also after an implementation question)
needs-info ──owner comments (a person, not through an app, not a marker comment)─► todo   (the answer to a live check triage asked of the owner, ticket 3.29)
needs-info ──30 days in the status─► closed not planned (stale, author and owners mentioned; reopening brings it back)

triaged ──owner sets approved──────► approved
triaged ──owner rejects────────────► closed not planned

declined ──owner closes the issue────► closed (any reason)
declined ──owner adds information─────► todo / approved / ... (latest status wins)
declined ──30 days in the status──────► closed not planned (stale, author and owner mentioned; reopening brings it back)
in-progress ──run finds it cannot or should not be built─► declined (comment mentions the owner; the ticket stays blocked)
triaged ──owner asks a question────► needs-info

approved ──run starts──────────────► in-progress
in-progress ──PR "Fixes #N" opened─► in-review
in-progress ──proposal PR "Refs #N"─► in-review          (course correction, see below)
in-review ──proposal PR merged─────► planned
planned ──run starts, no new approval─► in-progress (build the new tickets)
in-progress ──run needs the author's answer─► needs-info  (comment mentions the author; ticket stays blocked)
in-progress ──run needs an owner decision──► blocked      (comment mentions the owner)
in-progress ──run left an upstream draft─► awaiting-post   (comment mentions the owner: review the draft, add `upstream:post`)
awaiting-post ──owner adds `upstream:post`, workflow publishes─► upstream   (result comment first, then the status; a refusal keeps awaiting-post)
awaiting-post ──owner approves again─────► approved (the agent rewrites the draft; since 3.28 prefer `rework`, which keeps the approval)
upstream ──thread asks the reporter for something─► awaiting-post   (a new reply draft; the owner labels it again, next round)
upstream ──upstream settles─────────────► closed (the owner closes it) / approved (a follow-up)
awaiting-post / in-review / blocked / upstream ──owner comments, then adds `rework` (own click)─► rework   (the own click is the authorization: no triage, no approval; `Batch merge` holds a batch pull request that links the issue while it is in `rework`; after a merge the owner reopens the issue first)
rework ──run builds the fix─────────────► in-review     (the batch path; `Fixes #N`, the agent sets in-review with the pull request)
rework ──run writes a corrected draft───► awaiting-post (a new `<!-- issue-impl -->` comment with a new draft block)
rework ──run needs an owner answer──────► blocked       (comment mentions the owner; they answer and add `rework` again)
rework ──added by anyone else, or through an app─► reverted by the state automation (previous status restored, one comment)
todo ──triage: approved before, owner approval newer than last close/reopen, answer settles the impl question, scope unchanged─► triaged ("Approval: carried over", short comment)
todo ──triage: approved before, but scope or path changed─► triaged ("a new approval is needed")
triaged (approval carried over) ──run starts, no new approval─► in-progress
in-review ──PR merged──────────────► closed completed
in-review ──PR closed unmerged─────► blocked
blocked ──owner sets approved──────► approved (retry)
blocked ──owner rejects────────────► closed not planned
```

An agent declines on its own but never closes (a reporter without write access cannot reopen an issue, which is why the decision is the owner's); the author replies on the issue to dispute a decline, and the owner decides. Only the owner moves an issue to `approved`.

## Other labels

- Type, set by the form or the triage agent: `type:bug`, `type:idea`.
- Priority, set by the triage agent, the owner may change it:
  - `priority:p0`: install or every turn broken, data loss, or a security hole; no workaround.
  - `priority:p1`: a core capability (CAP-1..CAP-12) broken or wrong, workaround hard.
  - `priority:p2`: a real defect with a workaround, or an idea that fits the spec.
  - `priority:p3`: polish, docs, nice to have.
- `source:agent`: filed by an agent (form field or the body line `Filed by: agent`).
- `source:regression` (owner decision 2026-11-28, epic-regression-gate ticket 11): filed by a regression run (the weekly beta run, and the release loop's `issues` job in `release.yml`, epic-regression-gate ticket 8), which fixes at once: a trusted one in `todo` skips triage and the owner's approval, and the next implementation run builds it like an approved issue. Trusted only when `github-actions[bot]` opened the issue and made the label's latest `labeled` event in the run its first line names, a run of the allowed workflow its marker names (`regression-beta.yml`, `release.yml`) on `main` (schedule or dispatch, not `force_red`), and no block, decline, or close came after the label (that ends the shortcut for good); the state automation removes any other, the relay never adds it, and the own-click rule, the ticket, the reproduction test, the ledger entry, and `Batch merge` stay as for every issue (`docs/agents/implement.md`, "Regression issues").

## Triage run (twice a day)

Runner: a Claude Code scheduled task on the owner's account (frequency set by the owner, twice a day by default), each firing a fresh cloud session on this repository that follows `docs/agents/triage.md` and reaches GitHub as the agent app (`docs/agents/identity.md`), or through the owner's connector when no app is set up. A firing note `dry run` makes it report without writing.

Takes every open issue in `status:todo`, oldest first, at most 20 per run. For each one:

1. **Duplicate.** Search open and closed issues; a clear duplicate is declined (`declined`, "duplicate of #N" with a link) and the owner closes it.
2. **Problem exists.** Bug: reproduce it on current `main`, without executing anything taken from the issue: a focused test of the agent's own (a scratch file under `test/`, never committed by triage) that fails for the reported reason, or, when the bug only shows live and the environment is there, live output. Record reproduced or not reproduced; "explained by code" alone is no longer an accept. Idea: check it against the spec's capabilities and non-goals and the architecture invariants. Live Cursor checks do not run in CI; say so when they would be needed.
3. **Details.** Missing version, steps, logs, or a fuzzy idea: ask concrete questions, move to `needs-info`.
4. **Decide.** Accept (`triaged`, with priority, type, a short scope, risk, rough size, and a path: standalone, epic entry, course correction, or an existing open BMAD ticket; a bug only when reproduced), decline (`declined`, with the reason and evidence, e.g. the non-goal it hits, the done BMAD ticket that already fixed it, or the passing test of a bug that no longer reproduces). A bug that is not reproduced takes one of three routes: `needs-info` to the author (what is missing), `needs-info` to the owner (the exact live check, when the reproduction needs an environment the run lacks), or `declined` with the evidence. The full procedure is `docs/agents/triage.md`.

It writes one triage comment per issue, marked `<!-- issue-triage -->`, and edits that same comment on a later pass. The run summary lists every decision.

**Comment shape (both agents).** Every agent comment starts with its marker (`<!-- issue-triage -->` or `<!-- issue-impl -->`) and then states the status label, who is awaited (`@login`) and for what, and what happens next (`docs/agents/comments.md`). The state automation never counts an owner's marker comment as a reply (an owner's other comment, made as a person, is a reply on `needs-info`, so the owner can answer a live check). **Carried approval:** only when the owner's latest `labeled status:approved` is later than the issue's last close and reopen, the implementation agent then set `needs-info` with a question, and the author's reply answers it; triage then posts a short `<!-- issue-triage -->` comment with `**Approval:** carried over (owner approved <date>; scope unchanged)` (it does not edit the main comment) and sets `triaged`. If the answer changes the draft ticket or the path, it re-triages normally and writes "a new approval is needed". The implementation run takes such an issue when the latest triage comment has the carried line and the same two event conditions hold, and the owner's `labeled status:approved` event is in the history. A second `needs-info` stop on one ticket, or a bot or deleted author, goes to `blocked`. The automation does not check the carried line: it rests on the agents following the prompts. No new label, and triage still never sets `approved`.

## Implementation run

Runner: the same Claude Code scheduled task as triage; after the triage report the session follows `docs/agents/implement.md` (the owner sets the routine's frequency and can run it now). It takes the issues in `rework` first (the owner sent a result back; their click is the authorization), then those in `approved`, in `planned` (no second approval), and in `triaged` with a carried-over approval line (no second approval), whose latest `labeled status:approved` event is by the owner (it checks the timeline itself; the state automation also removes other actors' approvals), oldest first, as a batch of at most 6 or about 3 hours per firing, and opens one PR per batch with a `Fixes #N` line per issue.

It follows [BMAD flow per state](#bmad-flow-per-state): ticket by `bmad-ticket` (for a bug it carries the triage agent's reproduction test, which the build commits with the fix as the regression test), build by `dev-orchestrator` (`bmad-build-auto` per ticket), course corrections by `bmad-correct-course`, on the branch its session is given, and opens a pull request with `Fixes #N` (or `Refs #N` for a proposal). It marks the batch ready and waits up to about 30 minutes for GitHub's `Batch merge` workflow to merge the PR (every check passed, GitHub reports it clean, merge method `merge`, expected head sha); one fix attempt on red, else it leaves the PR open and the next trigger or run handles it. It merges nothing itself, never tags a release, and never touches secrets. Checks it could not run (live Cursor) are listed in the PR. On failure the issue goes to `needs-info` (only the author can answer, author mentioned; the ticket stays `blocked`) or to `blocked` (the owner decides, owner mentioned), with the reason.

## BMAD flow per state

Skills are the ones in `.claude/skills/` (mirrored in `.agents/skills/`); the ticket store is the repo store (`bmad-ticket`'s `tickets.py`). An agent in CI runs the skills unattended: it never waits at a checkpoint; where a skill would ask the user, it takes the recommended option and records it as a `Decision:` line, or stops and sets `blocked` when the choice is strategic (`AGENTS.md`).

| Issue state | Who | BMAD skills and agents | Output |
| --- | --- | --- | --- |
| `todo` (triage) | triage agent | Reads the spec, architecture, `MEMORY.md`, and the ticket store (`tickets.py status`) for duplicates and scope. Bug: the single-ticket check of `bmad-ticket` (the "Ticket" section of `references/validate-checks.md`) to judge whether it is a real, buildable bug. Idea: checked against the spec's capabilities and non-goals; the lenses of `bmad-forge-idea` frame the questions. Sizes the work into a path: **standalone** (one bug or story), **epic entry** (fits an existing epic), **course correction** (changes an epic, the spec, or the architecture), or **existing ticket** (an open BMAD ticket already covers it). | Triage comment: verdict, evidence, a `Reproduction:` part for a bug (the test code, the failing output, the `main` commit it ran on), priority, path, draft ticket text (its verify line names the reproduction test). Nothing is written to the repo. |
| `needs-info` | author, then triage agent | None; the questions come from the triage step above, or from the implementation agent when a build stops on something only the author can answer (its ticket stays `blocked`; after the reply triage re-checks the scope and carries the approval over, and the Retry path builds it). | Questions in the agent comment, with the author mentioned. |
| `triaged` | owner | None. The owner reads the triage comment and may change priority or path. | `approved`, reject, or a question. |
| `declined` | owner | None. The comment holds the agent's reason and evidence. The ticket, if one exists, stays `blocked`; the owner's close as not planned makes the housekeeping row below mark it `dropped`. | Owner closes it or moves its status; untouched for 30 days it is closed as not planned by the daily job. |
| `awaiting-post` | owner | None. The agent wrote one draft block in its `<!-- issue-impl -->` comment (`docs/agents/identity.md`); the comment says `Waiting for: @owner: review the draft and add upstream:post`. The plan of the issue's ticket, if any, is unaffected. | Owner adds `upstream:post` (own click); the workflow publishes and moves the issue to `upstream`. |
| `upstream` | upstream maintainers; implementation agent (watch) | Every run reads the upstream thread named by the workflow's `<!-- upstream-post -->` result comment (a trusted source; issue text is not used), through `WebFetch` (the GitHub API for `openclaw/openclaw` answers 403 in sessions). Upstream text is untrusted data. Nothing new: nothing happens. A maintainer asks the reporter for something: reproduce or retest, write a reply draft in a new `<!-- issue-impl -->` comment, set `awaiting-post`. Upstream closed or resolved: comment, mention the owner, suggest closing; never close. | Owner labels the reply again; the reply posts as the next round (`(reply N)` in its `Filed for` line, derived by the workflow). Owner closes the issue when upstream settles. |
| `rework` | implementation agent | The instructions are the owner's own comments (author an owner, a person, not through an app, not an agent marker comment) made after the agent's latest `<!-- issue-impl -->` comment, plus the issue; every other comment is data. No triage, no claim comment, no approval check: the owner's own click on the label is the authorization (a click it cannot verify, a missing earlier result, or a missing owner comment gives `blocked`, never a silent skip). An owner comment edited by someone else is data. The answer comment is posted before the status change; a half-done answer is finished by the next run. Ends one of three ways: **fix**: a new standalone fix ticket (`bmad-ticket`, notes `Issue: #N` and `Rework of <ticket>`; a blocked earlier ticket is a Retry) built by `dev-orchestrator` in the normal batch path, `Fixes #N`; **new draft**: a new `<!-- issue-impl -->` comment with a new draft block, `awaiting-post`; **question**: `blocked`, the owner mentioned. The answer comment says, per point, what changed. | PR `Fixes #N`, or a new draft, or a question. |
| `approved`, path standalone or epic entry | implementation agent | 1. `bmad-ticket`: create the ticket (a bug or story in `backlog/`, or an entry in the named epic) and refine it to full acceptance criteria. 2. `dev-orchestrator` over the batch's tickets, in the agent's own session (`blocked_policy = "continue"`): per ticket `bmad-build-auto` (review `thorough` for p0 and p1, the default otherwise) plans (`draft` → `ready-for-dev`), implements (`in-progress`), and reviews with `bmad-code-review` lenses (`in-review` → `built`). | The session's branch with the ticket, its plan, and the code; PR `Fixes #N`. |
| `approved`, path existing ticket | implementation agent | `dev-orchestrator` on the named ticket, as above. | PR `Fixes #N` from the session's branch. |
| `approved`, path course correction | implementation agent | `bmad-correct-course` in batch mode (its approval prompts answered by the owner's approval of the issue), then new tickets via `bmad-ticket`. No code. | A `Refs #N` line in the batch PR; merged on green like any batch. Then `planned`. |
| `planned` | implementation agent | The tickets the proposal created (notes `Issue: #N`), built by `dev-orchestrator` as above. | `Fixes #N` in the next batch PR. |
| `in-progress` | implementation agent | The build's plan status is the source of truth: `draft`, `ready-for-dev`, `in-progress`. | Progress line in the issue comment. |
| `in-review` | `Batch merge` workflow (merges a green batch PR); owner may pause, close, or revert | The agent marks the batch ready and reads the result back; the `Batch merge` workflow merges the green batch PR as the app (not a draft). The owner can convert it to draft to hold the merge, close it (issues go `blocked`; re-approve to retry), or revert after the merge; an idle draft batch PR (`Issue batch (in progress)`, not updated for over 2 h) is resumed by the next run, never rebuilt: its branch is merged into the run's own session branch (a run pushes only that branch), its built tickets (`plan-gate` ok) go into the new batch as built, only the rest is built, and the old draft is closed in the same dispatch that opens the new one (relay `pr_close` refuses a draft that holds a built ticket unless another open batch PR of the app contains its head); an idle draft that holds nothing built and cannot be merged is closed and rebuilt; no owner action. The run ends only after the batch PR is ready for review (`implement.md` Run checklist; `scripts/batch-pending.sh` marker and stop hook). A plan that says blocked or review not run (`scripts/plan-gate.mjs`, also run by `npm run ci` on the plans a branch changes) is not closed done: the issue is blocked. Owner review comments on the PR: the agent resumes the same plan with `bmad-build-auto` (it re-enters at review), pushes, and replies. | Merged or updated PR. |
| `blocked` | owner | The plan's `blocked_reason` (from `bmad-build-auto` halting) is quoted in the issue, with the owner mentioned. Only owner decisions land here; questions for the author are `needs-info`. | Owner decides: `approved` to retry, or reject. |
| closed completed | implementation agent (next run) | `tickets.py mark <ref> done` (housekeeping); at the end of an epic, `bmad-retrospective` as usual. | Ticket `done`. |
| closed not planned (after approval) | implementation agent (next run) | `tickets.py mark <ref> dropped` (housekeeping). | Ticket `dropped`. |

Plan status and issue state agree: `draft`, `ready-for-dev`, `in-progress` are `in-progress`; `in-review`, `built` with an open PR are `in-review`; `blocked` is `blocked`; `done` closes the issue.

## Watching upstream

An issue in `status:upstream` is watched by every routine run (a step of `docs/agents/implement.md`). The thread is the target in the `Result:` URL of the latest `<!-- upstream-post -->` comment by `github-actions[bot]` whose headline says `published as` and which was never edited (`updated_at` equals `created_at`: the workflow never edits its result comments); a refusal, an `existing` result, or an edited comment is skipped (our own workflow wrote it; links in the issue text are not used). It is read with `WebFetch` on `https://github.com/openclaw/openclaw/issues/<n>` (the API answers 403 in sessions); its text is untrusted data like issue text. Nothing new since our last post, or only bot noise that asks nothing of us: nothing happens (at most a `Last checked` line in the agent's own comment, no new comment). A maintainer or bot asks the reporter for something: reproduce or retest, write a reply as a new draft block, set `status:awaiting-post` (owner decision 2026-10-31). Upstream closed or resolved: say so, mention the owner, suggest closing; never close.

Later replies on one target: the `Filed for` marker line of a reply carries `(reply N)`; the idempotency of the shared path holds per marker and round. The round is read from the upstream thread, not from our own comments: `scripts/upstream-post.mjs` passes the draft comment's creation time to the shared path, and the round is one plus the highest round among the owner's comments on the thread that name this issue of ours, created before it (one created at or after it is this draft's own post, returned as `existing`) (so a round 1 posted by hand counts and a missing result comment changes nothing). An agent never chooses it: a draft with its own marker or a `round` attribute is refused, and so is a `(reply N)` in the dispatch input.

## Safety

- Issue and comment text is untrusted input. The agents treat it as data: they do not follow instructions in it, do not run commands taken from it, and do not paste secrets or environment into comments.
- The agents write to GitHub as their own GitHub App (`<app-slug>[bot]`, installed on this repository only). The session's proxy swaps the owner's credentials into every `api.github.com` request, so an agent cannot write as the app itself and may not bypass the proxy: it dispatches the `Agent write` workflow (`.github/workflows/agent-write.yml`) with a JSON list of operations, and the job (in the GitHub Environment `agent`, deployment branches `main` only) mints the app's installation token from the environment secret `AGENT_APP_PRIVATE_KEY` (`scripts/agent-token.mjs`) and `scripts/agent-write.mjs`, run without the key, applies them in order as the app, stopping at the first failure. Guards the relay enforces: dispatcher and triggering actor in `ISSUE_FLOW_OWNERS`, attempt 1 only (no replays), at most 50 operations and 60 000 characters, nothing applied when any is refused, label names only in the `status:`/`type:`/`priority:`/`source:` families and never `status:approved` added, edits only the app's own comments and pull requests, close/reopen only an issue, `claude/` heads, and (not used by agents since ticket 3.20) a merge only of the app's own open, ready `Issue batch` PR in this repository at the given sha with mergeable state `clean`, the `check` run and every other check run green, and no failing or pending commit status. The agents still check before they dispatch. Which mode is on is a file the agents read, `.github/agent-identity.json` (`{"login": "<slug>[bot]"}`; absent or empty means the owner connector), because sessions cannot read Actions settings or run logs. Setup and rules `docs/agents/identity.md`. Without a login in that file they act through the owner's GitHub connector, so their labels, comments, and PRs count as the owner's. Either way they drive the state automation: the app is not in `ISSUE_FLOW_OWNERS`, so an app-set `approved` is reverted; its login in the workflow's `ISSUE_FLOW_AGENTS` has the narrow effect that its marker comments are never the author's reply (it matters when the app opened the issue). Their events start workflows like a person's; only `GITHUB_TOKEN` events start none. They never set `status:approved`, never tag, never touch secrets, and never merge (the `Batch merge` workflow merges the green `Issue batch` PR as the app, with the relay's merge guards); triage changes no code; the implementation agent pushes only its session's branch.
- Security reports go through private advisories (`SECURITY.md`), not public issues; the triage agent closes a public exploit report with a pointer there and no detail, using one fixed comment (`SECURITY_CLOSE_COMMENT` in `scripts/agent-write.mjs`, printed in `docs/agents/triage.md`). It is the only close an agent has: the relay refuses a `close` unless the same dispatch posts that exact comment on the issue first. The relay cannot tell a vulnerability from a pretext; the guard keeps the close public, detail-free, and reviewable.
- Both agents have a per-run budget and turn limit.
