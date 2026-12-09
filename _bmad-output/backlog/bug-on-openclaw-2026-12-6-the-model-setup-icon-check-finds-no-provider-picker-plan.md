---
title: "On OpenClaw 2026.12.6 the Control UI #35/#45 icon check finds no provider picker on the model setup page"
type: 'bugfix'
ticket: '74'
created: '2026-12-09'
status: done
baseline_revision: '36d2f1cd5fc7a194eb5756080740e8635ebaeecc'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 1
followup_review_recommended: false
context: [bug-on-openclaw-2026-12-6-the-model-setup-icon-check-finds-no-provider-picker.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 48361730411 the Control UI test #35/#45 on OpenClaw 2026.12.6 timed out waiting for the model setup page's "Provider and access method" picker. Issue #159.

**Approach:** Find what 2026.12.6 draws at the setup route and whether the plugin's manifest icon is still asked for. Fix in the test when the host only moved its UI; in the plugin when the icon is no longer used. Every assertion stays wherever the host still draws the picker.

</intent-contract>

## Boundaries & Constraints

**Always:** The picker path and its assertions run unchanged wherever the picker is drawn. The new path is taken only from 2026.12 (`listsProvidersOnPage`) and only when the picker is not drawn, and it fails loudly with the page URL and the icon requests.

**Never:** Change the plugin; skip the test; print or log CURSOR_API_KEY.

## Implementation Notes

**Cause (host UI change, no plugin defect).** The setup route has redirected to the Models page since 2026.12.1 (`"model-setup": "model-providers"` in `control-ui-boot-shared-*.js` of 2026.12.1-2026.12.6). 2026.12.1 drew the first-run picker there; 2026.12.6 does not while a model is configured (the file's Gateway runs `cursor-cli/auto`). Evidence (2026-12-09, local UI tier on 2026.12.6, screenshot and page text in `.regression/ui-screenshots/2026.12.6/35-45-icon.*`): URL `/settings/model-providers?firstRun=1`, page "Models" with CONFIGURED MODEL, AVAILABLE MODELS, the "OAC / Cursor-CLI" provider card and "Add a provider". A temporary probe (not committed) printed `ui.catalogIcons` right after the redirect: `["https://raw.githubusercontent.com/xtimor/openclaw-all-cli/main/assets/icon.png", "https://cdn.simpleicons.org/lmstudio"]`, so the page still asks for the manifest icon.

**Change (test-only).** `test/regression/ui/provider-card.regression.test.ts`: the picker wait no longer throws; when it is not drawn within 30 s and the host is 2026.12 or later, the test checks that the page landed on `/model-providers`, lists `OAC / Cursor-CLI`, and asked the catalog-icon proxy for `MANIFEST_ICON`, with page evidence in every message. Otherwise the picker path runs as on HEAD (a missing picker before 2026.12 still fails at `picker.click()`).
- Ledger #159: family `provider-icon` (shared with #35/#45), tier ui, `fixed = false`, the test with `reproduces = true`.
- MEMORY: one line on the 2026.12.6 setup page.
- Decision: no CHANGELOG line (test-only).

## Verification

**Results (2026-12-09, OpenClaw 2026.12.6 and 2026.10.3 in `.regression/`):**
- Before the fix: `scripts/regression.sh ui --openclaw 2026.12.6` red with the CI error (1 failed, 4 passed, 3 skipped).
- After: `scripts/regression.sh ui --openclaw 2026.12.6`: 5 passed, 3 skipped (the version gates, unchanged). `--openclaw 2026.10.3`: 8 passed.
- `scripts/ci-check.sh` (plan gate, typecheck, `npm test`: 2415 passed, 118 skipped, build, package checks, install smoke): green.

## Review Triage Log

| # | Finding (quick review in this session, no subagents) | Severity | Verdict | Route |
|---|---|---|---|---|
| 1 | The fallback could hide a missing picker on 2026.12.1, where the host still draws it | low | accepted as is | the picker is the host's; on 2026.12.x the fallback still requires the Models page, the group and the manifest icon request, the plugin's part of #45 |
| 2 | 30 s spent waiting for a picker 2026.12.6 never draws | low | accepted as is | one wait per tier run; a version gate would need the exact first version, which was not bisected (2026.12.2-12.5 not run) |

## Auto Run Result

Status: done. Review ran in this session (quick, no subagents). Cause: OpenClaw 2026.12.6 draws no first-run provider picker after the setup route's redirect to the Models page; the page still asks for the manifest icon. Test-only fix; UI tier green on 2026.12.6 and 2026.10.3.
