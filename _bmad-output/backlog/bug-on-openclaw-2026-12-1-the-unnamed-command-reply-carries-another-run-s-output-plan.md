---
title: "On OpenClaw 2026.12.1 the #76 unnamed-command reply carries the output of another run of the script"
type: 'bugfix'
ticket: '73'
created: '2026-12-03'
status: done
baseline_revision: '82f5c7312e3ca5e38ec0a869bd4d79d9cee0f974'
route: 'oneshot'
route_source: 'coordinator'
risk: 'medium'
review: 'quick'
review_source: 'coordinator'
lenses_ran: ['quick']
review_loop_iteration: 1
followup_review_recommended: false
context: [bug-on-openclaw-2026-12-1-the-unnamed-command-reply-carries-another-run-s-output.md]
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** In release dry run 47011846605 the live #76 row failed its first try on OpenClaw 2026.12.1: the reply quoted `out:d90a...` while the marker file the same script writes held `3669...`, so the script ran more than once in the turn and the reply quoted another run. Issue #156.

**Approach:** First find out with evidence whether one model call can execute the command twice (plugin MCP proxy, stopped-call handling, host exec) or whether the model ran it twice. A double execution is fixed in the plugin with fake-agent unit tests. If it is the model, make the scenario's prompt or the plugin's note unambiguous without loosening any assertion, and show the row 5 of 5.

</intent-contract>

## Boundaries & Constraints

**Always:** Every assertion stays as on HEAD. Live runs only for the affected rows.

**Never:** Skip, retry-wrap, or loosen an assertion. Print or log CURSOR_API_KEY.

## Implementation Notes

**Cause: the model ran the script again; one call never ran it twice.** Instrumented live runs of the #76 row on OpenClaw 2026.12.1 (HEAD 82f5c73, cursor-agent 2026.11.11, model Auto; uncommitted instrumentation: a line in the script body that appends each run's secret, time, pid and parent command to `<marker>.runs`; an env-gated request/response log in `src/core/mcp-proxy.ts`; an env-gated dump of every ACP line in `test/live/turn-meter.mjs`; the turn's reply and tool summary). Four runs, all green on HEAD:

| Run | Model `tools/call`s (in order) | Script runs | Reply | Marker |
| --- | --- | --- | --- | --- |
| 1 | `exec bash unnamed-0.sh` | 1 (`6220...`) | `6220...` (thought: "seems truncated or it's just a session id") | `6220...` |
| 2 | `exec bash unnamed-0.sh` | 1 (`d6d0...`) | `out:d6d0...` (thought: "seems truncated or unusual") | `d6d0...` |
| 3 | `exec bash unnamed-0.sh` | 1 (`d349...`) | `out:d349...` | `d349...` |
| 4 | `exec` (`a8f7...`), `process poll sessionId=a8f763edfb9d94a2`, `exec unnamed-0.sh` again (`638e...`), `process poll sessionId=638e...`, `file_fetch` (failed), `exec "cat script; run script"` (`ca11...`) | 3 | `out:ca11...` (thought: "The first successful run of the script alone printed out:a8f7... The combined command output was out:ca11...") | `ca11...` |

