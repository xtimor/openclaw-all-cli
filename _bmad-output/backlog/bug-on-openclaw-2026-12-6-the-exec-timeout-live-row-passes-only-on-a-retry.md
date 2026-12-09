---
id: 76
type: bug
title: "On OpenClaw 2026.12.6 the exec timeout live row passes only on a retry: the timeout returns a running handle"
parent: none
covers: []
after: [75]
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.12.6 the exec timeout live row passes only on a retry: the timeout returns a running handle

## Description

Release dry run 48361730411 on OpenClaw 2026.12.6: `test/live/exec-tool.live.test.ts > kills a command that exceeds the exec timeout and reports the timeout to the model` passed only on its second try (first try: `expected true to be false`, the script's `finished` file existed, so the 20 s command ran to its end). Issue #162 (a flake counts as a bug).

## Reproduction

- `LIVE_TESTS="test/live/exec-tool.live.test.ts -t exceeds" scripts/regression.sh live --openclaw 2026.12.6`, 7 runs on 2026-12-09: the first try failed in 2 of 7 the same way.

## Cause

A host change in 2026.12.6, not a plugin defect. The model's first call was always `exec {command, timeoutSeconds: 3}` (ACP tool-call input logged through a local turn-meter probe). 2026.12.6 added `resolveExecLifetime` (`exec-tool-timeout-*.mjs`, absent in 2026.12.1-2026.12.5): when the turn offers `process` and the call does not set `awaitResults` (and not `background`), a `timeoutSeconds` below the configured default only sets when the call returns a running handle (`returnAfterMs`); the command is killed at the default. In 5 of 7 runs the model then killed the handle and re-ran with `awaitResults: true` (killed at 3 s); in 2 of 7 it called `sessions_yield` and ended the turn, and the command finished.

## Acceptance Criteria

1. **Host's kill timeout on 2026.12.6**: from 2026.12.6 the row runs with `tools.deny: ["process"]`, so continuation is unavailable and `timeoutSeconds` is a kill timeout again; older hosts run the row as on HEAD.
2. **First try passes**: the row passes on its first try in 3 of 3 local runs on 2026.12.6.
3. **Not weaker**: every assertion of the row stays (started, never finished, the reply names the timeout).

## Boundaries

- Must not change: the plugin (exec timeout and continuation are OpenClaw's, parity P8 note). A config change the row makes right after the Gateway start is sent again while 2026.12.x refuses it as "unclaimed".
- Never print or log CURSOR_API_KEY.

## References

- issue — #162
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/48361730411, job "live / live (latest = 2026.12.6)"
- code — test/live/exec-tool.live.test.ts; OpenClaw 2026.12.6 `dist/exec-tool-timeout-*.mjs` (`resolveExecLifetime`), `dist/bash-tools-*.mjs`

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28). Test-only fix with evidence (owner decision 2026-12-02).
