---
id: 70
type: bug
title: "On OpenClaw 2026.12.1 live files that add agents leave a main agent entry that pins later files to the shared workspace"
parent: none
covers: []
after: [68]
assignee: ""
refined: true
hitl: false
risk: low
severity: P3
---

# On OpenClaw 2026.12.1 live files that add agents leave a main agent entry that pins later files to the shared workspace

## Description

On OpenClaw 2026.12.1, `openclaw agents add` also writes the main agent's entry (`agents.entries.main`, with the default workspace of that moment) and `agents.ownership`. `openclaw agents delete` keeps the main entry. That entry overrides `agents.defaults.workspace`. Five live files add and delete agents. After one of them runs, exec-tool's setup of its own workspace (`agents.defaults.workspace`) has no effect, and its plain row fails on the workspace check. The live order is not fixed outside the regression run, so the result depends on which files ran before.

## Reproduction

- In the live state for OpenClaw 2026.12.1: `openclaw agents add <x> --non-interactive --workspace <dir> --model cursor-cli/auto`, then `openclaw agents delete <x> --force`. The config then holds `agents.entries.main.workspace` with the shared workspace.
- Then `npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'`: red 3 of 3 ("expected ... to contain '/tmp/oac-live-exec-.../workspace-...'"), the command ran in the shared workspace. The secret was in every reply.

## Cause Hypothesis

A host change in 2026.12.1 that the live files do not clean up after. Not a plugin defect.

## Acceptance Criteria

1. **Cleanup**
   **Given** a live file that adds agents
   **When** it ends
   **Then** `agents.entries` and `agents.ownership` are as they were before it, as written in the config file.
2. **Order-independent**
   **Given** a state that already holds a main agent entry, made with the same `agents add` and `agents delete` that success-signal uses
   **When** exec-tool's plain row runs 3 times with `--retry=0`
   **Then** it passes every time, and the entry is as before afterwards.
3. **Not weaker**
   **Given** the changed files
   **When** a reader compares them with HEAD
   **Then** no assertion changes.

## Boundaries

- Must not change: the plugin, the tests' assertions.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — _bmad-output/backlog/bug-the-exec-tool-plain-live-test-reply-retells-the-command-output-instead-of-quoting-it-plan.md, Verification
- docs — docs/agents/implement.md, Regression issues

## Notes

- Found while verifying backlog 68 (#149); no issue of its own.
- Decision (quick review of backlog 68, 2026-12-02): fix it in the live harness and files, and show exec-tool's plain row green in a state with a main agent entry made by `agents add` and `agents delete`, with no hand edit.
- Decision: `config get agents.entries` reports the runtime default (`{"main": {}}`) when nothing is written, so the harness reads the config file itself.
