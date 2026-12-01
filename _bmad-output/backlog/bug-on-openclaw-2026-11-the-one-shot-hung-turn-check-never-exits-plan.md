---
title: "On OpenClaw 2026.11 the one-shot hung-turn check never exits"
type: 'bugfix'
ticket: '49'
created: '2026-12-01'
status: done
baseline_revision: '7855b422828bc9ca14f11c88a035eb7e1a6acdee'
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

**Problem:** On OpenClaw 2026.11.x a one-shot `agent --local` turn that the host's CLI watchdog ended never exits: the host queues a follow-up turn for the timeout and the process waits for it, so the hung-turn check of `operations.live.test.ts` fails on its time bound.

**Approach:** On >= 2026.11 run the turn through an isolated Gateway (where the follow-up turn runs as in production), keep every assertion, and add one that fits the Gateway: the hung turn's own process must be gone within 20 s, and no process of the fake may remain once the Gateway stops. 2026.10 keeps the one-shot path.

</intent-contract>

## Boundaries & Constraints

**Always:** The 120 s bound, the timeout-in-output check and the no-process-left check stay; each try has its own marker, fake log and session.

**Never:** Plugin code changes; skip the check on 2026.11.

## Implementation Notes

Oneshot: one live test.

- Host evidence (fake agent, isolated host, 2026-12-01): on 2026.11.10 and 2026.11.13, after `cli watchdog timeout ... reason=timeout` the CLI runner calls `enqueueSessionEventForHost` with an "[OpenClaw exec completion]" turn; the `--local` process logs "Waiting for 1 background task to finish", runs that turn on a new warm fake process and never closes the CLI live session, so it stays up (killed by the test after its bound). On 2026.10.3 the process exits within the bound. A plugin cannot end the host's background task; through a Gateway the follow-up turn is ordinary and its warm process belongs to the Gateway.
- `fakeShim(name, marker, log?)`: with `log` the shim exports `FAKE_CURSOR_LOG`, so the fake logs each message with its pid.
- The test: `tryStamp = Date.now()` for marker, log and session; `openclawAtLeast2026_11() ? await newGateway() : undefined`; through a Gateway the client prints only "CLI produced no output for 9s and was terminated." and the host's `cli watchdog timeout` / `reason=timeout` lines are in the Gateway console log (`gatewayLogs`), which holds this turn only, so the timeout check reads client output plus that log. Gateway path: the pid that got the `[[hang]]` prompt (from the fake log, exactly one) must be gone within 20 s, then `gateway.stop()` and no `--oac-marker` process within 20 s. `--local` path unchanged.
- No CHANGELOG line: tests only.

## Review Triage Log

### 2026-12-01 — Quick review (coordinator), patch round 1
- verdicts: 3 findings — patch 3
- findings:
  - `[patch]` The Gateway path appended the whole Gateway log (start, plugin load, health), so the `time`/`timeout` checks could pass on unrelated lines. Changed: only the log written after the turn started is read (byte offset taken before `ask`), without color codes, and the Gateway path also requires the host's own watchdog line for this turn: `cli watchdog timeout: provider=cursor-cli` with `session=<this try's id>` (the 2026.11 template, `cliBackendLog.warn` in the CLI runner).
  - `[patch]` Gateway start (up to 120 s) plus `ask`'s 280 s kill exceeded the 300 s test timeout, so a hanging client hit Vitest's timeout before the 120 s bound could report. Changed: `ask` takes a `timeoutMs`; the check passes 130 s (both paths), and the test timeout is 360 s (start, turn, waits and stop).
  - `[patch]` Reading the fake's log threw ENOENT when the fake never started. Changed: an absent log reads as empty (blank lines dropped), so `expect(hung).toHaveLength(1)` fails with its own message.

## Verification

**Commands:**
- `PATH=<fakebin>:$PATH OPENCLAW_ALL_CLI_LIVE=1 SPIKE_DIR=<isolated 2026.11.13> npx vitest run test/live/operations.live.test.ts -t "hung turn"` -- expected: pass
- the same on 2026.10.3 -- expected: pass (the `--local` path)
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-01, this worktree):**
- Offline (fake agent, isolated host): 2026.11.13 Gateway path passed; 2026.10.3 `--local` path passed.
- `LIVE_TESTS="test/live/operations.live.test.ts -t hung" scripts/regression.sh live --openclaw <v>`: the hung-turn check passed on 2026.11.13 and on 2026.10.3. The filter also ran "stops a hung model listing": passed on 2026.10.3, failed on 2026.11.13 with "listed no cursor-cli model in 90 s" (the empty 2026.11.13 catalog, not this ticket; see MEMORY.md).
- `scripts/ci-check.sh` green (plan gate "no plan became finished", typecheck, `npm test` 79 files passed and 35 skipped, 2374 tests passed and 114 skipped, build, allowlist, pack, install smoke `status=loaded`).
- `scripts/regression.sh gateway --openclaw 2026.11.13`: 11 files passed, 24 tests passed, 4 skipped.
- After review patch round 1 (2026-12-01): `LIVE_TESTS="test/live/operations.live.test.ts -t hung.turn" scripts/regression.sh live --openclaw <v>` (fake agent, no Cursor turn): passed on 2026.11.13 (Gateway path, 41 s, watchdog line for the session found) and on 2026.10.3 (`--local` path, 29 s); Vitest exited by itself both times.

## Auto Run Result

- 2026-12-01: built by an implementer subagent in a worktree; context-free quick review (workflow.quick_lenses) by the coordinator; every finding triaged as patch and fixed by the same implementer (see Review Triage Log); `scripts/ci-check.sh` green on the final tree (2382 passed, 114 skipped). Status done. The workflow-side behavior (timeout, cancel-time upload, bounded run) is confirmed by the next release dry run.
