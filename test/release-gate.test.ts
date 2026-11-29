import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * scripts/release-gate.mjs (epic-regression-gate ticket 4.7): the gate between release.yml's `prepare` and `publish`.
 * Every row of the ticket's I/O matrix that the gate decides, through the pure `decide`, the `decide` command (env in,
 * gate.json, gate-notes.md, the summary and GITHUB_OUTPUT out, the exit code) and the `check` command release.sh runs.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "release-gate.mjs");
const gate = (await import(SCRIPT)) as {
  decide: (input: Record<string, unknown>) => {
    verdict: string;
    overridden: boolean;
    reason: string;
    notes: string;
    summary: string;
    line: string;
    totals: { seconds: number; tokens: number | null };
    tiers: Array<{ id: string; green: boolean; problems: string[] }>;
  };
  normalizeReason: (text: string) => string;
  duration: (seconds: unknown) => string;
  tierRows: (output: string, dir: string) => Array<Record<string, unknown>>;
};

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const REASON = "history-continuity (c) is OpenClaw's bug (#109 host half), not the plugin's";
const HISTORY_C = "history-continuity > (c) a lost cursor-cli chat gets the host's history prompt";

/** One version's result, as regression.yml's `results` output carries it. */
type Row = Record<string, unknown>;
const row = (version: string, requests: string[], result = "passed", extra: Row = {}): Row => ({ version, requests, result, seconds: 300, sha256: SHA, failed: [], ...extra });
const liveRow = (version: string, requests: string[], red = false, extra: Row = {}): Row =>
  row(version, requests, red ? "failed" : "passed", {
    tier: "live",
    seconds: 5150,
    tokens: { total: 8_464_981, input: 770, output: 51_549, cacheRead: 6_921_047, cacheWrite: 1_491_615 },
    tests: [
      { file: "exec-tool.live.test.ts", name: "runs a command", state: "passed", tries: 1, seconds: 20 },
      ...(red ? [{ file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3, seconds: 90, message: "expected log to contain reason=session_expired" }] : []),
    ],
    files: [{ file: "history-continuity.live.test.ts", result: red ? "failed" : "passed", tests: 4, tries: red ? 3 : 1, seconds: 300 }],
    failed: red ? [`history-continuity.live.test.ts > ${HISTORY_C}: expected log to contain reason=session_expired`] : [],
    ...extra,
  });

const greenRows = () => ({
  gateway: [row("2026.10.3", ["min"]), row("2026.10.34", ["extended-stable"]), row("2026.11.11", ["latest"])],
  ui: [row("2026.10.3", ["min"]), row("2026.10.34", ["extended-stable"]), row("2026.11.11", ["latest"])],
  live: [liveRow("2026.10.3", ["min"]), liveRow("2026.11.11", ["latest"])],
});
const SUCCESS = { unit: "success", gateway: "success", ui: "success", live: "success" };
/** The `versions` release.yml gives each tier call (GATE_<TIER>_VERSIONS). */
const EXPECTED = { gateway: ["min", "extended-stable", "latest"], ui: ["min", "extended-stable", "latest"], live: ["min", "latest"] };
const base = (over: Record<string, unknown> = {}) => ({
  tag: "v1.2.3",
  version: "1.2.3",
  sha256: SHA,
  tarball: "openclaw-all-cli-1.2.3.tgz",
  dryRun: true,
  checksSeconds: 250,
  jobs: { ...SUCCESS },
  rows: greenRows(),
  expected: EXPECTED,
  reason: "",
  ...over,
});
const liveRed = () => ({ ...greenRows(), live: [liveRow("2026.10.3", ["min"], true), liveRow("2026.11.11", ["latest"], true)] });

