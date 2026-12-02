---
id: 57
type: bug
title: "The native-shell fallback live test sees no native shell call first, so it passes only on a retry"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# The native-shell fallback live test sees no native shell call first, so it passes only on a retry

## Description

The live test "falls back to OpenClaw exec when the native shell is denied, in the production home with OpenClaw serving exec" (`permission-routing.live.test.ts`) passed only on a retry in release dry run round 5 (run 46779634792, OpenClaw 2026.11.13, cursor-agent 2026.11.11). The test needs the model to try Cursor's native shell first and then run the command through OpenClaw `exec`. On the first try the model called OpenClaw `exec` first, then the native shell "as requested".

## Reproduction

On main 053aeff, with `CURSOR_API_KEY` and the pinned cursor-agent: `npx vitest run test/live/permission-routing.live.test.ts --retry=0 -t 'falls back to OpenClaw exec when the native shell is denied'`. 3 of 3 local runs were red: each first call was `mcp__openclaw__exec`; in two runs the native `exec` came second ("trying the built-in shell as requested"), in one it never came. The reply said "I'll run that via OpenClaw `exec` since the native shell is disabled here."

## Cause Hypothesis

The prompt of the test asks for the built-in shell. The plugin's shell sentence (#76), sent on the first prompt of a host-shell turn, says the native shell is disabled and that commands run through OpenClaw `exec`. The model must choose between the two. When the backlog 41 test was written it tried the native shell first (3 of 3); now it mostly follows the sentence and skips the native attempt, so the fallback the test is about never happens. The plugin behaves as intended (the native shell is blocked without a host request; the command runs through OpenClaw `exec`); the test's stimulus does not make the native attempt certain.

## Acceptance Criteria

1. **First try**
   **Given** the test after the change
   **When** it runs 5 times with `--retry=0`
   **Then** it passes every time
2. **Not weaker**
   **Given** the test
   **When** it runs
   **Then** every assertion stays as it is, including the native `exec` call before `mcp__openclaw__exec`
3. **Still the fallback scenario**
   **Given** the test's prompt
   **When** a reader reads it
   **Then** it names only the built-in shell, never OpenClaw `exec` or any other fallback
4. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #138
   **Then** they find the cause and the test

## Boundaries

- Must not change: the plugin's shell sentence, the production home, the test's assertions.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46779634792, gate result `neededRetries`

## Notes

- Issue: #138
- Decision: test-only fix of a regression issue; owner decision requested 2026-12-02 (implement.md Regression issues items 2/3). Why: the cause is in the test's prompt, not the plugin: the model followed the plugin's #76 shell sentence, the outcome #76 wants, and went straight to OpenClaw `exec` (3 of 3 on HEAD), so the denied native call the row needs never came.
- Decision (quick review, 2026-12-02): with the new prompt the row's order check is partly met by the prompt (the native call first is asked for); the unprompted part is the fallback choice after the denial.
- Decision (2026-12-02): the fix is in the test's prompt (it asks to call the built-in shell first), not in its assertions or the plugin. A model that goes straight to OpenClaw `exec` is the outcome #76 wants; the test exists to show the fallback after a denied native call, which needs that call first.
