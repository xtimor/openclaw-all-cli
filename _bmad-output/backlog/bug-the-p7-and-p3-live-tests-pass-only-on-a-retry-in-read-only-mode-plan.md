---
title: "The P7 and P3 live tests pass only on a retry: the model declines the stub MCP tool in read-only mode"
type: 'bugfix'
ticket: '51'
created: '2026-12-01'
status: done
baseline_revision: 'ae2329ad67d8b34527e15cea9a5f927ec609d6af'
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

**Problem:** In release dry run 46680316375 (OpenClaw 2026.11.13, cursor-agent 2026.11.11), P7 "reaches the opening target with the opening headers on every turn, and rejects calls between turns" (#129) and P3 "delivers deltas over time before the result, and shows each tool call once" (#130) passed only on a retry. Each one has the model call the stub host's `oac_echo` through the plugin's MCP proxy. The stub offers no `exec` and the turn has no host shell. The plugin therefore starts cursor-agent in its read-only (ask) mode, and there the model sometimes declines an MCP tool it cannot prove is read-only.

**Approach:** Give the two turns the shape of a default OpenClaw run. The stub host also offers its `exec` (`startStubMcpHost({ execTool: true })`), and the turn passes `HOST_SHELL_ARG`, so the CLI runs in its acting mode. No assertion changes. The tests check the proxy (targets, headers, refusal between turns) and the stream (deltas before the result, one row per tool call), not the mode rule. The ask-mode rule keeps its own tests (#102).

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion of the two tests stays as it was, and they still need the stub tool call to go through the proxy.

**Never:** Change the plugin's mode choice or prompt notes. Never retry inside a test.

## Implementation Notes

Oneshot, test-only (no CHANGELOG line).

- Evidence (HEAD, `--retry=0`, cursor-agent 2026.11.11 pinned, OpenClaw 2026.11.13): P7 failed 2 of 3 runs and P3 failed 2 of 3 runs (`expected ['read'] to include 'mcp__openclaw__oac_echo'`). With `OAC_DEBUG=1` the model's thinking reads that ask mode forbids tools that are not read-only and that it cannot confirm the MCP tool is read-only, so it does not call it.
- Rejected alternatives, measured the same way:
  - `annotations.readOnlyHint: true` on the stub tool: 3 of 4 passed.
  - A prompt sentence saying the offered OpenClaw tools stay usable in read-only mode: 4 of 5 passed.
  Both were reverted.
- `test/live/mcp-proxy.live.test.ts` (P7, the proxy case): both stub hosts take `{ execTool: true }`, and the turn args add `HOST_SHELL_ARG` after the MCP args. The per-turn call checks read only the `oac_echo` calls (`rpc.params.name === STUB_TOOL`), because the host now also serves `exec`. The second host must still get no call of any tool.
- `test/live/streaming.live.test.ts` (P3, the proxy case): the same.
- Ledger: #129 and #130, family `ask-mode-mcp-tools`, tier live, `reproduces = true`.
- `MEMORY.md`: the cause, the alternatives tried, and the owner follow-up.
- Follow-up for the owner (not built): a real turn on a restricted profile (no `exec`, no mutating tool) runs in the same read-only mode, where the model may decline OpenClaw's MCP tools too.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 3 findings — patch 2, dismissed 1
- findings:
  - `[patch]` (11) P7 took `toolCalls()[0]` of the host, which could be an `exec` call now that the stub also offers `exec`. Changed: the checks read the `oac_echo` calls only (`rpc.params.name === STUB_TOOL`) before taking the first of each turn. `hostTwo.toolCalls()` stays unfiltered (no call of any tool).
  - `[patch]` (12) 4 of 4 and 3 of 3 were too small to back "every try". Rerun after (11): P7 5 of 5 and P3 5 of 5 at `--retry=0`. That makes P7 9 of 9 and P3 8 of 8 first tries in acting mode.
  - `[dismissed]` P3's `isError` path when a native tool is denied: the prompt asks for a native read and the MCP call only, never a write or a command, so no denied native tool is expected. The next release run (round 4) will show it.
- The ledger entries #129 and #130 and the P7/P3 MEMORY note moved from the ticket-50 commit into this ticket's commit (finding 1 of backlog 50).

## Verification

**Commands:**
- With `OPENCLAW_ALL_CLI_LIVE=1`, SPIKE_DIR `.regression/openclaw-2026.11.13`, and `CURSOR_AGENT_BIN` the pinned 2026.11.11 build:
  - `npx vitest run test/live/mcp-proxy.live.test.ts -t "reaches the opening target" --retry=0` -- expected: green on every run
  - `npx vitest run test/live/streaming.live.test.ts -t "delivers deltas over time" --retry=0` -- expected: green on every run
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Before (HEAD): P7 1 of 3 passed and P3 1 of 3 passed on the first try.
- After: P7 4 of 4 and P3 3 of 3 passed on the first try.
- After review patch (11), `--retry=0`: P7 5 of 5, P3 5 of 5.
- `scripts/ci-check.sh` green (one run for the wave; see ticket 50's plan).

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree (fix wave after release dry run 46680316375). The coordinator ran a quick review: two findings were fixed as patches by the same implementer and one was dismissed (see Review Triage Log). P7 passed 5 of 5 and P3 5 of 5 at `--retry=0` after the patch, and `scripts/ci-check.sh` is green on the final tree. Status done.
