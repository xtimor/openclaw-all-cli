---
id: 50
type: bug
title: "On OpenClaw 2026.11, models.list lists no cursor-cli model and the plugin's listing never runs"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: medium
severity: P1
---

# On OpenClaw 2026.11, models.list lists no cursor-cli model and the plugin's listing never runs

## Description

Release dry run 46680316375 (main ae2329a) was red in the live tier on OpenClaw 2026.11.13. Six tests failed: the model catalog's listing tests, the two operations tests that wait for a model listing, and the P4 check that waits for a listed cursor-cli model. In every case the Gateway's `models.list` had no cursor-cli row and the plugin never started a listing. The cause is not the remote catalog (catalog.openclaw.ai). In OpenClaw 2026.11, `resolvePluginDiscoveryProvidersRuntime` replaces the provider-catalog entry's provider with the plugin's runtime `registerProvider` once the plugin is loaded. It then drops a provider that has no `catalog` hook, and the runtime provider had none. 2026.10.x still returns the entry's provider. So no cursor-cli model can be listed or picked on 2026.11.

## Acceptance Criteria

1. **Listed on 2026.11**
   **Given** a Gateway on OpenClaw 2026.11.13, offline, with the plugin and a working CLI
   **When** `models.list` runs
   **Then** it lists the CLI's own models as available `cursor-cli` rows, and the plugin's listing ran
2. **Unchanged on 2026.10**
   **Given** a Gateway on OpenClaw 2026.10.3
   **When** the gateway tier runs
   **Then** it stays green
3. **One catalog**
   **Given** the runtime provider and the provider-catalog entry
   **When** either one's catalog runs
   **Then** it is the same hook (the same listing, order and provider filter)
4. **Reproduced and pinned**
   **Given** the gateway scenario `#123` and a unit test
   **When** they run on the old build
   **Then** they are red; with the fix they are green, and the ledger names them for #123-#128

## Boundaries

- Must not change: the listing itself (`createModelCatalog`), the auth hooks, the provider-catalog entry.

## Notes

- Issue: #123
- Issue: #124
- Issue: #125
- Issue: #126
- Issue: #127
- Issue: #128
