---
id: 71
type: bug
title: "On OpenClaw 2026.12.1 the Control UI refused-key check (#98) sometimes cannot find the provider's Connect button"
parent: none
covers: []
after: [70]
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.12.1 the Control UI refused-key check (#98) sometimes cannot find the provider's Connect button

## Description

Release dry run 46914450518 (round 7, main b70bc77) was red on T3 Control UI for OpenClaw 2026.12.1 only, in one test: `provider-card.regression.test.ts > #98: a key cursor-agent refuses is reported invalid in Connect provider and not saved, and the card does not show the provider as signed in`. Issue #152.

`openConnectDialog` returned (the catalog's items held "OAC / Cursor-CLI"), then `chooseProvider` timed out after 30 s waiting for `getByRole('button', { name: 'Connect: OAC / Cursor-CLI', exact: true })` (`test/regression/ui/browser.ts:245`). The test took 79.7 s. The same test passed on 2026.12.1 in PR #151's CI (same code), and #36 and #39, which use the same helpers, passed in the same run. #98 is the only one of them that first changes the plugin config (`configure({ [CURSOR_CONFIG_KEY]: { command: refused.command } })`) and, on 2026.12.1 (`catalogRuns` false), does not wait for anything before it opens the page. It also runs right after #39, whose `finally` calls `models.authLogout`.

## Reproduction

- `scripts/regression.sh ui --openclaw 2026.12.1`, or the #98 test alone (`-t '#98'`), a few times. Red once in two CI runs so far.

## Cause Hypothesis

A race in the test, not a plugin defect: the config change (or #39's logout) reaches the Gateway and the Models page after the page has listed the providers, the page re-renders, and the plugin's Connect button is no longer where `chooseProvider` looks (for example the list folds back to the popular providers behind "Show all", or the provider moves out of the "Add a provider" list for a while). To be confirmed on 2026.12.1 before any fix; if the cause is in the plugin (the provider disappears from the host's list after a config change), it is a plugin bug and is fixed there.

## Acceptance Criteria

1. **Cause known**
   **Given** OpenClaw 2026.12.1 with the packed plugin
   **When** the #98 scenario runs
   **Then** the plan records, with evidence (page text, screenshot, or Gateway log), why the Connect button was missing.
2. **Fixed at the cause**
   **Given** the fix
   **When** the #98 test runs 5 times in a row on 2026.12.1 with `--retry=0`
   **Then** it passes every time, and the whole UI tier passes on 2026.12.1, 2026.11.x if installed, and 2026.10.3.
3. **Not weaker**
   **Given** the changed files
   **When** a reader compares them with HEAD
   **Then** no assertion is removed, loosened, or skipped.

## Boundaries

- Must not change: the tests' assertions. The plugin only if the cause is in the plugin.
- Never print or log CURSOR_API_KEY.

## References

- issue — #152
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/46914450518, job "ui / ui (latest = 2026.12.1)"
- code — test/regression/ui/browser.ts (`openConnectDialog`, `chooseProvider`, `submitKey`), test/regression/ui/provider-card.regression.test.ts (#98), test/regression/harness.ts (`configure`, `waitConfigApplied`)
- docs — docs/agents/implement.md, Regression issues

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28).
- Decision: built, not blocked, although the scenario was not red on the branch unforced. It was red in release dry run 46914450518 on main b70bc77; locally, on unchanged HEAD code, it was red only with the Connect click held until the Gateway's catalog-ready event, and unforced local runs were green twice (timing-dependent). Built after the #136 precedent (a scenario race fixed in the test) and because the owner accepted test-only fixes of regression issues whose cause is in the test (2026-12-02).
