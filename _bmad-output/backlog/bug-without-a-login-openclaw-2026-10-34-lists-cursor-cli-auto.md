---
id: 45
type: bug
title: "Without a login, OpenClaw 2026.10.34 lists cursor-cli/auto and counts it on the provider card"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P1
---

# Without a login, OpenClaw 2026.10.34 lists cursor-cli/auto and counts it on the provider card

## Description

Release dry run 46260369274 found three #98 scenarios red only on OpenClaw 2026.10.34 (npm `extended-stable`; green on 2026.10.3 and 2026.11.12/13): after a `CURSOR_API_KEY` that `cursor-agent` refuses (T2), or a degraded `status` with no key (T2), the Gateway's `models.list` still lists `cursor-cli/auto`, and with a refused key in the plugin config the Control UI provider card reads "0 of 1 models available" (T3). With no working login the plugin's catalog offers `cursor-cli/auto` as a placeholder row; 2026.10.3 hides a row it has no auth for, but 2026.10.34 keeps a configured model visible without auth (`available: false`, `missing-auth`) and counts it on the card.

## Acceptance Criteria

1. **No row without a login**
   **Given** `cursor-agent` answers that there is no working login (none, a refused key, a degraded `status`, no CLI to ask)
   **When** the provider's catalog runs
   **Then** it returns the provider with no model, and starts no listing; a login probe with no answer in time, and a failed listing with a working login, still offer `cursor-cli/auto`
2. **The scenarios pass on 2026.10.34**
   **Given** the Gateway tier and the Control UI tier on OpenClaw 2026.10.34
   **When** they run
   **Then** the three #98 scenarios are green, unchanged; they stay green on 2026.10.3, and on 2026.11.x offline they skip as before (no provider catalog runs offline there, `catalogRuns` false)
3. **Recorded**
   **Given** the regression ledger, the user docs, the changelog and `MEMORY.md`
   **When** a reader looks up what a logged-out `cursor-cli` lists
   **Then** they find entries for #116, #117 and #119, the new behavior, and why (the 2026.10.34 host rule)

## Boundaries

- Must not change: the login probe (`status`, `about`), the API key method, the logged-in listing and its cache, the failed-listing fallback, any regression scenario.
- Not in scope: bug 37's `modelProvider` warning on 2026.10.34 (#118): a host trade-off with no plugin-side fix, reported to the owner.

## References

- scenarios — test/regression/gateway/auth-setup.regression.test.ts ("#98: ..." x2), test/regression/ui/provider-card.regression.test.ts ("#98: ...")
- code — src/core/synthetic-auth.ts (catalog `run`)
- doc — docs/providers/cursor.md (model list table, P2), docs/setup.md (troubleshooting)

## Notes

- Issue: #116
- Issue: #117
- Issue: #119
- Evidence: release dry run 46260369274; reproduced on this branch with `scripts/regression.sh gateway --openclaw 2026.10.34` and `scripts/regression.sh ui --openclaw 2026.10.34`.
