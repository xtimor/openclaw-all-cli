---
title: "On OpenClaw 2026.11 the one-shot hung-turn check never exits"
type: 'bugfix'
ticket: '49'
created: '2026-12-01'
status: in-review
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
