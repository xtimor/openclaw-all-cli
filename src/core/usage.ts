import type { CliAdapter, NormalizedUsage, UsageQuery } from "./ports.ts";

const count = (value: number | undefined): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The context size OpenClaw actually reads off a turn's usage: `input + cacheRead + cacheWrite`
 * (see `test/host-contract.test.ts`). `output` is excluded: it is generated tokens, not context the
 * model saw, and it varies independently of the turn's request count, so comparing raw `total`
 * (which includes it) against an earlier total is not the same as comparing what the tile actually
 * shows.
 */
export function contextReading(usage: NormalizedUsage): number {
  return count(usage.input) + count(usage.cacheRead) + count(usage.cacheWrite);
}

/**
 * The usage of two prompts of one turn (the turn's prompt and its follow-up, #154), count by count. A count either
 * reports is kept; one neither reports stays unset.
 */
export function addUsage(first: NormalizedUsage, second: NormalizedUsage): NormalizedUsage {
  const sum: NormalizedUsage = {};
  for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
    if (first[key] !== undefined || second[key] !== undefined) sum[key] = count(first[key]) + count(second[key]);
  }
  return sum;
}

/**
 * Keeps a turn's usage from being read as a context size it cannot be (issue #40), and keeps that
 * reading from ever falling while the conversation only grows (issue #97). OpenClaw reads a CLI
 * turn's `input + cacheRead + cacheWrite` (`contextReading` above) as the context the model saw,
 * but a CLI reports sums over every model request of the turn, so a turn with tool calls counts the
 * cached prompt once per request. When the reading plus `output` (or `total`) exceeds the session's
 * `ceiling`, no single request could have held it: `total` is dropped and the usage is marked
 * `contextUnknown`. The same thing happens when `previousReading` — the highest `contextReading`
 * already accepted for this session — is given and this turn's own `contextReading` is lower: a
 * turn with fewer round trips than the one before it can still be a correct sum, just not a context
 * size that ever decreases, so it is withheld rather than read as a drop. Input, output, and cache
 * counts always stay as reported.
 *
 * A turn that called a tool (`toolCalls` above 0) made at least two model requests: one asked for
 * the call and a later one read its result. Its counts are such a sum, so they are withheld the same
 * way, with or without a ceiling (issue #132). After a CLI turn, OpenClaw compacts a session
 * whose reading passes the session's budget (`runCliTurnCompactionLifecycle`, `cli_budget`). A tool
 * turn's sum can pass that budget while each of its requests stayed far below it, and the compaction
 * then replaced the CLI's chat with a summary, or failed the turn where it could not run (issue #133).
 * A withheld turn is no reading, so the caller does not
 * raise `previousReading` from it: a later plain turn below that sum is accepted.
 *
 * A turn with no tool call is returned as is without a usable ceiling, or within the ceiling and not
 * below `previousReading`.
 */
export function boundTurnUsage(usage: NormalizedUsage, ceiling: number | undefined, previousReading?: number, toolCalls = 0): NormalizedUsage {
  const summed = toolCalls > 0;
  const bounded = ceiling !== undefined && Number.isFinite(ceiling) && ceiling > 0;
  if (!summed && !bounded) return usage;
  const reading = Math.max(contextReading(usage) + count(usage.output), count(usage.total));
  const ownReading = contextReading(usage);
  const fellBelowAcceptedHigh = previousReading !== undefined && ownReading > 0 && ownReading < previousReading;
  if (!summed && reading <= (ceiling as number) && !fellBelowAcceptedHigh) return usage;
  const { total: _dropped, ...counts } = usage;
  return { ...counts, contextUnknown: true };
}

/**
 * Asks the adapter for a finished turn's usage (see `CliAdapter.readUsage`). Never fails the
 * turn: no port, an already aborted signal, a throw, or an abort while waiting all mean no usage.
 * The adapter owns the timers; the core only stops waiting when the turn is aborted.
 */
export async function readTurnUsage(
  adapter: CliAdapter,
  query: UsageQuery,
  warn: (message: string) => void,
): Promise<NormalizedUsage | undefined> {
  if (!adapter.readUsage || query.signal?.aborted) return undefined;
  const { signal } = query;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const report = await Promise.race([adapter.readUsage(query), aborted]);
    if (!report) return undefined;
    if (report.warning) warn(report.warning);
    return report.usage;
  } catch {
    return undefined;
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}
