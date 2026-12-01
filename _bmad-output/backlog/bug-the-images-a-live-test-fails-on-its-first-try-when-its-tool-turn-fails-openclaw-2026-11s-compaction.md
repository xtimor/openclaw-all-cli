---
id: 53
type: bug
title: "The images (a) live test fails on its first try when its tool turn fails OpenClaw 2026.11's compaction"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: medium
severity: P1
---

# The images (a) live test fails on its first try when its tool turn fails OpenClaw 2026.11's compaction

## Description

In release dry run round 4 (run 46723236936, OpenClaw 2026.11.13, cursor-agent 2026.11.11), images-compaction (a) "reads a word from an image without a native file read" passed only on a retry.

Reproduction on HEAD (live, `--retry=0`): 1 of 4 runs failed. The control turn (`agent --local`, no image, the model reads files to look for the word) ended with status 1: `CLI transcript compaction failed for cursor-cli/auto: Unknown model: cursor-cli/auto`. The Gateway-less log had `[compaction-diag] ... trigger=cli_budget ... outcome=failed reason=compaction_model_unresolved`.

Cause hypothesis: the same as backlog 52 (#132). The tool-heavy turn's summed usage passed the 200k context the host keeps for a `--local` session of `cursor-cli/auto`. The host then compacted after the turn. The compaction cannot resolve the model in an embedded run, and with a reading above the window the host fails the turn. Every single request of that turn was far below 200k.

## Acceptance Criteria

1. **Turn passes**
   **Given** OpenClaw 2026.10.3 or 2026.11.13 and an `agent --local` tool turn whose summed usage passes the session's context window
   **When** the turn ends
   **Then** it exits 0 with its reply, and no compaction failure is reported
2. **First try**
   **Given** live images (a) on the fixed plugin
   **When** it runs 5 times with `--retry=0`
   **Then** it passes on every run
3. **Not weaker**
   **Given** images (a)
   **When** it runs
   **Then** every assertion stays: the control turn, the word only from the image, no native read
4. **Tests**
   **Given** the regression test for this bug
   **When** it runs on HEAD before the fix
   **Then** it fails, and it passes with the fix
5. **Recorded**
   **Given** the ledger
   **When** a reader looks up #133
   **Then** they find the cause and the tests

## Boundaries

- Must not change: the assertions of images (a), the host's compaction.
- Leave alone: images-compaction (e) (#122).

## Notes

- Issue: #133
- The fix is backlog 52's plugin change; this ticket adds the `--local` regression test and the live evidence.
- Found in review: the pre-fix `--local` tool turn fails the same way on OpenClaw 2026.10.3 ("Unknown model"), so the test runs on every version.