describe("release gate: decide", () => {
  it("all green: pass, no notes; the summary lists every tier and version with time and tokens, and the totals", () => {
    const d = gate.decide(base());
    expect(d.verdict).toBe("pass");
    expect(d.overridden).toBe(false);
    expect(d.notes).toBe("");
    expect(d.summary).toContain("**Passed.**");
    expect(d.summary).toContain("The publish dry run runs next.");
    expect(d.summary).toContain("| T1 unit (`scripts/ci-check.sh`) | - | - | passed | 4m 10s | - |");
    expect(d.summary).toContain("| T2 Gateway | 2026.10.34 | extended-stable | passed | 5m 0s | - |");
    expect(d.summary).toContain("| T3 Control UI | 2026.11.11 | latest | passed | 5m 0s | - |");
    expect(d.summary).toContain("| T4 live | 2026.10.3 | min | passed | 1h 25m 50s | 8,464,981 |");
    // 250 s of checks, 6 x 300 s, 2 x 5150 s.
    expect(d.totals).toEqual({ seconds: 250 + 1800 + 10300, tokens: 2 * 8_464_981 });
    expect(d.summary).toContain("Total: 3h 25m 50s of tier time");
    expect(d.summary).toContain("Cursor tokens 16,929,962");
    expect(d.summary).toContain(`sha256 \`${SHA}\``);
  });

  it("T1 red (prepare failed): red, no tier ran, the override does not help", () => {
    const d = gate.decide(base({ jobs: { unit: "failure", gateway: "skipped", ui: "skipped", live: "skipped" }, rows: { gateway: [], ui: [], live: [] }, reason: REASON }));
    expect(d.verdict).toBe("fail");
    expect(d.tiers.find((t) => t.id === "unit")!.green).toBe(false);
    expect(d.summary).toContain("**Red: nothing is published.**");
    expect(d.summary).toContain("| T2 Gateway | - | - | not run | - | - |");
    expect(d.summary).toContain("T1 to T3 have no override");
    expect(d.notes).toBe("");
  });

  for (const tier of ["gateway", "ui"] as const) {
    it(`a red ${tier} version: red, even with the owner's reason; the summary names the failing test`, () => {
      const rows = greenRows();
      rows[tier][1] = row("2026.10.34", ["extended-stable"], "failed", { failed: ["auth-setup.regression.test.ts > #39 the card shows the saved key"] });
      const d = gate.decide(base({ jobs: { ...SUCCESS, [tier]: "failure" }, rows, reason: REASON }));
      expect(d.verdict).toBe("fail");
      expect(d.overridden).toBe(false);
      expect(d.notes).toBe("");
      expect(d.summary).toContain("auth-setup.regression.test.ts > #39 the card shows the saved key");
      expect(d.summary).toContain("OpenClaw 2026.10.34: failed");
      expect(d.summary).toContain("T1 to T3 have no override: the release stays red.");
      expect(d.line).toMatch(/^red: T[23] /);
    });
  }

  it("force_red on the Gateway tier (a dry run's deliberate red): red, nothing publishes", () => {
    const rows = greenRows();
    rows.gateway = rows.gateway.map((r) => ({ ...r, result: "failed", failed: ["force_red: failed on purpose (workflow_dispatch input)"] }));
    const d = gate.decide(base({ jobs: { ...SUCCESS, gateway: "failure" }, rows }));
    expect(d.verdict).toBe("fail");
    expect(d.summary).toContain("force_red: failed on purpose");
  });

  it("T4 red without a reason: red; the summary says only the live tier is red and how the owner can override", () => {
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: liveRed() }));
    expect(d.verdict).toBe("fail");
    expect(d.line).toBe("red: T4 live — nothing is published");
    expect(d.summary).toContain(`\`history-continuity.live.test.ts > ${HISTORY_C}\``);
    // By name only, as in the notes: no failure message.
    expect(d.summary).not.toContain("session_expired");
    expect(d.summary).toContain("Only the live tier is red. The owner may release despite red");
    expect(d.summary).toContain("`live_red_reason`");
  });

  it("T4 red with the owner's reason: pass, overridden; the notes hold the reason and the red tests by name, no messages", () => {
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: liveRed(), reason: REASON }));
    expect(d.verdict).toBe("pass");
    expect(d.overridden).toBe(true);
    expect(d.reason).toBe(REASON);
    expect(d.notes).toContain("### Released despite a red live tier");
    expect(d.notes).toContain(`Reason: ${REASON}`);
    expect(d.notes).toContain("Red on OpenClaw 2026.10.3:");
    expect(d.notes).toContain("Red on OpenClaw 2026.11.11:");
    expect(d.notes).toContain(`- \`history-continuity.live.test.ts > ${HISTORY_C.replace(/'/g, "'")}\``);
    expect(d.notes).not.toContain("session_expired");
    expect(d.notes).not.toContain("exec-tool");
    expect(d.summary).toContain("**Passed with the owner's override.**");
    expect(d.summary).toContain(`The owner released despite a red live tier. Reason: ${REASON}`);
    // The summary names the red live tests the same way: no message text.
    expect(d.summary).toContain(`\`history-continuity.live.test.ts > ${HISTORY_C}\``);
    expect(d.summary).not.toContain("session_expired");
    expect(d.summary).not.toContain("expected log to contain");
    expect(d.line).toContain("passed with the owner's override");
  });

  it("a reason while T4 is green: pass, the override is not used, the notes stay empty", () => {
    const d = gate.decide(base({ reason: REASON }));
    expect(d.verdict).toBe("pass");
    expect(d.overridden).toBe(false);
    expect(d.notes).toBe("");
    expect(d.summary).toContain("the override is not used");
  });

  it("a whitespace-only reason is no reason", () => {
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: liveRed(), reason: " \n\t " }));
    expect(d.verdict).toBe("fail");
  });

  it("a result that tested another tarball turns its tier red, even when it passed", () => {
    const rows = greenRows();
    rows.ui[0] = { ...rows.ui[0]!, sha256: OTHER };
    const d = gate.decide(base({ rows }));
    expect(d.verdict).toBe("fail");
    expect(d.tiers.find((t) => t.id === "ui")!.problems).toContain(`OpenClaw 2026.10.3: tested sha256 ${OTHER}, not the release tarball's`);
    expect(d.summary).toContain("| T3 Control UI | 2026.10.3 | min | passed, other tarball |");
  });

  it("a live result of another tarball is red, and the override does not pass it (T4 did not test this tarball)", () => {
    for (const red of [false, true]) {
      const rows = liveRed();
      rows.live[0] = { ...(red ? rows.live[0]! : greenRows().live[0]!), sha256: OTHER };
      expect(gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows })).verdict).toBe("fail");
      const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows, reason: REASON }));
      expect(d.verdict).toBe("fail");
      expect(d.overridden).toBe(false);
      expect(d.notes).toBe("");
      expect(d.summary).toContain("T4 live, no override: OpenClaw 2026.10.3: not a result for the release tarball");
      expect(d.summary).toContain("the override applies only to named live test failures on this tarball");
      expect(d.line).toContain("with no override");
    }
  });

  it("missing results: a version with no result, a tier with none, or a job that did not succeed is red", () => {
    const noResult = greenRows();
    noResult.gateway[2] = { version: "2026.11.11", requests: ["latest"], result: "no result", failed: [] } as never;
    expect(gate.decide(base({ rows: noResult })).verdict).toBe("fail");
    const none = greenRows();
    none.ui = [];
    const d = gate.decide(base({ rows: none }));
    expect(d.verdict).toBe("fail");
    expect(d.tiers.find((t) => t.id === "ui")!.problems).toContain("no result");
    // Every result passed, but the call job did not succeed (a later step failed): red.
    const job = gate.decide(base({ jobs: { ...SUCCESS, gateway: "failure" } }));
    expect(job.verdict).toBe("fail");
    expect(job.tiers.find((t) => t.id === "gateway")!.problems).toContain("the T2 Gateway jobs ended failure");
    expect(gate.decide(base({ jobs: { ...SUCCESS, ui: "cancelled" } })).verdict).toBe("fail");
  });

  // The live tier did not test the tarball: red with no override, the same as T1 to T3, whatever the owner's reason.
  // What regression.yml's `summary` job emits for a version whose job wrote no result file: one row per resolved
  // version, `{version, result: "no result", failed: [], requests}` (no sha256, no tests).
  const noResultRows = (): Row[] => [
    { version: "2026.10.3", result: "no result", failed: [], requests: ["min"] },
    { version: "2026.11.11", result: "no result", failed: [], requests: ["latest"] },
  ];
  const untested: Array<[string, Record<string, string>, Row[], string]> = [
    // The key check fails before any install and before the result is written; the summary job still emits a row per version.
    ["no CURSOR_API_KEY (no result file, summary rows 'no result')", { ...SUCCESS, live: "failure" }, noResultRows(), "OpenClaw 2026.10.3: the result is no result, not a test failure"],
    // live-ref fails on a ref that is not main or a tag; the live job never starts, the summary job emits 'no result' rows.
    ["the live-ref refusal (summary rows 'no result')", { ...SUCCESS, live: "failure" }, noResultRows(), "T4 live, no override: OpenClaw 2026.11.11: not a result for the release tarball"],
    // The environment's deployment branches refuse the job: it never runs, the same rows.
    ["an environment refusal (summary rows 'no result')", { ...SUCCESS, live: "failure" }, noResultRows(), "OpenClaw 2026.11.11: the result is no result, not a test failure"],
    // A truly missing result: no `results` output (the summary job did not run) and no result artifact.
    ["no results output and no artifact", { ...SUCCESS, live: "failure" }, [], "T4 live, no override: no live result"],
    ["a skipped live call", { ...SUCCESS, live: "skipped" }, [], "the live jobs ended skipped, not failed after running"],
    ["a cancelled live call with a red result", { ...SUCCESS, live: "cancelled" }, [liveRow("2026.10.3", ["min"], true), liveRow("2026.11.11", ["latest"], true)], "the live jobs ended cancelled"],
    // The tier stopped before its tests (an install failed): regression.yml writes result "error".
    ["an error result (setup failed)", { ...SUCCESS, live: "failure" }, [liveRow("2026.10.3", ["min"], true), { version: "2026.11.11", tier: "live", result: "error", failed: [], requests: ["latest"] }], "OpenClaw 2026.11.11: the result is error, not a test failure"],
    ["a requested version with no result", { ...SUCCESS, live: "failure" }, [liveRow("2026.10.3", ["min"], true)], "no live result for the requested OpenClaw latest"],
    ["a failed result with no failed test", { ...SUCCESS, live: "failure" }, [liveRow("2026.10.3", ["min"], false, { result: "failed" }), liveRow("2026.11.11", ["latest"], true)], "OpenClaw 2026.10.3: failed with no failed test to name"],
    ["a failed job whose results all passed", { ...SUCCESS, live: "failure" }, greenRows().live, "the live jobs failed with no red test to name"],
  ];
  for (const [name, jobs, live, why] of untested) {
    it(`the live tier did not test the tarball, ${name}: red, and the owner's reason does not help`, () => {
      const rows = { ...greenRows(), live };
      expect(gate.decide(base({ jobs, rows })).verdict).toBe("fail");
      const d = gate.decide(base({ jobs, rows, reason: REASON }));
      expect(d.verdict).toBe("fail");
      expect(d.overridden).toBe(false);
      expect(d.notes).toBe("");
      expect(d.summary).toContain(why);
      expect(d.summary).toContain("The release stays red.");
      // No hint to override what cannot be overridden.
      expect(gate.decide(base({ jobs, rows })).summary).not.toContain("The owner may release despite red");
    });
  }

  it("the live override needs the requested live versions (GATE_LIVE_VERSIONS)", () => {
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: liveRed(), reason: REASON, expected: { ...EXPECTED, live: [] } }));
    expect(d.verdict).toBe("fail");
    expect(d.summary).toContain("the requested live versions are unknown");
  });

  it("a Gateway or UI tier missing a requested version is red", () => {
    const rows = greenRows();
    rows.gateway = rows.gateway.slice(0, 2);
    const d = gate.decide(base({ rows }));
    expect(d.verdict).toBe("fail");
    expect(d.tiers.find((t) => t.id === "gateway")!.problems).toContain("no result for the requested OpenClaw latest");
  });

  it("no live result at all: the summary says the tokens are unknown", () => {
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: { ...greenRows(), live: [] } }));
    expect(d.summary).toContain("Cursor tokens unknown (no live result)");
  });

  it("force_red on the live tier: the override applies on a dry run (its tests ran on this tarball), never on a real run", () => {
    const forced = () => ({ ...greenRows(), live: greenRows().live.map((r) => ({ ...r, result: "failed", failed: ["force_red: failed on purpose (workflow_dispatch input)"] })) });
    const dry = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: forced(), reason: REASON }));
    expect(dry.verdict).toBe("pass");
    expect(dry.notes).toContain("- `force_red: failed on purpose (dry run input)`");
    const real = gate.decide(base({ dryRun: false, jobs: { ...SUCCESS, live: "failure" }, rows: forced(), reason: REASON }));
    expect(real.verdict).toBe("fail");
    expect(real.summary).toContain("force_red outside a dry run");
  });

  it("no prepared sha256: red", () => {
    expect(gate.decide(base({ sha256: "" })).verdict).toBe("fail");
  });

  it("tokens are unknown when one live run's count is unknown, never 0", () => {
    const rows = greenRows();
    rows.live[1] = { ...rows.live[1]!, tokens: null };
    const d = gate.decide(base({ rows }));
    expect(d.verdict).toBe("pass");
    expect(d.totals.tokens).toBeNull();
    expect(d.summary).toContain("| T4 live | 2026.11.11 | latest | passed | 1h 25m 50s | unknown |");
    expect(d.summary).toContain("Cursor tokens unknown.");
  });

  it("the turn cap or a file that failed outside its tests: red with no override (not every test ran), named in the summary", () => {
    const capped = liveRed();
    capped.live[0] = liveRow("2026.10.3", ["min"], true, { refusedTurns: 3, turnCap: 400 });
    const c = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: capped, reason: REASON }));
    expect(c.verdict).toBe("fail");
    expect(c.summary).toContain("`turn cap 400 reached: 3 turns refused`");
    expect(c.summary).toContain("the turn cap refused 3 turns, so not every test ran");
    const outside = liveRed();
    outside.live[1] = liveRow("2026.11.11", ["latest"], true, { files: [{ file: "history-continuity.live.test.ts", result: "failed" }, { file: "mcp-proxy.live.test.ts", result: "failed" }] });
    const o = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows: outside, reason: REASON }));
    expect(o.verdict).toBe("fail");
    expect(o.summary).toContain("`mcp-proxy.live.test.ts (failed outside its tests)`");
    expect(o.summary).toContain("mcp-proxy.live.test.ts failed outside its tests (an import or a hook)");
  });

  it("a beforeAll error in a file that also has a failed test: red with no override, named without its message", () => {
    // As scripts/regression-result.mjs writes it: the tries reporter's fileErrors entry marks the file failed (already
    // failed by its test) and adds `<file>: <message>` to `failed`.
    const rows = liveRed();
    rows.live[0] = liveRow("2026.10.3", ["min"], true, {
      failed: [
        `history-continuity.live.test.ts > ${HISTORY_C}: expected log to contain reason=session_expired`,
        "history-continuity.live.test.ts: beforeAll failed: Gateway did not start on port 37151",
      ],
    });
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows, reason: REASON }));
    expect(d.verdict).toBe("fail");
    expect(d.overridden).toBe(false);
    expect(d.notes).toBe("");
    expect(d.summary).toContain("`history-continuity.live.test.ts (failed outside its tests)`");
    expect(d.summary).toContain("T4 live, no override: OpenClaw 2026.10.3: history-continuity.live.test.ts failed outside its tests");
    expect(d.summary).not.toContain("Gateway did not start");
    expect(d.summary).not.toContain("session_expired");
    // Without a reason: red, and no hint to override.
    expect(gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows })).summary).not.toContain("The owner may release despite red");
  });

  it("a turn cap or force_red entry in `failed` is not read as a file error", () => {
    const rows = greenRows();
    rows.live = rows.live.map((r) => ({ ...r, result: "failed", failed: ["force_red: failed on purpose (workflow_dispatch input)"] }));
    expect(gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows, reason: REASON })).verdict).toBe("pass");
  });

  it("the reason is one line with no HTML comment and at most 500 characters; names are flattened", () => {
    expect(gate.normalizeReason("  first line\nsecond <!-- hidden --> `code`  ")).toBe("first line second hidden 'code'");
    expect(gate.normalizeReason("x".repeat(900))).toHaveLength(500);
    const rows = greenRows();
    rows.live[0] = liveRow("2026.10.3", ["min"], true, { tests: [{ file: "a.live.test.ts", name: "line\nbreak `tick`", state: "failed" }], files: [{ file: "a.live.test.ts", result: "failed" }] });
    const d = gate.decide(base({ jobs: { ...SUCCESS, live: "failure" }, rows, reason: REASON }));
    expect(d.notes).toContain("- `a.live.test.ts > line break 'tick'`");
  });

  it("durations", () => {
    expect(gate.duration(null)).toBe("-");
    expect(gate.duration(59.6)).toBe("1m 0s");
    expect(gate.duration(3725)).toBe("1h 2m 5s");
  });
});

