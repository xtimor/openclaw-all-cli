---
title: "On OpenClaw 2026.12.1 the Control UI refused-key check (#98) sometimes cannot find the provider's Connect button"
type: 'bugfix'
ticket: '71'
created: '2026-12-02'
status: in-progress
baseline_revision: 'b70bc7767f9a65fcf450c17aac47d20e10694c7d'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: [bug-on-openclaw-2026-12-1-the-ui-refused-key-check-cannot-find-the-provider-connect-button.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 46914450518 the Control UI test #98 on OpenClaw 2026.12.1 timed out in `chooseProvider` waiting for the "Connect: OAC / Cursor-CLI" button, after `openConnectDialog` had seen the plugin's group in the provider list. It passed in PR #151's CI with the same code. Issue #152.

**Approach:** First find the cause on 2026.12.1 with evidence (what the page showed when the button was missing, and what the Gateway did around it). Then fix it where it is: in the UI harness or the #98 test when it is a race with the config change or #39's logout, in the plugin when the provider drops out of the host's list. Every assertion stays.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion stays as on HEAD. A wait added for a race waits for the event that ends the race (a Gateway log line, a page state), not a fixed sleep.

**Never:** Skip, retry-wrap, or loosen an assertion. Print or log CURSOR_API_KEY.

## Implementation Notes

**Cause (a race in the test, no plugin or host defect).** OpenClaw 2026.12.1's Models page draws its provider list (`oi` in `model-providers-page-CzovEWcr.js`) in one of two places: as "Connect a provider" above the cards while no provider counts as connected (`n()`: no card with a profile, a key, a listed model, a ready catalog or usage; `Gn` in `login-controller-*.js`), and as "Add a provider" below them once one does. "Show all" is the list's own state (`[i,a]=H(!1)`), so when the connected set changes while the page is open, the list is drawn anew in the other place, folded to the popular providers, where cursor-cli is not. In #98, `configure()` of the plugin's config replaces the plugin in the Gateway ("Plugin replacement applied: openclaw-all-cli"), and the Gateway's model snapshot then has `models: []`, `pendingProviders: ["cursor-cli"]` until the new plugin's catalog is listed (4-7 s after `config set` returned here; a CLI `models.list` right after the config change listed 0 rows, the shim's 5 rows 7.2 s later). #39's `finally` logged out, so no provider has a profile either: a page opened in that window draws "Connect a provider". When the Gateway sends `chat.metadata.changed` (`modelCatalogStatusChanged`), the page asks `models.list`, cursor-cli gets models, and the list moves to "Add a provider", folded. If that lands between `openConnectDialog` pressing "Show all" and `chooseProvider`'s click, the "Connect: OAC / Cursor-CLI" button is gone and the click times out: the CI error. (`openConnectDialog`'s return value is not checked by #98, so it did not have to see the group.)

**Evidence (2026-12-02, OpenClaw 2026.12.1, temporary page trace: a 50 ms DOM poll of `[data-models-catalog]`, the page's WebSocket frames, the Gateway log; not committed).**
- Unforced HEAD run, #98's dialog page: `11.012` `models.authStatus` answers `providers: []`; `11.194` list drawn as "Connect a provider", 6 items, "Show all 15 providers"; `11.194` the page's `models.list` answer lists `cursor-cli` "OAC / Auto"; `11.244` list drawn as "Add a provider" (another DOM position), 6 items, folded. There the move came before "Show all" was pressed (`11.634`), so the test passed. #36 and #39 pages never move: their connect snapshot already holds the cursor-cli models.
- Forced on HEAD (the click held until the page received the catalog-ready event, plus 1.5 s): red with the CI error (`locator.click: Timeout 30000ms exceeded ... waiting for getByRole('button', { name: 'Connect: OAC / Cursor-CLI', exact: true })`), 53.6 s; page text at the failure: the "OAC / Cursor-CLI ... 5 models" card under PROVIDERS, then "ADD A PROVIDER" with Copilot, Google, OpenAI, OpenRouter, xAI, Anthropic and "Show all 15 providers". Trace: "Show all" pressed on "Connect a provider" (15 items, cursor-cli shown), event at +1 s, `models.list`, list drawn as "Add a provider", 6 items, no cursor-cli.
- The same forced timing with only the helper fix: before the click the list read `"ADD A PROVIDER" lists ["copilot","google","openai","openrouter","xai","anthropic"], folded behind "Show all 15 providers"`; the helper pressed "Show all" again and the test passed.
- With the #98 wait only: the page's connect snapshot already holds the 5 cursor-cli models, the list is "Add a provider" from its first frame and never moves, and the "before" card reads "OAC / Cursor-CLI, 5 models" instead of the pending "Cursor Cli, Add account".
- Gateway log: `config.patch` 17:22:02.887, "Plugin replacement applied" 06.002, "config hot reload applied" 06.296, `config.patch` answered 06.381; no log line marks the catalog's end, so `waitConfigApplied` (already true when `config set` returns on 2026.12.1) would not end the race.

**Change (test-only).**
- `test/regression/ui/provider-card.regression.test.ts` #98: after the config change, waits on every version (before: 2026.10 only) until the Gateway's `models.list` lists the shim's models again (`waitCatalog`, `ids.length > 1`), the event that ends the race; the comment gives the cause. No assertion changed.
- `test/regression/ui/browser.ts`: `showWholeProviderList` presses "Show all <n> providers" whenever the list offers it until it no longer does and the group's Connect button is there (30 s), with the page's two-place drawing documented as the reason; `openConnectDialog` and `chooseProvider` (2026.12+) use it, so a list drawn anew between them is unfolded again. A failed Connect click now names the list as drawn (`providerListState`: title, provider ids, "Show all"), so a future failure shows the page state in the job log, not only in the screenshot artifact.
- Ledger #152: family `ui-provider-list`, tier ui, `fixed = false`, #98 with `reproduces = false` and a `no_test_reason` (a race forced only by temporary instrumentation).
- MEMORY: one line on the 2026.12.1 list's two places and the catalog pending after a plugin config change.
- Decision: no CHANGELOG line (test-only, nothing a user sees; #140-#143 had none either).
- Seen, not changed: on a fresh state #36 spends about 30 s in `closeDialog` (33.5 s here, 33.1 s in the CI run); it passes and is not this issue.

## Verification

**Results (2026-12-02, this worktree; OpenClaw 2026.12.1 on /dev/shm, 2026.10.3/2026.10.34/2026.11.10 installs of the main checkout, all symlinked into `.regression/`; plugin sha256 5ef11233...):**
- `-t '#39|#98' --retry=0` on 2026.12.1, 5 runs in a row: 5 passed (#98 34.7-37.5 s). `-t '#98' --retry=0`, 5 runs: 5 passed (33.3-39.9 s).
- `scripts/regression.sh ui --openclaw 2026.12.1`: 5 passed, 3 skipped (the version gates, unchanged).
- `scripts/regression.sh ui --openclaw 2026.11.10`: 5 passed, 3 skipped.
- `scripts/regression.sh ui --openclaw 2026.10.3`: 8 passed. `--openclaw 2026.10.34`: 8 passed.
- `npm test`: 2400 passed, 119 skipped. `npm run typecheck`: clean. Gateway tier: not run (no plugin change).
- Before the fix, unforced HEAD passed on 2026.12.1 in both local runs (one tier run, one file run); the red was reproduced only with the forced timing above.

## Review Triage Log

## Auto Run Result
