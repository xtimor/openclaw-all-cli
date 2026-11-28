---
id: 35
type: story
title: "Live checks follow the OpenClaw 2026.11 host changes"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
---

# Live checks follow the OpenClaw 2026.11 host changes

## Description

The first full live regression run (epic-regression-gate ticket 4.5) on OpenClaw 2026.11.11 found red checks whose cause is a host change, not a plugin bug. The plugin does not counter these changes. Each check is adapted to a signal both versions give, or is gated by version where the host's behavior differs. No check proves less than before, and each host change is documented.

- `operations`: "locks the model listing's process" (`expected 1 to be +0`) and "stops a hung model listing" (`expected false to be true`). On 2026.11, `models.list` fails with a retryable UNAVAILABLE while the Gateway starts. Without network to catalog.openclaw.ai, the Gateway runs no provider catalog and never starts the plugin's listing.
- `skills-system-prompt` (e): a second Cursor chat after a tool list change. On 2026.11, OpenClaw drops the CLI session binding when the prompt's tool names change (`cli session reset: provider=cursor-cli reason=prompt-tools`). 2026.10.3 reused the session with drift.
- `history-continuity` (a) to (d) and `session-resume`: 2026.11 no longer logs `cli exec: ... useResume ... historyPrompt=`.

## Acceptance Criteria

1. **Model listing**
   **Given** 2026.11 and a Gateway that is still starting
   **When** `models.list` answers with a retryable UNAVAILABLE
   **Then** the check calls it again, for up to a minute. It skips, giving the reason, when the Gateway lists no `cursor-cli` model within 90 s (the precedent condition from model-catalog). 2026.10.x never skips.
2. **Tool list change**
   **Given** 2026.11
   **When** the tool list changes between turns
   **Then** the check expects OpenClaw's `prompt-tools` reset and a new chat that gets the new block. On 2026.10.x it still expects the same chat. The block assertions are unchanged.
3. **History and resume**
   **Given** either version
   **When** the history and resume checks run
   **Then** they read the Cursor chat store: which chats were opened, which prompt text each holds, and whether a history prompt was sent. The `cli exec` log assertions stay for 2026.10.x only.
4. **Retries**
   **Given** a Vitest retry of a live check
   **When** it reruns
   **Then** it uses a session of its own.

## Boundaries

- No plugin code. No assertion is weakened.
- `docs/providers/cursor.md` and MEMORY record each host change.

## References

- backlog bug 34 (the same live run)
- plan: _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-live-tier-in-github-actions-with-the-real-cursor-agent-plan.md (Verification)