const work = mkdtempSync(join(tmpdir(), "release-gate-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;

function runGate(args: string[], env: Record<string, string>) {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** The `decide` command as the gate job runs it, with the call jobs' `results` outputs as JSON. */
function decideCommand(over: Record<string, string> = {}, rows = greenRows()) {
  const dir = join(work, `decide-${n++}`);
  mkdirSync(dir);
  const env = {
    GATE_OUT: join(dir, "out"),
    GATE_TAG: "v1.2.3",
    GATE_VERSION: "1.2.3",
    GATE_SHA256: SHA,
    GATE_TARBALL: "openclaw-all-cli-1.2.3.tgz",
    GATE_DRY_RUN: "true",
    GATE_CHECKS_SECONDS: "250",
    GATE_PREPARE: "success",
    GATE_GATEWAY: "success",
    GATE_UI: "success",
    GATE_LIVE: "success",
    GATE_GATEWAY_RESULTS: JSON.stringify(rows.gateway),
    GATE_UI_RESULTS: JSON.stringify(rows.ui),
    GATE_LIVE_RESULTS: JSON.stringify(rows.live),
    GATE_GATEWAY_VERSIONS: EXPECTED.gateway.join(" "),
    GATE_UI_VERSIONS: EXPECTED.ui.join(" "),
    GATE_LIVE_VERSIONS: EXPECTED.live.join(" "),
    GATE_RESULTS_DIR: join(dir, "results"),
    GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
    GITHUB_OUTPUT: join(dir, "output.txt"),
    ...over,
  };
  const run = runGate(["decide"], env);
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  return { ...run, dir, gateFile: join(env.GATE_OUT, "gate.json"), gate: read(join(env.GATE_OUT, "gate.json")), notes: read(join(env.GATE_OUT, "gate-notes.md")), summary: read(env.GITHUB_STEP_SUMMARY), output: read(env.GITHUB_OUTPUT) };
}

describe("release gate: the decide command", () => {
  it("green: exit 0, verdict=pass, gate.json for the sha256, the summary in the job summary", () => {
    const o = decideCommand();
    expect(o.status, o.stderr).toBe(0);
    expect(o.output).toBe("verdict=pass\n");
    const g = JSON.parse(o.gate);
    expect(g).toMatchObject({ verdict: "pass", overridden: false, sha256: SHA, version: "1.2.3", tag: "v1.2.3", dryRun: true });
    expect(g.tiers.map((t: { id: string; green: boolean }) => [t.id, t.green])).toEqual([["unit", true], ["gateway", true], ["ui", true], ["live", true]]);
    expect(o.summary).toContain("## Release gate: openclaw-all-cli 1.2.3 (dry run)");
    expect(o.notes).toBe("");
  });

  it("red: exit 1, verdict=fail", () => {
    const rows = greenRows();
    rows.gateway[0] = row("2026.10.3", ["min"], "failed");
    const o = decideCommand({ GATE_GATEWAY: "failure" }, rows);
    expect(o.status).toBe(1);
    expect(o.output).toBe("verdict=fail\n");
    expect(JSON.parse(o.gate).verdict).toBe("fail");
    expect(o.summary).toContain("**Red: nothing is published.**");
  });

  it("writes gate-input.json for the release loop (ticket 4.8): what it decided on, also when red; it computes no findings itself", async () => {
    const rows = greenRows();
    rows.gateway[0] = row("2026.10.3", ["min"], "failed", { failed: ["tracer.regression.test.ts > tracer: a plain turn returns one reply"] });
    const o = decideCommand({ GATE_GATEWAY: "failure" }, rows);
    expect(o.status).toBe(1);
    const input = JSON.parse(readFileSync(join(o.dir, "out", "gate-input.json"), "utf8"));
    expect(input).toMatchObject({ sha256: SHA, version: "1.2.3", dryRun: true, jobs: { unit: "success", gateway: "failure" } });
    expect(input.rows.gateway[0]).toMatchObject({ version: "2026.10.3", result: "failed" });
    expect(existsSync(join(o.dir, "out", "findings.json"))).toBe(false);
    // The loop names the scenarios from it (scripts/release-loop.mjs file-issues).
    const loop = (await import(join(ROOT, "scripts", "release-loop.mjs"))) as { findingsOf: (input: unknown, verdict: string) => { findings: unknown[]; infra: unknown[] } };
    expect(loop.findingsOf(input, "fail").findings).toEqual([
      expect.objectContaining({ tier: "gateway", file: "tracer.regression.test.ts", name: "tracer: a plain turn returns one reply", kind: "red", versions: ["2026.10.3"] }),
    ]);
    const green = decideCommand();
    expect(loop.findingsOf(JSON.parse(readFileSync(join(green.dir, "out", "gate-input.json"), "utf8")), "pass")).toMatchObject({ findings: [], infra: [] });
  });

  it("override: exit 0, the reason in gate.json and gate-notes.md", () => {
    const o = decideCommand({ GATE_LIVE: "failure", GATE_LIVE_RED_REASON: REASON }, liveRed());
    expect(o.status, o.stderr).toBe(0);
    expect(JSON.parse(o.gate)).toMatchObject({ verdict: "pass", overridden: true, reason: REASON });
    expect(o.notes).toContain(`Reason: ${REASON}`);
    expect(o.summary).not.toContain("session_expired");
  });

  it("override refused: a live result missing for a version, or with no GATE_LIVE_VERSIONS, is red (exit 1)", () => {
    const rows = { ...greenRows(), live: [liveRow("2026.10.3", ["min"], true)] };
    const missing = decideCommand({ GATE_LIVE: "failure", GATE_LIVE_RED_REASON: REASON }, rows);
    expect(missing.status).toBe(1);
    expect(JSON.parse(missing.gate).tiers[3].overrideRefusals).toContain("no live result for the requested OpenClaw latest");
    const unknown = decideCommand({ GATE_LIVE: "failure", GATE_LIVE_RED_REASON: REASON, GATE_LIVE_VERSIONS: "" }, liveRed());
    expect(unknown.status).toBe(1);
  });

  it("no output from a failed call: the result files it uploaded show what failed", () => {
    const o = (() => {
      const dir = join(work, `files-${n++}`);
      mkdirSync(join(dir, "gateway"), { recursive: true });
      writeFileSync(join(dir, "gateway", "result-2026.10.3.json"), JSON.stringify(row("2026.10.3", ["min"], "failed", { failed: ["x.regression.test.ts > broke"] })));
      writeFileSync(join(dir, "gateway", "result-2026.11.11.json"), "{not json");
      return decideCommand({ GATE_GATEWAY: "failure", GATE_GATEWAY_RESULTS: "", GATE_RESULTS_DIR: dir });
    })();
    expect(o.status).toBe(1);
    expect(o.summary).toContain("x.regression.test.ts > broke");
    expect(o.summary).toContain("| T2 Gateway | 2026.11.11 | - | unreadable |");
  });

  it("a cancelled or skipped tier with no output and no files is red", () => {
    const o = decideCommand({ GATE_UI: "cancelled", GATE_UI_RESULTS: "" });
    expect(o.status).toBe(1);
    expect(o.summary).toContain("| T3 Control UI | - | - | no result (cancelled) | - | - |");
  });

  it("no GATE_OUT: usage, exit 2", () => {
    const run = runGate(["decide"], {});
    expect(run.status).toBe(2);
    expect(runGate(["nonsense"], {}).status).toBe(2);
  });
});

describe("release gate: the check command (release.sh publish)", () => {
  const check = (gateFile: string, sha = SHA, version = "1.2.3") => {
    const notesOut = join(work, `notes-${n++}.md`);
    const run = runGate(["check", "--gate", gateFile, "--sha256", sha, "--version", version, "--notes-out", notesOut], {});
    return { ...run, notes: existsSync(notesOut) ? readFileSync(notesOut, "utf8") : null };
  };

  it("pass for this sha256 and version: exit 0, the line, empty notes", () => {
    const o = decideCommand();
    const c = check(o.gateFile);
    expect(c.status, c.stderr).toBe(0);
    expect(c.stdout.trim()).toBe("passed: every tier is green on the release tarball");
    expect(c.notes).toBe("");
  });

  it("override: the notes addendum with the reason", () => {
    const o = decideCommand({ GATE_LIVE: "failure", GATE_LIVE_RED_REASON: REASON }, liveRed());
    const c = check(o.gateFile);
    expect(c.status, c.stderr).toBe(0);
    expect(c.notes).toContain(`Reason: ${REASON}`);
    expect(c.notes).toContain("history-continuity.live.test.ts");
  });

  it("fail verdict, another sha256, another version, or no file: exit 1", () => {
    const red = decideCommand({ GATE_LIVE: "failure" }, liveRed());
    expect(check(red.gateFile).status).toBe(1);
    expect(check(red.gateFile).stderr).toContain('the gate is "fail"');
    const green = decideCommand();
    expect(check(green.gateFile, OTHER).stderr).toContain("not this tarball's");
    expect(check(green.gateFile, SHA, "1.2.4").status).toBe(1);
    expect(check(join(work, "missing.json")).status).toBe(1);
  });

  it("usage: exit 2", () => {
    expect(runGate(["check", "--gate"], {}).status).toBe(2);
    expect(runGate(["check", "--sha256", SHA], {}).status).toBe(2);
  });
});
