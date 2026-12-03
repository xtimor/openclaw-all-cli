---
id: 72
type: bug
title: "On OpenClaw 2026.12.1 a GPT collector child with an outputSchema sometimes answers without calling structured_output"
parent: none
covers: []
after: [71]
assignee: ""
refined: true
hitl: false
risk: medium
severity: P2
---

# On OpenClaw 2026.12.1 a GPT collector child with an outputSchema sometimes answers without calling structured_output

## Description

Release dry run 46946051579 (round 8, main 0ba346c) found the live scenario `structured-output.live.test.ts > #75: a collector child with an outputSchema on cursor-cli/gpt-5.5 answers through structured_output and ends done` flaky on OpenClaw 2026.12.1: the first try failed, the retry passed. Issue #154. The first try's evidence: `{"model":"cursor-cli/gpt-5.5","collectorCompletion":{"status":"failed","schemaError":"structured_output was not called","usage":{"inputTokens":12834,"outputTokens":136}}}`. This is the #75 symptom (the GPT child answered without the tool), so the #75 fix (and backlog 40's ordering of the #75 sentence) is not reliable on every turn. A flake counts as a bug (owner rule).

## Reproduction

- The live row alone on 2026.12.1, a handful of runs with `--retry=0` (each costs about 13k input tokens of the owner's Cursor quota; run only this row).

## Cause Hypothesis

The model sometimes ignores the instruction to call `structured_output`. Unknown whether the instruction reaches the child as intended on 2026.12.1 (history replay and the new continuity note changed the prompt in backlog 66/69), or whether the model simply ignores it. To be confirmed from the prompt the child got before any fix.

## Acceptance Criteria

1. **Cause known**
   **Given** the #75 scenario on 2026.12.1
   **When** it is investigated
   **Then** the plan records, with evidence (the prompt the child received, its reply), why a try can end without `structured_output`.
2. **Fixed in the plugin when the plugin can fix it**
   **Given** a collector child turn with an outputSchema that ends without a `structured_output` call
   **When** the fix is in
   **Then** the plugin makes the call reliable (for example a stronger or better placed instruction, or one bounded follow-up in the same turn asking for the call), covered by unit tests with the fake cursor-agent, and the live row passes 5 of 5 with `--retry=0`.
3. **Not weaker**
   **Given** the changed files
   **When** a reader compares them with HEAD
   **Then** no assertion is removed, loosened, or skipped.

## Boundaries

- Must not change: the tests' assertions.
- Live runs: only the affected rows (#75 and bug 40), never whole live files.
- Never print or log CURSOR_API_KEY.

## References

- issue — #154 (and #75, backlog bug 40)
- source — release dry run https://github.com/xtimor/openclaw-all-cli/actions/runs/46946051579, job "live / live (latest = 2026.12.1)"
- code — test/live/structured-output.live.test.ts, test/regression/ledger.toml (#75, bug 40)
- docs — docs/agents/implement.md, Regression issues

## Notes

- Regression finding: fixed at once, no triage (owner decision 2026-11-28).
- Decision: the no-call case from CI ("structured_output was not called") did not recur in 10 local live runs (8 of the #75 row on gpt-5.5: 2 on HEAD, 6 with the fix; 2 of the bug 40 row). It has no prompt or reply evidence beyond the CI record. The follow-up that guards it is covered only by fake cursor-agent tests, and the next release dry run is its live check. The cause found and fixed with evidence is the other failure: the model called the tool and then ended with an empty message (plan, Implementation Notes).
