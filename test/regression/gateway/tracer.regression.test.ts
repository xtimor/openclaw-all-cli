import { expect, it } from "vitest";
import { replyLines } from "../../live/harness.ts";
import {
  REGRESSION_TIMEOUT_MS,
  chatMessageText,
  chatSend,
  describeRegression,
  explicitKey,
  gatewayAgentTurn,
  promptText,
  runOutput,
  shortId,
  useRegressionGateway,
} from "../harness.ts";

// The tracer of the Gateway tier: the packed plugin in a fresh OpenClaw answers one plain turn through a real
// Gateway, over `openclaw agent` and over `chat.send` (the Control UI's path), with fake-cursor-agent as the CLI.
// Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway tier tracer: a plain turn through the packed plugin", () => {
  const file = useRegressionGateway("tracer", { store: false });

  const prompts = () => file.fakeLines().filter((entry) => entry.method === "session/prompt");
  // OpenClaw wraps the user's message: a timestamp before it on the `openclaw agent` path, and its own
  // messaging hints after it on both paths. The message is the end of exactly one line of the prompt.
  const messageLines = (text: string, message: string) => text.split("\n").filter((line) => line.trimEnd().endsWith(message));

  it(
    "answers `openclaw agent` through the Gateway with the CLI's reply",
    async () => {
      const nonce = `tracer${shortId()}`;
      const message = `say:${nonce}`;
      const before = prompts().length;
      const run = await gatewayAgentTurn(file.gateway.port, `regression-tracer-${nonce}`, message);
      const output = runOutput(run);
      expect(run.status, output).toBe(0);
      expect(replyLines(run.stdout), output).toEqual([nonce]);
      const sent = prompts().slice(before);
      expect(sent, output).toHaveLength(1);
      expect(messageLines(promptText(sent[0]!), message), promptText(sent[0]!)).toHaveLength(1);
    },
    REGRESSION_TIMEOUT_MS,
  );

  it(
    "answers `chat.send` with exactly one final chat frame",
    async () => {
      const nonce = `tracer${shortId()}`;
      const message = `say:${nonce}`;
      const before = prompts().length;
      // The session key carries no nonce, so the nonce can only come from the reply.
      const sent = await chatSend(file.gateway.port, explicitKey(`regression-tracer-${shortId()}`), message);
      const seen = JSON.stringify(sent.seen, null, 1);
      expect(sent.runId, seen).toBeTypeOf("string");
      const finals = sent.frames.filter((frame) => frame.payload?.state === "final");
      expect(finals, seen).toHaveLength(1);
      expect(finals[0]!.payload?.message, seen).toBeDefined();
      const text = chatMessageText(finals[0]!.payload.message);
      expect(text.split(nonce).length - 1, seen).toBe(1);
      expect(sent.frames.some((frame) => frame.payload?.state === "error"), seen).toBe(false);
      const prompted = prompts().slice(before);
      expect(prompted, seen).toHaveLength(1);
      expect(messageLines(promptText(prompted[0]!), message), promptText(prompted[0]!)).toHaveLength(1);
    },
    REGRESSION_TIMEOUT_MS,
  );
});
