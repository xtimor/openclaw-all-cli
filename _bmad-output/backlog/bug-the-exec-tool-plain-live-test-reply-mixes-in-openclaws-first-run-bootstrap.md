---
id: 56
type: bug
title: "The exec-tool plain live test passes only on a retry: its reply mixes in OpenClaw's first-run bootstrap"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# The exec-tool plain live test passes only on a retry: its reply mixes in OpenClaw's first-run bootstrap

## Description

The live test "runs a command through OpenClaw exec in the workspace, while Cursor's home still denies Shell" (`exec-tool.live.test.ts`) passed only on a retry in release dry run round 5 (run 46779634792, OpenClaw 2026.11.13). The first try failed with "expected 'Running the requested command first (…' to contain 'a15bc838f6dd052a'": the command ran (the marker existed), but the reply did not quote its output.

## Reproduction

`npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'` on main 053aeff, OpenClaw 2026.11.13, cursor-agent 2026.11.11. 6 of 6 local runs passed, but the replies in the Gateway's transcript show the cause: 5 of 6 talk about OpenClaw's first-run bootstrap ("Running the requested command first; bootstrap can wait until after that result.", "... then handling bootstrap.", one ending "I'm your new assistant here. What would you like to call me?"), and two dropped the script's `out:` prefix.

## Cause Hypothesis

The test runs in the main agent's workspace, which holds OpenClaw's BOOTSTRAP.md (the first-run onboarding, in the system prompt until the file is gone). The model treats the turn as the first conversation and mixes the onboarding into the reply, so it may restate the output instead of quoting it. The CI reply starts with the same words. Not a plugin defect: the command runs through OpenClaw `exec` as the test requires.

## Acceptance Criteria

1. **First try**
   **Given** the test after the change
   **When** it runs 5 times with `--retry=0`
   **Then** it passes every time
2. **No bootstrap**
   **Given** the file's turns
   **When** they run
   **Then** the main agent's workspace has no BOOTSTRAP.md, and the shared state's workspace and config are as before the file afterwards
3. **Not weaker**
   **Given** the test
   **When** it runs
   **Then** every assertion stays: the output's secret and the workspace in the reply, `mcp__openclaw__exec` called, the home's permissions unchanged
4. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #137
   **Then** they find the cause and the test

## Boundaries

- Must not change: the plugin, the test's assertions, other live files' workspace (the #38/#44 latency test measures the main agent with its bootstrap).
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46779634792, gate result `neededRetries`

## Notes

- Issue: #137
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the test's setup, not the plugin: the file ran in the shared workspace whose BOOTSTRAP.md put OpenClaw's onboarding into the system prompt (5 of 6 HEAD replies talk about it; the CI reply starts with the same words), while the command itself ran through OpenClaw `exec` as the row requires.
- Decision (quick review, 2026-12-02): the file's workspace is seeded with OpenClaw's instruction files and made a git repository, as OpenClaw does for a new workspace, and every turn checks it holds no BOOTSTRAP.md.
- Open question: the CI reply itself is not readable (artifacts are on a blocked host); the cause rests on its first words and the local transcripts.
