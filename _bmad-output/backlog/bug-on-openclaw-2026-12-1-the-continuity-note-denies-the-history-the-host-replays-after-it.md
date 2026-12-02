---
id: 69
type: bug
title: "On OpenClaw 2026.12.1 the continuity note says earlier turns are missing, right before the history the host replays"
parent: none
covers: []
after: [66]
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# On OpenClaw 2026.12.1 the continuity note says earlier turns are missing, right before the history the host replays

## Description

The plugin puts a continuity note in front of the first prompt of every fresh Cursor chat that has OpenClaw's tools. The note says that turns answered by other models, before the chat started or between its turns, are not in the model's context. On OpenClaw 2026.12.1 the host replays its transcript into a fresh chat (backlog 66), so its history prompt follows the note with exactly those earlier turns. The prompt contradicts itself.

## Reproduction

- Gateway tier, fake cursor-agent, OpenClaw 2026.12.1: an API turn, then a `cursor-cli` turn. The fake's first prompt holds the note ("... before this chat started or between your turns, are not in your context.") and, after it, the host's history prompt with the API turn.
- Unit tier: a backend built with `hostVersion` 2026.12.1 sends the same note as on 2026.11.

## Cause Hypothesis

The note's text is fixed. It was written when no OpenClaw version copied history across a model switch. The plugin already reads the host version at registration (`api.runtime.version`, used for `modelProvider`), but the note does not use it.

## Acceptance Criteria

1. **Note per version**
   **Given** a fresh chat on OpenClaw 2026.12.1 or later
   **When** its first prompt is sent
   **Then** the note does not say that turns answered before the chat started are missing. It still says that turns other models answer between the chat's turns are not in its context, and still points to `sessions_history`.
2. **Older hosts unchanged**
   **Given** OpenClaw 2026.10.x, 2026.11.x, or an unknown version
   **When** a fresh chat's first prompt is sent
   **Then** the note is the same as before.
3. **Tests**
   **Given** a unit test over the host versions
   **When** it runs on HEAD
   **Then** it is red for 2026.12.1, and green after the change. The Gateway scenario and the live check that read the note follow the version.
4. **Recorded**
   **Given** the CHANGELOG and docs
   **When** a user reads them
   **Then** they say what the note says on each version.

## Boundaries

- Must not change: when the note is sent (first prompt of a fresh chat with the MCP proxy), the other prompt notes.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — _bmad-output/backlog/bug-on-openclaw-2026-12-1-five-live-checks-expect-the-host-to-refuse-history-across-a-model-switch.md, Notes
- docs — docs/providers/cursor.md, chat continuity across a model switch

## Notes

- Follow-up to #144 and #146 (backlog 66's open question). No issue of its own, so no `Fixes`.
- Decision (quick review of backlog 66, 2026-12-02): make the note true per host version, with the version detection the plugin already uses for `OWN_MODEL_PROVIDER_FROM`; keep 2026.10.x and 2026.11.x unchanged.
- Decision (quick review of this ticket, 2026-12-02): the new note needs the 2026.12.1 release. A 2026.12.1 prerelease keeps the older note (nothing shows it replays history); a 2026.12.2 prerelease gets the new one.
