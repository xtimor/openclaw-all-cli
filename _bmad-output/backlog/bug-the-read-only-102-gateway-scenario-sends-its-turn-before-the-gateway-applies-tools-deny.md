---
id: 55
type: bug
title: "The read-only #102 Gateway scenario sends its turn before the Gateway applies tools.deny"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# The read-only #102 Gateway scenario sends its turn before the Gateway applies tools.deny

## Description

In release dry run round 5 (run 46779634792, main 053aeff), the Gateway tier on OpenClaw 2026.10.3 was red on one scenario: "#102: a turn without `exec` and without any tool that changes files gets no note and stays in mode `ask`". It expected `mode:ask` and got `mode:agent`. The same scenario passed on 2026.10.34 and 2026.11.13, and on 2026.10.3 in round 4 and in every local run.

## Reproduction

`scripts/regression.sh gateway --openclaw 2026.10.3` on main 053aeff. In CI the scenario was red once; locally it was green (full tier and the file alone). The scenario patches the session to exec host `node`, writes `tools.deny` with every tool that changes files through `openclaw config set`, and sends the turn at once.

## Cause Hypothesis

A race in the scenario, not a plugin or host defect. The Gateway applies a `tools.*` change on its own: its file watcher sees the write and a hot reload runs after a 300 ms debounce. Measured locally on 2026.10.3: "config hot reload applied (tools.deny)" came about 0.3 s after `config set` returned (2 s after the file changed). The scenario waits for nothing. In CI the whole turn ended 0.6 s after `chat.send`; locally the turn reached the CLI 1.4-2.8 s after it. A turn that starts before the reload gets the old tool list, which holds OpenClaw's `file_write`, so the plugin opens the process in mode `agent`, as #102 requires for such a list. The reply was exactly that. 2026.10.3 does not give this turn `exec` or a writer once the deny is applied: with the deny applied the turn ran in `ask` (local runs).

## Acceptance Criteria

1. **The turn waits for the deny**
   **Given** the scenario
   **When** it writes `tools.deny`
   **Then** it sends the turn only after the Gateway's `tools.effective` for the session lists no tool that changes files, and it fails with the listed tools if that never happens
2. **The wait is meaningful**
   **Given** the session before the deny
   **When** the scenario reads `tools.effective`
   **Then** it lists at least one tool that changes files
3. **Not weaker**
   **Given** the scenario
   **When** it runs
   **Then** it still requires `mode:ask` and no not-read-only note
4. **Green on every tier version**
   **Given** `scripts/regression.sh gateway --openclaw <v>` for 2026.10.3, 2026.10.34 and 2026.11.13
   **When** it runs
   **Then** it passes
5. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #136
   **Then** they find the cause and the test

## Boundaries

- Must not change: the plugin, the scenario's expected mode, its note check.
- The state the tier shares stays as it was: the deny is unset at the end, and the scenario waits until the Gateway offers the tools again.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46779634792, job "gateway (min = 2026.10.3)"

## Notes

- Issue: #136
- Decision (2026-12-02): the issue's note that the scenario was skipped in round 4 does not hold: the round 4 job log shows it passed (✓, 14.3 s); the sibling `tools.fs.workspaceOnly` scenario is the one skipped on 2026.10.3 (version gate below 2026.10.9). The scenario has no skip, and PR #131/#135 did not touch it.
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the scenario, not the plugin: it sent its turn before the Gateway applied `tools.deny` (0.29 s reload delay on 2026.10.3, CI turn over in 0.6 s), and the plugin picked the right mode for the tool list that turn got.
- Decision (quick review, 2026-12-02): the other scenarios that change `tools.*` wait for the Gateway too (the `tools.fs.workspaceOnly` sibling, history-prompt's `tools.deny`), and a cleanup that cannot restore the Gateway fails.
- Open question: the red did not reproduce locally (the local turn is slower than CI's); the fix rests on the measured reload delay and the CI timing.
