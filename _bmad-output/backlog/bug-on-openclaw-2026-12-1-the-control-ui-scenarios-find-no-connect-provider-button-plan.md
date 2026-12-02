---
title: "On OpenClaw 2026.12.1 the Control UI scenarios find no Connect provider button"
type: 'bugfix'
ticket: '58'
created: '2026-12-02'
status: done
baseline_revision: '405597fbc4161d0d807c78f16426525ce5f4f248'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run round 6 (run 46855260646, main 405597f) the Control UI tier was red on OpenClaw 2026.12.1 only: Remove key (#140), #36 (#141), #39 (#142), #98 (#143). Each waited 30 s in `openConnectDialog` for the Models page's "Connect provider" / "Add account" button. Reproduced here on 405597f: 4 failed, 1 passed, 3 skipped, the same four, same error.

**Approach:** The cause is the host's page shape, not the plugin. 2026.12.1 removed the page-level button (2026.11.13 `model-providers-page-CnNJQ4Ko.js`: `modelProviders.login.action` calling `onConnectProvider()`; 2026.12.1 `model-providers-page-CzovEWcr.js`: none) and lists providers on the page in an "Add a provider" catalog (`modelProviders.catalog.*`): items `data-models-catalog-provider=<id>`, each with a button named "Connect: <label>", the popular ones until "Show all <n> providers". A provider with one sign-in method opens the dialog on that method at once. A probe on 2026.12.1 drove the new path: "Connect: OAC / Cursor-CLI" opened "Cursor CLI API key (CURSOR_API_KEY)"; Submit showed "Cursor CLI accepted the key."; Continue saved `cursor-cli:default`; the card then showed "API key", "Sign out of API key?", "Remove saved access", "Test access". So the plugin behaves correctly and the scenarios are adapted per version: from 2026.12 `openConnectDialog` returns the page's full provider list (it always presses "Show all <n> providers" when present, so #36's no-bare-name check covers every provider, not only the popular ones) and the new `chooseProvider` presses the group's Connect button; `submitKey` skips the method pick there (the dialog opens on the method). Before 2026.12 the path is the same as at 405597f. No assertion changes.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion of the four scenarios stays and checks the same thing; the scenarios' names stay (the ledger names them). 2026.10.x and 2026.11.x keep the page-level dialog path.

**Never:** Change the plugin, `test/live/`, or add a skip or an expected-red test. Print CURSOR_API_KEY (none is used: the UI tier runs on the fake cursor-agent).

## Implementation Notes

- `test/regression/ui/browser.ts`: `listsProvidersOnPage()` (OpenClaw >= 2026.12, from `openclawVersion()`), with the dist evidence in its comment; `openConnectDialog` waits for the group's Connect button or "Show all", always presses "Show all" when it is present, and returns the text of the `[data-models-catalog-provider]` items once it holds the group; `chooseProvider(ui)` clicks "Connect: OAC / Cursor-CLI" (2026.12) or the group's text in the dialog (before); `submitKey` calls `chooseProvider` and picks the method only before 2026.12. The header comment names `data-models-catalog-provider` beside `data-provider-id`.
- `test/regression/ui/provider-card.regression.test.ts` #36: chooses the group through `chooseProvider`; its messages say "Connect provider list" (the dialog before 2026.12, the page's list from 2026.12). The two line checks (no bare name, the group listed) and the method check stay.
- Version gate, not page-shape detection: a version that loses the dialog path without being 2026.12+ fails loudly instead of silently taking the other path. The first version with the catalog is between 2026.11.13 (none) and 2026.12.1 (npm has no version between them but 2026.12.1-beta.1..4, which parse as 2026.12).
- Ledger #140-#143: family `ui-provider-list`, tier ui, `fixed = false` (no plugin change), each scenario `reproduces = true` (red on 405597f on 2026.12.1, green after).
- MEMORY: one line with the 2026.12.1 Models page shape, the path choice, the blocked artifact host, and the tmpfs install workaround.
- Decision: no CHANGELOG line (test-only change).
- Decision: test-only fix of regression issues, on the coordinator's instruction; implement.md Regression issues item 2 makes a fix outside the plugin the owner's decision, so the owner confirms it.

## Verification

**Commands:**
- `scripts/regression.sh ui --openclaw 2026.12.1` -- expected: red on 405597f (the four), green after
- `scripts/regression.sh ui --openclaw 2026.10.3` and `--openclaw 2026.10.34` -- expected: green after (nothing regressed)
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree; OpenClaw installs on /dev/shm symlinked into `.regression/` because the disk was full):**
- Before (405597f, 2026.12.1): 4 failed (Remove key, #36, #39, #98: `locator.waitFor` 30 s on `/^(Connect provider|Add account)$/`), 1 passed (#35/#45), 3 skipped (context tile x2, Test connection: 2026.11+ gates, unchanged).
- After (2026.12.1): 5 passed, 3 skipped (the same three gates).
- After (2026.10.3): 8 passed. After (2026.10.34): 8 passed. (The same plugin sha256 for both.)
- 2026.11.x: not run; its path is the 405597f path, unchanged by the version gate. 2026.11.x is not in the release matrix now (min 2026.10.3, extended-stable 2026.10.34, latest 2026.12.1).
- Gateway tier: not run (no plugin change).
- `scripts/ci-check.sh`: all checks passed (unit tests 2392 passed, 117 skipped; plan gate: no plan became finished; smoke check loaded).

## Review Triage Log

| # | Finding (quick review, coordinator) | Severity | Verdict | Route |
|---|---|---|---|---|
| 1 | On 2026.12 `openConnectDialog` pressed "Show all" only when the group was not shown, so #36's no-bare-name check could cover only the popular providers | medium | accepted | applied: "Show all" is pressed whenever present; the comment and this plan's Intent say so |

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46855260646, inline (no subagents in this session). Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- 2026-12-02: the coordinator's quick review (item 1) applied in the same worktree; see the Review Triage Log. Review: quick, run by the coordinator; the one finding accepted and applied.
- Check after the patch: `scripts/regression.sh ui --openclaw 2026.12.1` 5 passed, 3 skipped (the same three gates). 2026.10.x not re-run: the change is inside the 2026.12+ branch only.
- Status: done. Decision pending with the owner: test-only fix of regression issues (Implementation Notes).
