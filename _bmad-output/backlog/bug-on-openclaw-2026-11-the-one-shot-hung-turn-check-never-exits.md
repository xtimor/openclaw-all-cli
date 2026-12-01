---
id: 49
type: bug
title: "On OpenClaw 2026.11 the one-shot hung-turn check never exits"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.11 the one-shot hung-turn check never exits

## Description

`operations.live.test.ts` "ends a hung turn with the host timeout and leaves no process (fake agent, --timeout 10)" runs one `openclaw agent --local --timeout 10` turn against the fake agent's `[[hang]]`. On OpenClaw 2026.11.10 and 2026.11.13 the host's CLI watchdog ends the hung turn and then answers the timeout with a follow-up turn in the same session (an "[OpenClaw exec completion]" system event). The one-shot process waits for that turn ("Waiting for 1 background task to finish") and never closes its CLI live session, so `openclaw agent --local` does not exit and the test fails on its time bound. 2026.10.3 has no follow-up turn and passes.

## Acceptance Criteria

1. **The check follows the host**
   **Given** OpenClaw 2026.11 or later
   **When** the hung-turn check runs
   **Then** it runs the turn through an isolated Gateway, requires the host timeout in the output (client or Gateway log), requires the hung turn's own process gone within 20 s, and no process of the fake left after the Gateway stops
2. **2026.10 unchanged**
   **Given** OpenClaw 2026.10
   **When** the check runs
   **Then** it runs the one-shot `--local` turn as before
3. **A retry is its own**
   **Given** a retry of the check
   **When** it runs
   **Then** it uses its own marker, fake log and session id

## Boundaries

- Live test only; no plugin code; the time bound and the process checks are not loosened.

## References

- test — test/live/operations.live.test.ts
- host — `enqueueSessionEventForHost` in the CLI runner (2026.11.x)
