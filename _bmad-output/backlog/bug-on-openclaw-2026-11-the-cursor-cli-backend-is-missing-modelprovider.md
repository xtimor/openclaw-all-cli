---
id: 37
type: bug
title: "OpenClaw 2026.10.9 and later warn that the cursor-cli backend is missing modelProvider"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# OpenClaw 2026.10.9 and later warn that the cursor-cli backend is missing modelProvider

## Description

OpenClaw warns `cli backend "cursor-cli" is missing modelProvider; provider-to-runtime binding will be skipped. Set modelProvider to the canonical model provider id to enable this binding.` when it loads the plugin. From 2026.10.9 on the warning is in `plugins inspect openclaw-all-cli --runtime` and `plugins doctor` (recorded for #51, upstream openclaw/openclaw#172969; 2026.10.34 has the same check); on 2026.11.10 and 2026.11.11 the Gateway also logs it at every load. 2026.10.3 has no such check. The SDK (2026.10.3 and 2026.11.11) documents `modelProvider` as the "Canonical model provider whose models this CLI backend can execute". The bundled backends set it (`claude-cli` sets `anthropic`, `google-gemini-cli` sets `google`); this plugin did not.

## Cause

Plugin. The backend named no model provider. Cursor runs models of many vendors, all listed as `cursor-cli/<model>`, so the canonical provider of its models is its own id. But the field also gives the host a binding `cursor-cli:cursor-cli`, and OpenClaw before 2026.11.5 (probed on 2026.10.3, 2026.10.34, 2026.11.1, 2026.11.3 and 2026.11.4) then counts `cursor-cli` as a CLI runtime alias and hides its models from the `openclaw configure` model picker. 2026.11.5 and later (probed on 2026.11.5-beta.1, 2026.11.5, 2026.11.6, 2026.11.9 and 2026.11.11) leave such a self binding out.

## Acceptance Criteria

1. **Given** OpenClaw 2026.11.11 **When** the Gateway loads the plugin and runs a turn **Then** neither its log nor `plugins inspect --runtime` shows the warning, turns work, and a chat's next turn stays in its Cursor chat.
2. **Given** OpenClaw before 2026.11.5 (2026.10.3, 2026.10.34, 2026.11.1 to 2026.11.4) **When** the plugin registers its backend **Then** it sets no `modelProvider`, and the host's model picker shows the `cursor-cli` models.
3. **Given** OpenClaw 2026.10.3 **When** the Gateway tier runs **Then** it stays green.
4. Tests: a Gateway scenario (red on the old build on 2026.11.11), unit tests, and a host contract test of the model picker.

## Notes

- This does not change what 2026.11 lists without network to catalog.openclaw.ai (checked: still no models, `remote model catalog refresh failed`).
- Issue: #110 (follow-up to #51)
- OpenClaw 2026.10.9 to 2026.11.4 keep showing the warning: the binding it says is skipped is the one that would hide the models there.
