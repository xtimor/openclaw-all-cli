---
id: 74
type: bug
title: "On OpenClaw 2026.12.6 the Control UI #35/#45 icon check finds no provider picker on the model setup page"
parent: none
covers: []
after: [73]
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.12.6 the Control UI #35/#45 icon check finds no provider picker on the model setup page

## Description

Release dry run 48361730411 (main 36d2f1c) was red on T3 Control UI for OpenClaw 2026.12.6 only, in one test: `provider-card.regression.test.ts > #35/#45: the Plugins page draws the packaged icon, and the model setup page asks for the manifest icon of the API key choice`. Issue #159. The Plugins page half passed; the test timed out after 30 s waiting for the "Provider and access method" button on `/settings/model-setup?firstRun=1`.

## Reproduction

- `scripts/regression.sh ui --openclaw 2026.12.6`: red the same way (local run 2026-12-09, plugin sha256 86f7c736...).

## Cause

A host UI change, not a plugin defect. From 2026.12 the setup route redirects to the Models page (`"model-setup": "model-providers"` in `control-ui-boot-shared-*.js`, already in 2026.12.1). 2026.12.1 still drew the first-run picker there; 2026.12.6 draws the Models page without it when a model is configured (this file's Gateway runs `cursor-cli/auto`): "CONFIGURED MODEL", "AVAILABLE MODELS", the provider cards and "Add a provider". The page itself asks the catalog-icon proxy for the API key choice's manifest icon on load (probe: `catalogIcons` held `https://raw.githubusercontent.com/xtimor/openclaw-all-cli/main/assets/icon.png` right after the redirect), so the plugin's manifest icon is still used.

## Acceptance Criteria

1. **Green on 2026.12.6**
   **Given** OpenClaw 2026.12.6 with the packed plugin
   **When** the UI tier runs
   **Then** #35/#45 passes: where the host draws no picker after the redirect (only from 2026.12, `listsProvidersOnPage`), the test checks that the page landed on the Models page, lists `OAC / Cursor-CLI`, and asked for the manifest icon.
2. **Not weaker**
   **Given** a host that draws the picker (2026.10.x, 2026.11.x, 2026.12.1)
   **When** the test runs
   **Then** the picker and its API key choice are checked exactly as on HEAD; the whole UI tier passes on 2026.12.6 and 2026.10.3.

## Boundaries

- Must not change: the plugin; the Plugins page assertions.
- Never print or log CURSOR_API_KEY.

## References

- issue — #159
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/48361730411, job "ui / ui (latest = 2026.12.6)"
- code — test/regression/ui/provider-card.regression.test.ts (#35/#45), test/regression/ui/browser.ts (`listsProvidersOnPage`)

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28). Test-only fix with evidence (owner decision 2026-12-02).
