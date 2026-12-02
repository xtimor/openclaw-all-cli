---
id: 67
type: bug
title: "A stopped exec call tells the model to poll with the process tool even when the turn has none"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# A stopped exec call tells the model to poll with the process tool even when the turn has none

## Description

The live test "stops a foreground command that runs past Cursor's 60 s call limit, instead of leaving it running" (`exec-tool.live.test.ts`) passed only on its third try in release dry run round 6 (run 46855260646, OpenClaw 2026.12.1). The first try failed with "expected '' to match /longer than|stopped|limit|background|…/": the turn ended with an empty reply.

The plugin stops a tool call before Cursor's 60 s limit and sends the model a tool error. The error always says: start a long command in the background and poll it with the process tool. The test denies `process` (`tools.deny`), so that advice cannot be followed. The model then ran the command again and searched for a tool it did not have, until the turn's 240 s timeout ended it with no reply.

## Reproduction

- On main 405597f, OpenClaw 2026.12.1: `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t '#76: a command asked|stops a foreground command'`. The call-limit row was red in 1 of 3 runs: "expected '' to match", 261 s.
- Cursor's chat store of the red runs shows the model loop: `exec` again, `GetDynamicTools`, docs reads, then nothing.
- Unit tier: the stub MCP host offers `exec` without `process`, and a fake agent makes a call that outlives the deadline. The tool error names the process tool.

## Cause Hypothesis

The deadline's tool error is fixed text. It does not look at the turn's tool list, so it gives advice the turn cannot follow when `process` is denied.

## Acceptance Criteria

1. **Advice matches the tools**
   **Given** a turn whose MCP tool list has `exec` but not `process`
   **When** an `exec` call outlives the deadline
   **Then** the tool error says the call was stopped and not to run it again, and it names no process tool, `yieldMs` or polling.
2. **Background advice kept**
   **Given** a turn that offers `exec` and `process`
   **When** a call outlives the deadline
   **Then** the tool error still advises the background and the process tool.
3. **First try**
   **Given** the call-limit live row after the fix
   **When** it runs 3 times with `--retry=0` on OpenClaw 2026.12.1
   **Then** it passes every time.
4. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #150
   **Then** they find the cause and the tests.

## Boundaries

- Must not change: the 55 s deadline, the cancel of the stopped call, the shell note, the live test's assertions.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46855260646, gate result `neededRetries`
- docs — docs/providers/cursor.md, OpenClaw exec

## Notes

- Issue: #150
- Decision: a plugin fix. The plugin knows from the turn's tool list whether `process` is offered, as its shell note already does.
