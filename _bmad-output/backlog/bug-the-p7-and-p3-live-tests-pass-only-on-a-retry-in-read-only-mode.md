---
id: 51
type: bug
title: "The P7 and P3 live tests pass only on a retry: the model declines the stub MCP tool in read-only mode"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# The P7 and P3 live tests pass only on a retry: the model declines the stub MCP tool in read-only mode

## Description

In release dry run 46680316375 (OpenClaw 2026.11.13, cursor-agent 2026.11.11), the P7 MCP proxy test ("reaches the opening target with the opening headers on every turn, and rejects calls between turns") and the P3 streaming test ("delivers deltas over time before the result, and shows each tool call once") passed only on a retry. Their turns call the stub host's `oac_echo` through the MCP proxy. The stub offers no `exec` and the turn has no host shell, so cursor-agent runs in its read-only (ask) mode. There the model sometimes declines an MCP tool it cannot prove is read-only. Its thinking says this, and it happened on 2 of 3 first tries of each test. A default OpenClaw run offers the host's `exec` and runs in acting mode. These tests check the proxy and the stream, not the mode rule.

## Acceptance Criteria

1. **First try**
   **Given** the two tests on cursor-agent 2026.11.11
   **When** they run with `--retry=0`
   **Then** they pass on every try
2. **Not weaker**
   **Given** the two tests
   **When** they run
   **Then** every assertion stays: the same tool call through the proxy, the same headers, targets, deltas and tool rows
3. **Recorded**
   **Given** the ledger
   **When** a reader looks up #129 or #130
   **Then** they find the cause and the test

## Boundaries

- Must not change: the plugin's mode choice, the prompt notes, the assertions of the two tests.

## Notes

- Issue: #129
- Issue: #130
- Follow-up for the owner: a real restricted-profile turn (no `exec`, no mutating tool) runs in the same read-only mode, so the model may decline OpenClaw's MCP tools there too.
