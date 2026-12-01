---
id: 46
type: bug
title: "The bug 37 scenario requires no missing-modelProvider warning on OpenClaw 2026.10.x, where the owner keeps it"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# The bug 37 scenario requires no missing-modelProvider warning on OpenClaw 2026.10.x, where the owner keeps it

## Description

Release dry run 46260369274 found the bug 37 scenario (`test/regression/gateway/backend-registration.regression.test.ts`) red on OpenClaw 2026.10.34 (`extended-stable`): the Gateway log and `plugins inspect --runtime` warn `cli backend "cursor-cli" is missing modelProvider`. 2026.10.34 has the check but not 2026.11.5's self-binding filter, so setting `modelProvider` there would hide the `cursor-cli` models from the `openclaw configure` model picker (bug 37). No plugin setting clears both. Owner decision (2026-12-01, decision card): keep the warning on 2026.10.x and leave `modelProvider` out there. The scenario must pin that per version instead of failing or skipping.

## Acceptance Criteria

1. **From `OWN_MODEL_PROVIDER_FROM` on, unchanged**
   **Given** a host at or above `OWN_MODEL_PROVIDER_FROM` (decided with `namesOwnModelProvider`, no second version literal)
   **When** the scenario runs
   **Then** the Gateway log and `plugins inspect --runtime` show no missing-modelProvider warning
2. **Below it, the opposite, precisely**
   **Given** a host below `OWN_MODEL_PROVIDER_FROM`
   **When** the scenario runs
   **Then** where the host's code has the check, `plugins inspect --runtime` reports the warning, for `cursor-cli` only; where it has none (2026.10.3), nothing warns
3. **Every version**
   **Given** any host
   **When** the scenario runs
   **Then** the host's own model picker predicate shows `cursor-cli` with the backend the installed (packed) plugin registers for that host, and a chat's second turn stays in its chat, as before
4. **Recorded**
   **Given** the ledger, `MEMORY.md` and this ticket's plan (test-only, so no CHANGELOG line)
   **When** a reader looks up the warning on 2026.10.x
   **Then** they find the owner decision and #118

## Boundaries

- Must not change: plugin code, `OWN_MODEL_PROVIDER_FROM`, the AD-10 guard tests in `test/backend.test.ts`.

## Notes

- Issue: #118
- Owner decision: 2026-12-01, decision card (keep the warning on 2026.10.x; do not set modelProvider there).
