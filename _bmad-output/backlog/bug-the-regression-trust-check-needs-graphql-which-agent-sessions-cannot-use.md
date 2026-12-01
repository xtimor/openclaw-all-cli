---
id: 43
type: bug
title: "The regression trust check needs GraphQL, which agent sessions cannot use"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# The regression trust check needs GraphQL, which agent sessions cannot use

## Description

The owner's rule (2026-11-28) is that a regression run's finding goes straight to work: no triage, no approval. The trust check of `docs/agents/implement.md` "Regression issues" item 1 reads the issue's `lastEditedAt` through `gh api graphql`, and its item 1.5 requires it `null`. Agent sessions refuse GitHub GraphQL ("GitHub GraphQL is not available from Claude Code sessions"), so no regression issue can ever be trusted: issues #116 to #119, opened by the `issues` job of release run 46260369274 (`source:regression`, `regression:release`, `status:todo`), were triaged as ordinary issues and now wait for the owner's approval; the triage comment on #116 names this refusal.

The rework rule has the same flaw: an owner comment edited before the `status:rework` click counts only when GraphQL names an owner as its last `editor`, so in a session every edited owner comment silently becomes data.

## Acceptance Criteria

1. **The trust check is REST-only**
   **Given** `docs/agents/implement.md` "Regression issues" item 1
   **When** an agent runs the trust check
   **Then** every read it names is `gh api` REST, there is no `lastEditedAt` item, and a Decision in the plan says what stands in for it and why
   **And** items 1.1 to 1.4 (author and label actor, first line, the run binding, no later stop) are unchanged
2. **Rework edits are judged by REST times**
   **Given** an owner comment in a rework round whose `updated_at` differs from its `created_at`
   **When** the agent reads the instructions
   **Then** it counts only when its `updated_at` is before the `created_at` of the latest own-click `labeled status:rework` event; an edit at or after the click is data, and the agent says so instead of dropping it silently
3. **No agent instruction needs GraphQL**
   **Given** `docs/agents/*.md` and `docs/release.md`
   **When** they are read
   **Then** none asks for `gh api graphql` or a `gh` command that uses GraphQL (`gh pr`, `gh issue`, `gh repo view`, `gh search`, `gh release list|view`, `gh label list`), except as a prohibition; `docs/agents/identity.md` says GraphQL is refused in sessions; scripts that run in GitHub Actions with their own token keep their GraphQL calls
4. **Pinned**
   **Given** `test/agent-flow-docs.test.ts`
   **When** `npm test` runs
   **Then** it pins the REST-only trust check, the REST-only rework rule, and the absence of GraphQL instructions in the agent docs

## Boundaries

- Docs, tests and records only; no script or workflow change.
- The trust check's other items, the reproduction, the ledger entry, and `Batch merge` stay as they are.
- `docs/agents/triage.md` keeps pointing at implement.md item 1 for the check.
- Issues #116 to #119 are not relabelled here: that is the owner's or coordinator's call.

## References

- regression findings plan — _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-regression-findings-go-straight-to-work-plan.md (ticket 11)
- rework — MEMORY.md, "`status:rework` (ticket 3.28)"
- doc — docs/agents/implement.md, "Rework" item 2 and "Regression issues" item 1; docs/agents/identity.md, "For the agents" item 4; docs/issues.md

## Notes

- Evidence: release run 46260369274 (`issues` job) opened #116 to #119; the triage comment on #116 says the `lastEditedAt` check of item 1.5 could not run because GraphQL is refused in the session.
