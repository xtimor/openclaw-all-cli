---
id: 66
type: bug
title: "On OpenClaw 2026.12.1 five live checks expect the host to refuse history across a model switch, which it now replays"
parent: none
covers: []
after: []
assignee: ""
refined: true
hitl: false
risk: low
severity: P2
---

# On OpenClaw 2026.12.1 five live checks expect the host to refuse history across a model switch, which it now replays

## Description

Release dry run round 6 (run 46855260646, main 405597f) was the first live run on OpenClaw `latest` 2026.12.1. Five live checks failed on every try:

- `history-continuity.live.test.ts` (a) "expected false to be true" (#144): the switched turn did not call `sessions_history`.
- (d) "step (a) must run first" (#145): it needs (a).
- (b) "expected false to be true" (#146): no `sessions_history`, and no `reason=auth-unknown` in the host log.
- `session-resume.live.test.ts` "resumes through the real OpenClaw, and fails a chat Cursor lost as session_expired": "expected +0 not to be +0" (#147): the turn on a lost chat exited 0.
- `success-signal.live.test.ts`: "no usable try in 3", each try "A's tool summary lacks mcp__openclaw__sessions_history" (#148).

All five expect the host to refuse its history when a session switches to `cursor-cli` and has no known Cursor account. OpenClaw 2026.12.1 replays the transcript into the new Cursor chat instead.

## Reproduction

- `NODE_USE_ENV_PROXY=1 OPENCLAW_ALL_CLI_LIVE=1 npx vitest run test/live/session-resume.live.test.ts --retry=0 -t 'resumes through the real OpenClaw'` on main 405597f, OpenClaw 2026.12.1: red, "expected +0 not to be +0".
- Three `openclaw agent --local` turns on one session, with the chat deleted before the third: the host logs `CLI session failed, clearing before fresh retry: ... reason=session_expired`, then `cli session recovery retry: provider=cursor-cli reason=session_expired`. It opens a new chat that holds its history prompt ("Continue this conversation using the OpenClaw transcript below as prior session history."), and the reply is the code word.
- The CI transcript of (a) shows the history prompt in the prompt Cursor got.
- Gateway tier with the fake cursor-agent: an API turn, then a `cursor-cli` turn, without and with a pasted `cursor-cli` profile. On 2026.12.1 the fake's new chat gets the history prompt with the earlier turn's text, and the host logs no `history refused across auth boundary`.

## Cause Hypothesis

A host change, not a plugin defect.

- OpenClaw 2026.11.x (`prepareCliHistoryBoundary`) replays history only into a session whose boundary is known, with an auth fingerprint. Otherwise it logs `history refused across auth boundary: reason=auth-unknown`.
- OpenClaw 2026.12.1 (`admitCliHistoryAccount`) replays history when the session is not mixed and the known fingerprint is missing or equal to the current one. A switch from an API model, with or without a profile, now gets the history prompt.
- A lost chat now has a history prompt too, so the host's fresh retry (which needs one) runs and answers.

The plugin's part is unchanged and still right: it reports the lost chat as `session_expired`, and it adds its continuity note to the first prompt of a fresh chat.

## Acceptance Criteria

1. **Per version**
   **Given** each of the five checks
   **When** it runs on OpenClaw 2026.12.1
   **Then** it passes and asserts the new rule: one new chat holds the host's history prompt with the earlier fact, the host logs no refusal, and the reply carries the fact. For the lost chat it asserts the session_expired lines, the recovery retry, the reply, and one fresh chat with the history prompt.
2. **Older versions unchanged**
   **Given** the same checks
   **When** they run below 2026.12.1
   **Then** they assert exactly what they asserted before: `sessions_history`, no history prompt, `auth-unknown`, and a failed lost-chat turn.
3. **Gateway proof**
   **Given** a Gateway scenario with the fake cursor-agent
   **When** it runs on 2026.12.1 and below
   **Then** it shows the history prompt from 2026.12.1 on, and the refusal below it, without and with a profile.
4. **Not weaker**
   **Given** the changed checks
   **When** a reader compares them with HEAD
   **Then** no assertion is removed, skipped or loosened for any version.
5. **Recorded**
   **Given** the regression ledger
   **When** a reader looks up #144 to #148
   **Then** they find the cause and the tests.

## Boundaries

- Must not change: the plugin, the (c) and (e) checks of history-continuity (#109, #122), and the UI tests.
- Never print or log CURSOR_API_KEY.

## References

- parent — none
- source — docs/agents/implement.md, Regression issues
- log — release run 46855260646, live tier on OpenClaw 2026.12.1
- docs — docs/providers/cursor.md, chat continuity across a model switch

## Notes

- Issue: #144
- Issue: #145
- Issue: #146
- Issue: #147
- Issue: #148
- Decision: one ticket for the five issues, because they share one cause (the host's 2026.12.1 history admission). #145 has no cause of its own: (d) needs (a).
- Decision: test-only fix of regression issues: an owner decision under implement.md Regression issues item 3. Why: OpenClaw changed its rule on purpose, and the plugin behaves correctly on both versions. The checks now assert each version's rule, with the version from `REPLAYS_SWITCH_HISTORY_FROM` in the live harness.
- Decision (quick review, 2026-12-02): the plugin's continuity note said other models' turns "are not in your context", and on 2026.12.1 the host's history prompt follows it with those turns. Backlog 69 makes the note true per host version.
- Decision (quick review, 2026-12-02): the live checks that the host replays history read the replayed history prompt from the new Cursor chat's store (`replayedHistories` in the live harness), not the whole store, which also holds the model's reply.
