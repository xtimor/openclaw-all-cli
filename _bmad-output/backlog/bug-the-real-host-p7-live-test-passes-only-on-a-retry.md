---
id: 54
type: bug
title: "The real-host P7 live test passes only on a retry"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# The real-host P7 live test passes only on a retry

## Description

In release dry run round 4 (run 46723236936, OpenClaw 2026.11.13, cursor-agent 2026.11.11), P7 "answers from an OpenClaw tool call in two turns of one session" passed only on a retry. The test runs two `agent --local` turns of one session that each call an OpenClaw tool.

The CI log has no error for the first try: Vitest prints no error of a try that a retry fixed, and the run's artifacts could not be read here. The timing shows that the first try failed fast. On HEAD the test passed 7 of 7 local runs, with turns summing about 41k tokens.

Cause hypothesis (not proven): the same as backlog 53. A tool turn's summed usage passed the 200k context of a `--local` session, and the failed `cli_budget` compaction failed the turn. A CI turn sums more when the model makes more tool calls or reads more.

## Acceptance Criteria

1. **First try**
   **Given** the test on the fixed plugin
   **When** it runs 5 times with `--retry=0`
   **Then** it passes on every run
2. **Not weaker**
   **Given** the test
   **When** it runs
   **Then** every assertion stays
3. **Cause visible next time**
   **Given** a live test that passes on a retry
   **When** the live tier writes its result
   **Then** the result's `neededRetries` entry and the tries file name the first try's error, with the key replaced
4. **Recorded**
   **Given** the ledger
   **When** a reader looks up #134
   **Then** they find the suspected cause and the tests

## Boundaries

- Must not change: the test's assertions, the meaning of the tries file's other fields, the live tier's retry count.
- Never print or log CURSOR_API_KEY.

## Notes

- Issue: #134
- Open question: the first try's error in CI. The reporter change makes the next run show it.