In run 4 the model took the script's output (`out:` and 16 hex digits) for a process handle, polled OpenClaw's `process` with it, got "Process a8f7... is no longer tracked ... rerun it if still needed", and ran the script twice more; it then chose which run to quote. It quoted the last one there; the CI try quoted an earlier one (`d90a...` against the marker's `3669...`), which is the same behaviour with the other choice. Doubt about the output showed in 3 of 4 runs.

**What the evidence rules out.** Every run of the script in the `.runs` logs matches one `tools/call` the model sent (same count, each its own JSON-RPC id and its own `bash -c` parent with OpenClaw's shell snapshot wrapper), and each `tools/call` reached the host once. The proxy forwards a request with one `fetch` and no retry or replay (`src/core/mcp-proxy.ts`; Node's fetch does not resend a POST); the only code that answers a call itself is the 55 s deadline, and every call here ended in under 1 s (the CI #76 row took 38 s for both tries), so no stopped call. The plugin never resends a prompt after a tool started (`retryable` is cleared once a tool call is seen, `src/transports/acp/session.ts`), and the CI turn ended with status 0 and one reply, so no host retry of the run. Each `ask` uses a new session id, so the 2026.12.1 history replay (backlog 66) has no earlier turn to replay, and the new process gets a new proxy. Real `process` handles are slugs (`createSessionSlug`: `swift-reef`), so nothing the host returned was a handle.

**Fix.** The plugin's exec sentence (`shellNote`, `src/core/turn-prompt.ts`, first prompt of a process whose turn offers `exec`) now says a finished `exec` call returns the command's own output, even when it is short or looks like an ID, to report it as it is and not to run the command again to check it; with `process` offered it polls only the session `exec` names for a command still running. OpenClaw 2026.12.1's own exec description says "output text alone is not a process handle", but the model still mixed them up. The test's prompt and assertions are unchanged.

Decision: fix it in the plugin's sentence, not in the row's prompt. A command with side effects that runs two or three times is a user-facing harm in any chat, not a test artefact; a row prompt saying "once" would hide it in the test only and leave the scenario less like a user's ask.

Tests: `test/shell-hint.test.ts` (the sentence with and without `process`), `src/core/mcp-proxy.test.ts` (a `tools/call` reaches the host exactly once, also when the host drops the connection). The three new shell-hint tests are red on 82f5c73's `turn-prompt.ts` (checked out temporarily, then restored) and green after the fix. Ledger: family `native-tools-note` (#76's, since the fix is in #76's shell sentence); every #156 test is `reproduces = false` (the ledger refuses `true` for a unit test of a live-tier bug, and the live row was never red here), with a `no_test_reason` that names the run 4 evidence.

Decision: built, not blocked, although the #76 row was never red here. `docs/agents/implement.md` (Regression issues, item 3) blocks a flaky issue that is not red in up to three runs, but the defect behind the CI failure, the model running the command again in one turn, did reproduce on 82f5c73: in instrumented run 4 the script ran 3 times from 3 model `exec` calls (evidence: `/tmp/claude-0/-home-user/dba011f6-c1a7-56f4-a138-c2dc24c37630/scratchpad/b73-evidence/run4.txt`, and the table above). Only the quote the assertion checks happened to match the last run there. Running a command with side effects more than once harms users, so the observed cause is fixed, as for #136 and #152 (a cause shown by evidence, not a red row), and as the owner accepted regression fixes being built at once (2026-11-28). Docs: `docs/providers/cursor.md`, the P8 note in `src/adapters/cursor/manifest.ts`, the parity matrix.

## Verification

All on this host, OpenClaw 2026.12.1 (installed in `/dev/shm`, symlinked into `.regression/openclaw-2026.12.1`), cursor-agent 2026.11.11-b912975 behind the turn meter, only the #76 row (`-t '#76' --retry=0 test/live/exec-tool.live.test.ts`).

- Investigation on HEAD 82f5c73 with the instrumentation above: 4 live runs, 4 passed; run 4 showed the cause (3 script runs, 3 model `exec` calls, 2 `process` polls with the output as a handle). The red CI try did not recur as a failure in these runs (the model quoted the last run there).
- After the fix, with the committed test file (no instrumentation in it or in the plugin; only an uncommitted ACP dump in the turn meter to count calls): **5 of 5 passed** with `--retry=0` (35.5 s, 42.5 s, 34.4 s, 34.3 s, 30.2 s). Each turn made exactly one `exec` call and no `process` call; in 3 of 5 the model doubted the output and its thought cited the new sentence ("report the raw output of a finished `exec` call as-is, even if it looks like an ID ... should not rerun the command").
- `npm run typecheck`: passed. `npm test`: 80 files passed, 38 skipped; 2415 tests passed, 118 skipped.
- `scripts/regression.sh gateway --openclaw 2026.12.1`: 14 files passed; 29 tests passed, 3 skipped.
- `scripts/ci-check.sh`: all checks passed (plan gate, typecheck, unit tests, build, package allowlist, pack, install smoke: `status=loaded cliBackendIds=["cursor-cli"]`).
- Not run: the rest of the live tier (owner's quota: only the affected row), the UI tier (no UI change).
- Assertions: `test/live/exec-tool.live.test.ts` is unchanged against HEAD; no assertion is removed, loosened or skipped anywhere.

## Review Triage Log

Quick review (coordinator), iteration 1; all four findings accepted and patched:

1. Accepted, patched: the `it.each` titles in `test/shell-hint.test.ts` collided (`%s` took only the first spread argument, so both read "(tools exec)"); each case now passes one array and the title uses `%j` (`["exec","process"]`, `["exec"]`). Assertions unchanged.
2. Accepted, patched: a `Decision:` line for building without a red row (Implementation Notes, and the ticket's Notes).
3. Accepted, patched: the live #76 row is `reproduces = false` with a `no_test_reason`; the shell-hint tests were confirmed red on 82f5c73's `turn-prompt.ts`, but the ledger refuses `reproduces = true` for a unit test of a live-tier bug, so they stay `false` and the entry's comment records the red/green check; the `mcp-proxy` once-only test stays `false`.
4. Accepted, patched: family `native-tools-note` instead of `exec-reply-fidelity`.

## Auto Run Result

Done. Cause: the model (Auto) took the script's short output for a process handle, polled `process`, and ran the script again (3 runs in one turn on 82f5c73), then quoted one run; one call never ran twice. Fix: the plugin's exec sentence says a finished `exec` call returns the command's own output and not to run the command again to check it. Live #76 row 5 of 5 with `--retry=0` after the fix (no live run after the review patches, which touch only test titles, the ledger and records); `npm test`, typecheck, the 2026.12.1 Gateway tier and `scripts/ci-check.sh` green.
