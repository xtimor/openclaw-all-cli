---
title: "The exec-tool plain live test passes only on a retry: the reply retells the command's output instead of quoting it"
type: 'bugfix'
ticket: '68'
created: '2026-12-02'
status: done
baseline_revision: '405597fbc4161d0d807c78f16426525ce5f4f248'
route: 'oneshot'
route_source: 'coordinator'
risk: 'low'
review: 'quick'
review_source: 'coordinator'
lenses_ran: [quick]
review_loop_iteration: 1
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** The exec-tool plain row passed only on a retry in release dry run round 6 (run 46855260646, OpenClaw 2026.12.1, #149). The first reply held the workspace path but not the script's secret value. On HEAD it was red in 1 of 3 local `--retry=0` runs for the same reason ("I'll run that command with the OpenClaw exec tool and report its output." followed only by the path).

**Approach:** The cause is the row's stimulus, not the plugin. The relayed tool result holds the full output. The prompt asks for "what the command printed", and the model (Auto on 2026.12.1) retells it: in a probe of 8 turns with that prompt, 7 dropped the script's `out:` label. The row's prompt now asks for the output exactly as printed, character for character. It still names OpenClaw `exec` and the script. Every assertion stays.

</intent-contract>

## Boundaries & Constraints

**Always:** The assertions stay: the secret and the workspace in the reply, `mcp__openclaw__exec` called, the home's permissions unchanged.

**Never:** Change the plugin or the other rows' prompts (`runIt` stays). Print or log CURSOR_API_KEY.

## Implementation Notes

- `test/live/exec-tool.live.test.ts`, plain row only: the prompt is "Use the OpenClaw exec tool to run exactly this command: sh <file>\nThen reply with the command's output exactly as it printed it, character for character." A comment gives the reason (#149).
- Ledger #149: family `exec-reply-fidelity` (a new cause; #137, the bootstrap, was the earlier one on this row), tier live, `fixed = false`, the row `reproduces = true`.
- MEMORY: one line.
- Decision: no CHANGELOG line (test-only change).
- Decision: test-only fix of a regression issue: an owner decision under implement.md Regression issues item 3, as for #138. Why: the reply's wording is the model's; the tool result is complete.
- Open question: the CI reply also shows a backgrounded run polled with `process` and a second run. The new prompt targets the retelling. The local evidence is small: 8 of 8 probe turns with the new prompt held the value and the path, and 5 of 8 kept the `out:` label.

## Verification

**Commands:**
- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/exec-tool.live.test.ts --retry=0 -t 'runs a command through OpenClaw exec in the workspace'` on OpenClaw 2026.12.1 -- expected: red in 1 of 3 on HEAD, green 3 of 3 after
- `scripts/ci-check.sh` -- expected: green

**Results (2026-12-02, this worktree, OpenClaw 2026.12.1 in `.regression/live-2026.12.1`, pinned cursor-agent, `--retry=0`):**
- Before (HEAD): red in 1 of 3 runs; the reply held the workspace and not the secret.
- After: 3 of 3 green (104-109 s). Three earlier runs after the change failed only on the workspace assertion, with the secret quoted in every reply: the live state held `agents.entries.main` with the shared workspace, left by success-signal's `agents add` (OpenClaw 2026.12.1 writes the main agent's entry on `agents add`, and `agents delete` keeps it), so the file's `agents.defaults.workspace` was ignored. With that entry removed from the local state the row passed 3 of 3. CI ran exec-tool before success-signal, and its reply had the file's workspace. Backlog 70 fixes the leftover entry in the live files.
- `scripts/ci-check.sh` with the three tickets in the tree: all checks passed.
- Review pass (2026-12-02, the five tickets in the tree, OpenClaw 2026.12.1, `--retry=0`, one run each unless said): history-continuity (a), (d), (b) green (155 s); the session-resume row green (120 s); success-signal green (200 s); skills-system-prompt (e) green (179 s); after a main agent entry was made with `agents add` and `agents delete`, the exec-tool plain row green 3 of 3 (133-142 s); the #76 and call-limit rows green (253 s).
- Review pass: the Gateway tier on 2026.12.1: 14 files, 29 passed, 3 skipped (the auth-setup checks not yet shown on 2026.11+, as on HEAD); on 2026.10.3: 14 files, 29 passed, 3 skipped (version-gated: #132, #102, #80).
- Review pass: `scripts/ci-check.sh` passed ("All checks passed."; 2399 unit tests).

## Review Triage Log

- 2026-12-02, quick review pass 1 (coordinator): 2 items for this ticket.
  - Item 8: the leftover `agents.entries.main` makes exec-tool's setup depend on the file order. [patch] new ticket 70 (restore in every file that adds agents; exec-tool points an existing main entry at its own workspace); the plain row green 3 of 3 with the entry made beforehand by `agents add` and `agents delete`.
  - Item 9: keep the MEMORY line on `agents.entries.main`, recorded as fixed. [patch] the line is in backlog 70's commit and says fixed by backlog 70; this ticket's MEMORY note covers the prompt only.

## Auto Run Result

- 2026-12-02: built in a worktree in the fix wave after release dry run 46855260646. Status in-review: the coordinator runs the quick review.

## Auto Run Result (review pass 1)

- Status: done (2026-12-02). Review: quick pass 1 by the coordinator; items 8 and 9 patched through backlog 70 (see the log), no deferred items.
- Verification: the plain row green 3 of 3 at `--retry=0` in a state that held a main agent entry beforehand; ci-check passed ("All checks passed."; 2399 unit tests).
- Residual risks: the local evidence for the prompt change is small (8 probe turns per prompt).
