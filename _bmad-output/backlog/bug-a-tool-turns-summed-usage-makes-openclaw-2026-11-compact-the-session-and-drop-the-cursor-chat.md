---
id: 52
type: bug
title: "A tool turn's summed usage makes OpenClaw 2026.11 compact the session and drop the Cursor chat"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: medium
severity: P1
---

# A tool turn's summed usage makes OpenClaw 2026.11 compact the session and drop the Cursor chat

## Description

In release dry run round 4 (run 46723236936, main 5112147, OpenClaw 2026.11.13, cursor-agent 2026.11.11), live history-continuity (b2) failed on all 3 tries. After a tool list change (`tools.deny`), the Gateway log had no `cli session reset: provider=cursor-cli reason=prompt-tools`. It had `cli session history refused across auth boundary: reason=auth-unknown`, and the model fell back to `sessions_history`.

Reproduction (Gateway tier, fake agent, OpenClaw 2026.11.13): a cursor-cli api_key profile, then a turn that calls a tool and reports Cursor's usage for the turn: one sum over all its model requests, reading 120k (input 20k, cache read 100k). Then `tools.deny` changes and a second turn runs. The second turn shows the same log lines as CI: the Gateway compacted the session after turn 1 (`compaction-safeguard ... using degraded summary`), and the compaction dropped the session's Cursor chat binding.

Cause hypothesis: the plugin passes a tool turn's summed usage to the host as the context size the model saw. Each tool call adds a request, and Cursor counts the cached prompt once per request. OpenClaw 2026.11 compacts a CLI session after a turn whose reading passes the session's budget (`cli_budget`). Since PR #131 the Gateway knows `cursor-cli/auto` (window 128k by default, 200k live), so the compaction now succeeds and drops the chat. Before #131 it failed with "Unknown model" and the chat stayed. The cause is in the plugin, so the test expectation stays.

## Acceptance Criteria

1. **Chat kept**
   **Given** OpenClaw 2026.11.13, a profile, and a tool turn whose summed usage passes the compaction budget
   **When** the tool list changes and the next turn runs
   **Then** the host logs the `prompt-tools` reset, the new Cursor chat gets the host's history prompt, and the prompt holds turn 1's fact
2. **Usage counts kept**
   **Given** a turn that called a tool
   **When** its usage reaches the host
   **Then** input, output and cache counts stay as reported, and the host gets no context reading from it
3. **Plain turns unchanged**
   **Given** a turn without a tool call
   **When** its usage reaches the host
   **Then** the reading is kept or withheld exactly as before (issues #40, #97), and a tool turn before it sets no remembered high, so a plain turn below the tool turn's sum is still accepted
4. **Tests**
   **Given** the Gateway regression test for this bug
   **When** it runs on HEAD before the fix
   **Then** it fails, and it passes with the fix; unit tests pin the tool-turn rule
5. **Recorded**
   **Given** the ledger
   **When** a reader looks up #132
   **Then** they find the cause and the tests

## Boundaries

- Must not change: live (b2)'s assertions, the host's compaction, the catalog hook of PR #131, the #46 rule that only a listed row has a 1M window.
- Leave alone: history-continuity (c) (#109) and images-compaction (e) (#122), known upstream bugs.

## Notes

- Issue: #132
- Other valid outcome: if the 2026.11.13 dist showed the host's new behaviour is right for a known model, the parent decides on the test expectation. The evidence points to the plugin instead.
- Assumption: a turn with at least one tool call made at least two model requests, so its usage is always a sum.
- Follow-up for the owner: after a tool turn the Control UI's context tile shows no new reading, as after any withheld turn.
