---
id: 47
type: bug
title: "A failed live try leaves its Gateway running, and every later agent --local turn is refused"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P1
---

# A failed live try leaves its Gateway running, and every later agent --local turn is refused

## Description

In release dry run 46632584605 (live tier on OpenClaw 2026.11.13), `images-compaction.live.test.ts` (e) failed in its first try at `sessions compact` (a host bug, see Notes). The test kept its Gateway and its mock API server in file-level variables and stopped them only in `afterAll`; the retry started a new Gateway on the same port and a new mock, so the first Gateway was never stopped. On OpenClaw 2026.11 a running Gateway owns the state root: from that moment every `openclaw agent --local` of the run failed with "Cannot admit agent --local" (it requires exclusive offline state ownership), and every later Gateway start failed with "The isolated Gateway did not answer" (a second Gateway on the same state exits 78, "Another gateway (pid N) already owns this state directory", while the leaked one answered the health probes of other ports' tests only by chance). That reds about 20 tests in 12 files that have nothing to do with compaction (walking-skeleton, capability-check, errors, mcp-proxy, ask-mode-write, model-catalog, provider-status, structured-output, P3, P10-P12, P16).

## Acceptance Criteria

1. **A try stops what it started**
   **Given** a live test that starts a Gateway or a mock API server and fails
   **When** Vitest retries it
   **Then** the failed try's Gateway and mock are stopped before the retry starts new ones
2. **Nothing outlives its file**
   **Given** a live file that leaves a Gateway or mock running (a failed hook, a test that forgot)
   **When** the file ends
   **Then** the harness stops it and names it on stderr, and a test worker that exits kills what is left
3. **A Gateway start cannot pass on someone else's answer**
   **Given** `startGateway(port)`
   **When** the port is already in use, or the new Gateway exits before it answers
   **Then** it throws with that reason instead of returning a Gateway that is not running
4. **No inherited stderr**
   **Given** the mock API server
   **When** a test starts it
   **Then** its stderr is piped and copied, never inherited from the test worker

## Boundaries

- Test harness and live tests only; no plugin code, no assertion weakened.
- images-compaction (e) itself stays red on 2026.11.x: its failure is the host's (Notes).

## References

- run — release dry run 46632584605, job `live / live (latest = 2026.11.13)`
- harness — test/live/harness.ts

## Notes

- images-compaction (e) on 2026.11.10 and 2026.11.13: `sessions compact` fails with `Agent harness runtime "cursor-cli" is unavailable (reason=owner-plugin-not-activatable)` (`ensureSelectedAgentHarnessPlugin` with the session's bound runtime `cursor-cli` and the compaction provider `mockapi`); 2026.10.3 passed. Host bug: an upstream issue and a ledger entry are the owner's call.
