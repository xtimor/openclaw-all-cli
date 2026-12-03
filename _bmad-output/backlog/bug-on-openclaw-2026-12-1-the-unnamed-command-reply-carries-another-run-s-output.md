---
id: 73
type: bug
title: "On OpenClaw 2026.12.1 the #76 unnamed-command reply carries the output of another run of the script"
parent: none
covers: []
after: [72]
assignee: ""
refined: true
hitl: false
risk: medium
severity: P2
---

# On OpenClaw 2026.12.1 the #76 unnamed-command reply carries the output of another run of the script

## Description

Release dry run 47011846605 (round 9, main 82f5c73) found `exec-tool.live.test.ts > #76: a command asked for without naming a tool runs through OpenClaw exec in agent mode` flaky on OpenClaw 2026.12.1: the first try failed with `expected '`out:d90a79fa58709b5c`' to contain '3669a5a8c7cc5e3b'`, the retry passed. Issue #156.

The script draws a fresh runtime secret `$S` on every run, writes it to the marker file, and prints `out:$S`. The reply quoted `out:d90a...` while the marker held `3669...`. So the script ran at least twice in that turn, and the reply quoted a run other than the last one. Either the model ran it twice (and quoted the first), or one model call executed the command twice (a plugin or host double run, for example a forwarded `tools/call` repeated after a stopped call or a reconnect).

## Reproduction

- The #76 row alone on 2026.12.1, a handful of runs with `--retry=0` (owner's Cursor quota: run only this row).

## Cause Hypothesis

Unknown. A double execution per model call would be a plugin or host bug (commands with side effects running twice). A model that runs the script twice and quotes the first output is model behaviour that the test or the prompt must account for.

## Acceptance Criteria

1. **Cause known**
   **Given** the #76 scenario on 2026.12.1
   **When** it is investigated
   **Then** the plan records, with evidence (the turn's tool calls and how many exec runs each made, the reply), why the reply and the marker differed, or, if it does not recur, what the evidence rules out (in particular whether one model call can execute the command twice).
2. **Fixed at the cause**
   **Given** the fix
   **When** the #76 row runs 5 times with `--retry=0`
   **Then** it passes every time; a plugin fault is covered by unit tests on the fake cursor-agent.
3. **Not weaker**
   **Given** the changed files
   **When** a reader compares them with HEAD
   **Then** no assertion is removed, loosened, or skipped.

## Boundaries

- Must not change: the tests' assertions.
- Live runs: only the affected rows, never whole live files.
- Never print or log CURSOR_API_KEY.

## References

- issue — #156 (and #76)
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/47011846605, job "live / live (latest = 2026.12.1)"
- code — test/live/exec-tool.live.test.ts (#76 row), src/core/mcp-proxy.ts, src/core/execute.ts
- docs — docs/agents/implement.md, Regression issues

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28).
- Decision: built, not blocked, although the #76 row was never red here. `docs/agents/implement.md` (Regression issues, item 3) blocks a flaky issue that is not red in up to three runs, but the defect behind the CI failure, the model running the command again in one turn, did reproduce on 82f5c73: in instrumented run 4 the script ran 3 times from 3 model `exec` calls (evidence: `/tmp/claude-0/-home-user/dba011f6-c1a7-56f4-a138-c2dc24c37630/scratchpad/b73-evidence/run4.txt`, and the table above). Only the quote the assertion checks happened to match the last run there. Running a command with side effects more than once harms users, so the observed cause is fixed, as for #136 and #152 (a cause shown by evidence, not a red row), and as the owner accepted regression fixes being built at once (2026-11-28).
