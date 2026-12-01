---
id: 48
type: bug
title: "The live job hangs after its tests, and the gate sees no result"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P1
---

# The live job hangs after its tests, and the gate sees no result

## Description

In release dry run 46632584605 the live tier's Vitest printed its summary and "JSON report written" and then did not exit for 29 minutes, until the job's `timeout-minutes: 120` cancelled it. A cancelled job writes no result file and uploads no failure logs, so the release gate saw no live result at all and the logs that would show the hang were lost. Vitest 5's forks pool waits for each worker's stdout and stderr to flush before it closes; a mock API server a failed test left running (spawned with the worker's stderr inherited, backlog 47) held that stream open, so the pool never closed ("[vitest-pool]: Timeout terminating forks worker").

## Acceptance Criteria

1. **The tests are bounded**
   **Given** the live tier
   **When** Vitest has not exited a grace time after the run ended, or still runs at the tier's time budget
   **Then** it is stopped with every process it started, and the tier's result is failed with that reason
2. **Nothing a run started outlives it**
   **Given** a live run that exited by itself
   **When** it ends
   **Then** every process tagged with that run (a Gateway in its own process group too) is stopped
3. **The job always writes its result**
   **Given** the `live` job of `regression.yml`
   **When** it runs
   **Then** its `timeout-minutes` lies above the tests' budget plus setup and the steps after the tier, and its failure logs are uploaded also when it is cancelled
4. **Pinned**
   **Given** `test/live-tier.test.ts`
   **When** `npm test` runs
   **Then** the watchdog's exit codes, both stop reasons, the leftover sweep and the result writer's `--stopped` are tested

## Boundaries

- The turn cap and the key handling stay unchanged.
- `scripts/regression.sh live` keeps its interface; two optional environment variables only.

## References

- run — release dry run 46632584605
- docs — docs/release.md "Live, by hand only", docs/setup.md "Develop"
