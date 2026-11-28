---
id: 37
type: bug
title: "On OpenClaw 2026.11, the cursor-cli backend is missing modelProvider"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# On OpenClaw 2026.11, the cursor-cli backend is missing modelProvider

## Description

OpenClaw 2026.11.11 logs `cli backend "cursor-cli" is missing modelProvider; provider-to-runtime binding will be skipped. Set modelProvider to the canonical model provider id to enable this binding.` every time it loads the plugin. It also lists the warning in `plugins inspect` diagnostics. The SDK (2026.10.3 and 2026.11.11) documents `modelProvider` as the "Canonical model provider whose models this CLI backend can execute". The bundled backends set it (`claude-cli` sets `anthropic`, `google-gemini-cli` sets `google`); this plugin did not.

## Cause

Plugin. The backend named no model provider. Cursor runs models of many vendors, all listed as `cursor-cli/<model>`, so the canonical provider of its models is its own id.

## Acceptance Criteria

1. **Given** OpenClaw 2026.11.11 **When** the Gateway loads the plugin and runs a turn **Then** neither its log nor `plugins inspect` shows the warning, and turns work.
2. **Given** OpenClaw 2026.10.3 **When** the Gateway tier runs **Then** it stays green.
3. Tests: a Gateway scenario (red on the old build on 2026.11.11) and a unit test.

## Notes

- This does not change what 2026.11 lists without network to catalog.openclaw.ai (checked: still no models, `remote model catalog refresh failed`).
- No GitHub issue yet.
