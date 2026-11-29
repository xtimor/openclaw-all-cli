---
id: 36
type: bug
title: "A lost Cursor chat fails until /reset instead of being reseeded from OpenClaw's history"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: medium
severity: P2
---

# A lost Cursor chat fails until /reset instead of being reseeded from OpenClaw's history

## Description

The user has a Cursor API-key profile. Their chat's native Cursor session is lost while no process holds it: the chat folder in the agent's Cursor home is deleted, the home is restored from a backup, or Cursor dropped it. On their next message, OpenClaw should start a fresh Cursor chat with its own history prompt, which is what `reseedFromRawTranscriptWhenUncompacted` is declared for (P15). Instead, that turn and every later one fail with `CLI session not found` until `/reset`. Found by the review of the live history check (history-continuity (c)), which only printed the outcome and never asserted it.

## Reproduction

1. OpenClaw 2026.10.3 or 2026.11.11, a `cursor-cli` api_key profile, a turn through the Gateway with `--session-key`.
2. Stop the Gateway, delete `<agentDir>/openclaw-all-cli/cursor-cli/acp-sessions/<chat id>`, start the Gateway.
3. The next turn fails (`cli terminal failure`, `CLI session not found`), and so does the one after. Expected: the next turn answers from OpenClaw's history, and the chat goes on.

## Cause

There are two halves, and both block the retry:

- **Plugin:** the resume reached `session/load` after the run had registered its live session with the host. The failed load closed the handle, and the host revoked the run's MCP grant. The host's fresh retry (the same run, with its history prompt) then failed with `CLI MCP client grant is no longer valid for this Gateway runtime`.
- **Host (OpenClaw 2026.10.3 and 2026.11.11):** `onBeforeFreshCliSessionRetry` clears the binding through `clearCliSessionInStore`. That function compares the stored entry with the copy of the session entry read at turn start, and the copy's `activeWriterRunId` is an older run's. So the patch is refused, the retry never runs, and the binding stays, so every later turn fails the same way.

## Acceptance Criteria

1. **Plugin half**
   **Given** a resume of a chat whose folder is missing from an existing Cursor chat store
   **When** the turn starts
   **Then** it fails as `session_expired` with no ACP process and no `session/load` (only the `cursor-agent --version` check may run first), and before it registers with the host, so the run's MCP grant stays usable
2. **Outcome**
   **Given** the reproduction
   **When** the next turn runs
   **Then** it answers from the host's history prompt, and later turns work without `/reset` (needs the host fix as well)
3. **Tests:** a Gateway scenario (red before, green after) and unit tests for the plugin half. The live check (c) asserts the outcome.

## Boundaries

- The plugin never starts a fresh chat behind the host's back (P5, `freshSessionRecovery: "invalidated-only"`).

## Notes

- Issue: #109
- A draft for the upstream OpenClaw issue is in the plan's Implementation Notes. Until OpenClaw fixes its half, criterion 2 is not met; how to carry the red live check (c) is the owner's decision.
