---
id: 34
type: bug
title: "On OpenClaw 2026.11, cursor-agent writes its logs into the agent's workspace"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: medium
severity: P2
---

# On OpenClaw 2026.11, cursor-agent writes its logs into the agent's workspace

## Description

On OpenClaw 2026.11.11 (npm `latest`), a `cursor-cli` turn leaves Cursor files in the agent's workspace: `.openclaw/tmp/cursor-agent-logs-<uid>/session-*.log` (and `.openclaw/tmp/.cursor/tmp-*`). AD-7 says the plugin creates or changes no file in the agent's working directory. Found by the first full live regression run (epic-regression-gate ticket 4.5): `images-compaction` (c) and `success-signal` are red on 2026.11.11, green on 2026.10.3.

## Reproduction

1. OpenClaw 2026.11.11, the packed plugin, `cursor-cli/auto` as the model.
2. Run one turn through the Gateway (real cursor-agent, or `fake-cursor-agent` with `FAKE_CURSOR_TMP_LOGS=1`).
3. Actual: the workspace gains `.openclaw/tmp/cursor-agent-logs-0/`. Expected: no file of the CLI in the workspace.

## Cause

Host change. OpenClaw 2026.11 creates a run scratch `<sessionRoot ?? cwd ?? workspaceDir>/.openclaw/tmp` for every CLI run (`prepareAgentExecScratch`, `dist/exec-scratch-*.mjs`) and passes `TMPDIR`, `TMP`, and `TEMP` pointing there in the run's env (`resolveCliChildEnv`, `executePreparedCliRun`); 2026.10.3 sets no temp dir. The plugin hands `ctx.env` to `cursor-agent`, which writes its logs into its temp dir. The empty `.openclaw/tmp` folder itself is made by the host, for every CLI run and every `exec`, and is not the plugin's to remove.

## Acceptance Criteria

1. **No CLI file in the workspace**
   **Given** OpenClaw 2026.11.11 and a turn through the Gateway
   **When** cursor-agent (or the fake with `FAKE_CURSOR_TMP_LOGS=1`) runs
   **Then** its logs land in the Gateway's own temp dir, and the workspace gains nothing but OpenClaw's own empty `.openclaw/tmp`
2. **Every CLI process of a turn**
   **Given** the run's temp variables point into the working directory or at an OpenClaw `.openclaw/tmp` scratch
   **When** the core starts the ACP process, the version check, or the usage reader
   **Then** each gets the Gateway's value of that variable, or none when the Gateway has none; any other value is kept
3. **2026.10.3 unchanged**
   **Given** OpenClaw 2026.10.3
   **When** the Gateway tier and the live workspace checks run
   **Then** they stay green
4. **Tests**
   **Given** the suites
   **When** they run
   **Then** a Gateway scenario reproduces the bug on 2026.11.11 (red before, green after), unit tests cover the env rule, and the live checks `images-compaction` (c) and `success-signal` pass on 2026.11.11 and 2026.10.3

## Boundaries

- The plugin removes nothing from the workspace (the host's scratch folder stays). No per-turn file in the agent home.
- AD-7 unchanged; the core names no CLI (AD-2).

## References

- architecture — AD-6, AD-7
- plan — _bmad-output/initiative-openclaw-all-cli/epic-regression-gate/story-live-tier-in-github-actions-with-the-real-cursor-agent-plan.md (Verification)

## Notes

- No GitHub issue yet (the owner files it); the ledger entry waits for its number.
