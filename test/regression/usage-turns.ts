import { gatewayCall } from "./harness.ts";

/**
 * The usage turns of the #40 and #97 checks, shared by the Gateway tier (gateway/context-usage.regression.test.ts: the
 * session row's reading) and the UI tier (ui/context-tile.regression.test.ts: the chat's context tile). Each turn of a
 * case answers with its own ACP usage (`[[usage:<json>]]`) on the 256k model below.
 */

/** The listing row of the model the usage turns run on (cursor-agent `session/new`), with its own 256k window. */
export const USAGE_MODEL_ROW = { modelId: "grok-4.7[context=256k,reasoning_effort=high]", name: "Grok 4.7" };
/** That model's ID in the catalog, and its window. */
export const USAGE_MODEL = "grok-4.7";
export const USAGE_WINDOW = 256_000;

/** ACP usage of a plain turn: one model request, its prompt mostly cached. */
export const plainUsage = (input: number, cacheRead: number, output: number): Record<string, number> => ({
  inputTokens: input,
  cachedReadTokens: cacheRead,
  outputTokens: output,
  totalTokens: input + cacheRead + output,
});

/**
 * #40: a tool-heavy Cursor turn reports usage summed over every model request (the cached prompt counted once per request),
 * and OpenClaw read that sum as the context size ("5.6M of 256k"): a plain turn, that turn, a plain turn.
 */
export const SUMMED_TURNS: Array<Record<string, number>> = [
  plainUsage(5_074, 10_240, 31),
  { inputTokens: 100_000, cachedReadTokens: 5_400_000, outputTokens: 86_800, totalTokens: 5_586_800 },
  plainUsage(5_200, 10_400, 40),
];

/**
 * #97 (incomplete fix of #40): a turn with fewer requests than the one before reports a smaller sum, and the reading went
 * down although the conversation only grew: a plain turn, a tool-heavy one, a plain one.
 */
export const FALLING_TURNS: Array<Record<string, number>> = [
  plainUsage(5_074, 10_240, 31),
  { inputTokens: 10_000, cachedReadTokens: 90_000, outputTokens: 900, totalTokens: 100_900 },
  plainUsage(5_300, 10_500, 50),
];

/**
 * The session row of `key` (`sessions.list`): its context reading as the Control UI tile reads it (`totalTokens`), the row,
 * and its token and context fields for evidence.
 */
export function sessionReading(port: number, key: string): { reading: number | undefined; row: Record<string, unknown> | undefined; fields: Record<string, unknown> } {
  const listed = gatewayCall(port, "sessions.list", {});
  const row = ((listed?.sessions ?? []) as Array<Record<string, unknown>>).find((session) => session.key === key);
  const fields = Object.fromEntries(Object.entries(row ?? {}).filter(([field]) => /token|context/i.test(field)));
  return { reading: typeof row?.totalTokens === "number" ? row.totalTokens : undefined, row, fields };
}
