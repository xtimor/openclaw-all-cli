---
id: 68
type: bug
title: "The exec-tool plain live test passes only on a retry: the reply retells the command's output instead of quoting it"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# The exec-tool plain live test passes only on a retry: the reply retells the command's output instead of quoting it

## Description

The live test "runs a command through OpenClaw exec in the workspace, while Cursor's home still denies Shell" (`exec-tool.live.test.ts`) passed only on a retry in release dry run round 6 (run 46855260646, OpenClaw 2026.12.1). The first try's reply held the workspace path but not the script's secret value. The model said it polled a handle and ran the script again, and then it did not quote the output. The command ran through OpenClaw `exec` as the test requires.

## Reproduction

- On main 405597f, OpenClaw 2026.12.1: `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'`. It was red in 1 of 3 runs: the reply lacked the secret value.
- A probe with the row's prompt ("Then reply with what the command printed.") over 8 turns: all 8 had the value and the path, but 7 of 8 dropped the script's `out:` label. The model restates the output rather than quoting it.

## Cause Hypothesis

The row's prompt asks for "what the command printed", which a model may retell in its own words. On 2026.12.1 Auto picks a model that reformats tool output, and the host's system prompt has new lines on quiet tool use and on not repeating values. Not a plugin defect: the tool result the plugin relays holds the full output.

## Acceptance Criteria

1. **First try**
   **Given** the row after the change
   **When** it runs 3 times with `--retry=0` on OpenClaw 2026.12.1
   **Then** it passes every time.
2. **Not weaker**
   **Given** the row
   **When** it runs
   **Then** every assertion stays: the secret and the workspace in the reply, `mcp__openclaw__exec` called, the home's permissions unchanged.
3. **Same scenario**
   **Given** the row's prompt
   **When** a reader reads it
   **Then** it still names OpenClaw `exec` and the script, and asks only that the output be quoted exactly.
4. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #149
   **Then** they find the cause and the test.

## Boundaries

- Must not change: the plugin, the row's assertions, the other rows' prompts.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46855260646, gate result `neededRetries`

## Notes

- Issue: #149
- Decision: test-only fix of a regression issue: an owner decision under implement.md Regression issues item 3, as for #138. Why: the reply is model wording. The relayed tool result is complete.
- Open question: the CI failure also shows a backgrounded run and a second run. The new prompt targets the retelling, and the local evidence is small (8 probe turns per prompt).
- Found while verifying: a main agent entry left by another live file pins the shared workspace on OpenClaw 2026.12.1, so this row also failed on the workspace check. Backlog 70 fixes that.
