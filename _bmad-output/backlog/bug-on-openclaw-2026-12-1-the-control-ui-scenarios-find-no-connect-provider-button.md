---
id: 58
type: bug
title: "On OpenClaw 2026.12.1 the Control UI scenarios find no Connect provider button"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.12.1 the Control UI scenarios find no Connect provider button

## Description

Release dry run round 6 (run 46855260646, main 405597f) ran the Control UI tier on the new OpenClaw `latest`, 2026.12.1. Four scenarios that save or name a key through the Models page were red on 2026.12.1 only: Remove key (#140), #36 (#141), #39 (#142) and #98 (#143). They passed on 2026.10.3 and 2026.10.34. The release gate stays red until these scenarios check the plugin on 2026.12.1 as they do on the older versions.

## Reproduction

1. This worktree at 405597f: `scripts/regression.sh ui --openclaw 2026.12.1`.
2. Actual: 4 failed, 1 passed, 3 skipped (the same 4 as in CI). Each failure is `locator.waitFor: Timeout 30000ms exceeded` while waiting for `getByRole('button', { name: /^(Connect provider|Add account)$/ })` on `/model-providers` (`openConnectDialog`).
3. The page text of a failure (`.regression/ui-screenshots/2026.12.1/36-name.txt`) shows no page-level "Add account" button. It shows a "Providers" list (with the cursor-cli card, "OAC / Cursor-CLI") and an "Add a provider" list with one "Connect" button per provider and "Show all 15 providers".
4. Expected: the scenarios open the provider list, choose "OAC / Cursor-CLI", and check the plugin's key flow, as on 2026.10.x and 2026.11.x.

## Cause Hypothesis

OpenClaw 2026.12.1 changed the shape of the Control UI Models page, not the provider-auth API or the plugin. Evidence from the dist:
- 2026.11.13 (`dist/control-ui/assets/model-providers-page-CnNJQ4Ko.js`) has a page-level button labelled `modelProviders.login.action` ("Add account") that calls `onConnectProvider()` and opens a dialog listing providers. It has no `modelProviders.catalog` strings.
- 2026.12.1 (`model-providers-page-CzovEWcr.js`) has no page-level button. Providers are listed inline in the "Add a provider" catalog (`modelProviders.catalog.*`, `en-settings-DRZC4thM.js`): each item carries `data-models-catalog-provider=<id>` and a "Connect" button with the accessible name "Connect: <provider label>", which calls `onConnect(<id>)`. Only popular providers show until "Show all N providers" is pressed. A provider with one sign-in method opens the dialog on that method at once ("Starting provider sign-in…"), with no method list.
- A probe on 2026.12.1 drove that flow in the browser: `models.authStatus` still lists the plugin's login option (`openclaw-all-cli/cursor-cli-api-key`, group "OAC / Cursor-CLI"); "Connect: OAC / Cursor-CLI" opened the dialog on "Cursor CLI API key (CURSOR_API_KEY)"; Submit showed "Cursor CLI accepted the key."; Continue saved `cursor-cli:default`; the card then read "API key" with "Sign out of API key?", "Remove saved access" and "Test access". So the plugin behaves correctly on 2026.12.1; only the way to the dialog changed.

## Acceptance Criteria

1. **The scenarios run on 2026.12.1**
   **Given** OpenClaw 2026.12.1
   **When** `scripts/regression.sh ui --openclaw 2026.12.1` runs
   **Then** Remove key, #36, #39 and #98 pass, and they reach the plugin's key flow through the "Add a provider" list
2. **Not weaker**
   **Given** the four scenarios
   **When** a reader compares them with 405597f
   **Then** every assertion is still there and checks the same thing; the version-specific part is only how the provider list and the plugin's method are reached
3. **Older versions unchanged**
   **Given** OpenClaw 2026.10.3 and 2026.10.34
   **When** the UI tier runs
   **Then** it passes as before, through the page-level Connect provider / Add account dialog
4. **Recorded**
   **Given** the regression ledger and MEMORY
   **When** a reader looks up #140 to #143
   **Then** they find the cause, the version split and the tests
5. **Or: the plugin is at fault, with proof**
   **Given** the 2026.12.1 flow
   **When** the plugin's key flow fails in it
   **Then** the plugin is fixed instead, keeping older versions working — this supersedes 1 and 2

## Boundaries

- Must not change: the plugin's code and manifest, `test/live/`, the assertions of the four scenarios, the scenarios' names (the ledger names them).
- No expected-red test, no skip.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46855260646, job `ui (latest)`, OpenClaw 2026.12.1
- dist — openclaw@2026.12.1 `dist/control-ui/assets/model-providers-page-CzovEWcr.js`, openclaw@2026.11.13 `dist/control-ui/assets/model-providers-page-CnNJQ4Ko.js`

## Notes

- Issue: #140
- Issue: #141
- Issue: #142
- Issue: #143
- Decision (2026-12-02): one ticket for the four issues: one cause (the page-level button is gone on 2026.12.1), one helper (`openConnectDialog`) where all four fail.
- Decision (2026-12-02): test-only fix of regression issues, on the coordinator's instruction ("if only the UI changed shape and the plugin behaves correctly, adapt the scenarios per version"); implement.md Regression issues item 2 makes a fix outside the plugin the owner's decision, so the owner confirms it.
