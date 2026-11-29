import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * scripts/release-loop.mjs (epic-regression-gate ticket 4.8): the release loop's three parts. `findingsOf` turns the gate's
 * input into red scenarios and non-scenario reds; `fileIssues` files them against an in-memory GitHub (and the CLI against
 * a local HTTP stub of it, with the real ledger); `nextStep` decides fix, rerun, release, done, or stop from the rounds.
 * Nothing reaches the real API.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "release-loop.mjs");
type Finding = { key: string; tier: string; file: string; name: string; kind: string; versions: string[]; tiers?: string[] };
type Findings = { sha256: string; version: string; dryRun: boolean; verdict: string; findings: Finding[]; infra: { tier: string; text: string }[] };
type Item = { key: string; action: string; issue: number; kind: string; existing?: boolean; cameBack?: number[] };
type Issues = { runId: string; runUrl: string; rehearsal: boolean; items: Item[]; infra: unknown[] };
type Round = { run: { databaseId: number; url: string; headSha: string } | null; gate: Record<string, unknown> | null; findings: Findings | null; issues: Issues | null; dir?: string };
type Decision = { action: string; reason: string; issues: number[]; report: string };
const loop = (await import(SCRIPT)) as {
  findingsOf: (input: Record<string, unknown>, verdict?: string) => Findings;
  fileIssues: (o: Record<string, unknown>) => Promise<Issues>;
  nextStep: (rounds: Round[], o?: Record<string, unknown>) => Decision;
  ownIssueRef: (row: unknown, writer?: string) => { mode: string; runId: string; key: string } | null;
  gitSameCode: (a: string, b: string, cwd?: string) => boolean;
  scenarioKey: (tier: string, file: string, name: string) => string;
  FOOTER: string;
  LABELS: readonly string[];
  FORCED_LABELS: readonly string[];
};

/** The issue flow's own parser of a regression issue's first line (ticket 11): which run, of which workflow. */
const { regressionRunRef } = (await import(join(ROOT, "scripts", "issue-flow", "transitions.mjs"))) as { regressionRunRef: (body: string) => { runId: string; path: string } | null };

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const TRACER = "tracer: a plain turn returns one reply";
const HISTORY_C = "history-continuity: lost chat > (c) with a profile, a lost cursor-cli chat is answered from the host's history prompt, and later turns work without /reset";
const row = (version: string, requests: string[], result = "passed", extra: Record<string, unknown> = {}) => ({ version, requests, result, seconds: 300, sha256: SHA, failed: [], ...extra });
const liveRow = (version: string, requests: string[], tests: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
  const red = tests.some((t) => t.state === "failed");
  return row(version, requests, red ? "failed" : "passed", {
    tier: "live",
    tests,
    files: [],
    failed: tests.filter((t) => t.state === "failed").map((t) => `${t.file} > ${t.name}: ${t.message ?? "boom"}`),
    ...extra,
  });
};
const passedLive = { file: "walking-skeleton.live.test.ts", name: "walking skeleton > prints Cursor's reply", state: "passed", tries: 1 };
const input = (over: Record<string, unknown> = {}) => ({
  tag: "v1.2.3",
  version: "1.2.3",
  sha256: SHA,
  dryRun: true,
  jobs: { unit: "success", gateway: "success", ui: "success", live: "success" },
  rows: {
    gateway: [row("2026.10.3", ["min"]), row("2026.11.12", ["latest"])],
    ui: [row("2026.11.12", ["latest"])],
    live: [liveRow("2026.11.12", ["latest"], [passedLive])],
  },
  expected: { gateway: ["min", "latest"], ui: ["latest"], live: ["latest"] },
  ...over,
});
const gatewayRed = (versions: [string, string][] = [["2026.10.3", "min"], ["2026.11.12", "latest"]], name = TRACER) =>
  versions.map(([v, r]) => row(v, [r], "failed", { failed: [`tracer.regression.test.ts > ${name}`] }));

describe("findingsOf: red scenarios by name, everything else infra", () => {
  it("all green: no findings, no infra", () => {
    expect(loop.findingsOf(input(), "pass")).toMatchObject({ verdict: "pass", findings: [], infra: [], sha256: SHA, dryRun: true });
  });

  it("one Gateway test red on two versions is one scenario with both versions", () => {
    const f = loop.findingsOf(input({ jobs: { unit: "success", gateway: "failure", ui: "success", live: "success" }, rows: { ...input().rows, gateway: gatewayRed() } }));
    expect(f.infra).toEqual([]);
    expect(f.findings).toEqual([{ key: loop.scenarioKey("gateway", "tracer.regression.test.ts", TRACER), tier: "gateway", file: "tracer.regression.test.ts", name: TRACER, kind: "red", versions: ["2026.10.3", "2026.11.12"] }]);
  });

  it("a file that failed outside its tests is a scenario of that file, without its message", () => {
    const rows = { ...input().rows, ui: [row("2026.11.12", ["latest"], "failed", { failed: ["provider-card.regression.test.ts: Error: Gateway did not start (secret detail)"] })] };
    const f = loop.findingsOf(input({ rows }));
    expect(f.findings).toEqual([expect.objectContaining({ tier: "ui", file: "provider-card.regression.test.ts", name: "(failed outside its tests)", kind: "red" })]);
    expect(JSON.stringify(f)).not.toContain("secret detail");
  });

  it("live: a failed test by name only, never its message; a test that passed after a retry is flaky", () => {
    const tests = [
      { file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3, message: "Cursor said: SECRET ANSWER" },
      { file: "exec-tool.live.test.ts", name: "exec > runs a command", state: "passed", tries: 2 },
      passedLive,
    ];
    const f = loop.findingsOf(input({ rows: { ...input().rows, live: [liveRow("2026.10.3", ["min"], tests), liveRow("2026.11.12", ["latest"], tests)] }, expected: { gateway: ["min", "latest"], ui: ["latest"], live: ["min", "latest"] } }));
    expect(f.infra).toEqual([]);
    expect(f.findings.map((x) => [x.tier, x.file, x.kind, x.versions])).toEqual([
      ["live", "history-continuity.live.test.ts", "red", ["2026.10.3", "2026.11.12"]],
      ["live", "exec-tool.live.test.ts", "flaky", ["2026.10.3", "2026.11.12"]],
    ]);
    expect(JSON.stringify(f)).not.toContain("SECRET ANSWER");
  });

  it("force_red is one forced finding across tiers, not a scenario", () => {
    const forced = (v: string, r: string) => row(v, [r], "failed", { failed: ["force_red: failed on purpose (workflow_dispatch input)"] });
    const f = loop.findingsOf(input({ rows: { ...input().rows, gateway: [forced("2026.10.3", "min"), forced("2026.11.12", "latest")], ui: [forced("2026.11.12", "latest")] } }));
    expect(f.findings).toHaveLength(1);
    expect(f.findings[0]).toMatchObject({ tier: "forced", kind: "forced", tiers: ["gateway", "ui"] });
  });

  it.each([
    ["the prepare job failed (no tier ran)", { jobs: { unit: "failure", gateway: "skipped", ui: "skipped", live: "skipped" }, rows: { gateway: [], ui: [], live: [] } }, "unit", /T1 unit: the prepare job .* ended failure/],
    ["a tier with no result", { rows: { ...input().rows, live: [] }, jobs: { unit: "success", gateway: "success", ui: "success", live: "failure" } }, "live", /T4 live: no result \(the jobs ended failure\)/],
    ["a missing requested version", { expected: { gateway: ["min", "extended-stable", "latest"], ui: ["latest"], live: ["latest"] } }, "gateway", /no result for the requested OpenClaw extended-stable/],
    ["an error result", { rows: { ...input().rows, ui: [row("2026.11.12", ["latest"], "error")] } }, "ui", /error \(the tier stopped/],
    ["a result for another tarball", { rows: { ...input().rows, gateway: [row("2026.10.3", ["min"], "passed", { sha256: OTHER }), row("2026.11.12", ["latest"])] } }, "gateway", /tested another tarball/],
    ["the turn cap", { rows: { ...input().rows, live: [liveRow("2026.11.12", ["latest"], [passedLive], { result: "failed", refusedTurns: 3, failed: ["turn cap 400 reached: 3 turns refused"] })] } }, "live", /turn cap refused 3 turns/],
    ["a failure with no test to name", { rows: { ...input().rows, gateway: [row("2026.10.3", ["min"], "failed"), row("2026.11.12", ["latest"])] } }, "gateway", /failed with no test to name/],
    ["a cancelled tier", { jobs: { unit: "success", gateway: "cancelled", ui: "success", live: "success" } }, "gateway", /T2 Gateway: the jobs ended cancelled/],
  ])("infra, no scenario: %s", (_name, over, tier, text) => {
    const f = loop.findingsOf(input(over as Record<string, unknown>));
    expect(f.infra.length).toBeGreaterThan(0);
    expect(f.infra.some((entry) => entry.tier === tier && text.test(entry.text)), JSON.stringify(f.infra)).toBe(true);
    if (tier === "unit") expect(f.infra).toHaveLength(1);
  });

  it("assumes no version list: whatever versions the rows name are the finding's versions", () => {
    const rows = { gateway: [row("2026.12.1-beta.2", ["beta"], "failed", { failed: [`tracer.regression.test.ts > ${TRACER}`] })], ui: [], live: [] };
    const f = loop.findingsOf(input({ rows, expected: { gateway: ["beta"], ui: [], live: [] }, jobs: { unit: "success", gateway: "failure", ui: "skipped", live: "skipped" } }));
    expect(f.findings[0]?.versions).toEqual(["2026.12.1-beta.2"]);
    // A tier the run did not call (no rows) is infra, so the loop stops instead of releasing on half a gate.
    expect(f.infra.map((entry) => entry.tier)).toEqual(["ui", "live"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// An in-memory GitHub issues API.

interface FakeIssue {
  number: number;
  state: "open" | "closed";
  title: string;
  body: string;
  labels: string[];
  author: string;
  comments: string[];
  pull_request?: object;
}
class FakeGitHub {
  issues: FakeIssue[] = [];
  calls: { method: string; path: string; body?: any }[] = [];
  constructor(public writer = "github-actions[bot]", public repo = "owner/repo") {}
  add(issue: Partial<FakeIssue> & { number: number }) {
    this.issues.push({ state: "open", title: "", body: "", labels: [], author: "someone", comments: [], ...issue });
  }
  row(issue: FakeIssue) {
    return { number: issue.number, state: issue.state, title: issue.title, body: issue.body, user: { login: issue.author }, labels: issue.labels.map((name) => ({ name })), pull_request: issue.pull_request };
  }
  request = async (method: string, path: string, body?: any): Promise<any> => {
    this.calls.push({ method, path, body });
    const url = new URL(path, "http://stub");
    const base = `/repos/${this.repo}/issues`;
    const page = Number(url.searchParams.get("page") ?? "1");
    const perPage = Number(url.searchParams.get("per_page") ?? "30");
    const paged = <T>(rows: T[]) => rows.slice((page - 1) * perPage, page * perPage);
    if (method === "GET" && url.pathname === base) {
      const state = url.searchParams.get("state") ?? "open";
      const label = url.searchParams.get("labels");
      const rows = this.issues.filter((i) => (state === "all" || i.state === state) && (label === null || i.labels.includes(label)));
      if (url.searchParams.get("sort") === "created") rows.sort((a, b) => b.number - a.number);
      return paged(rows).map((i) => this.row(i));
    }
    if (method === "POST" && url.pathname === base) {
      const issue: FakeIssue = { number: 200 + this.issues.length, state: "open", title: body.title, body: body.body, labels: [...body.labels], author: this.writer, comments: [] };
      this.issues.push(issue);
      return this.row(issue);
    }
    const m = new RegExp(`^${base}/(\\d+)(?:/(comments|labels))?$`).exec(url.pathname);
    const issue = m ? this.issues.find((i) => i.number === Number(m[1])) : undefined;
    if (!issue) throw new Error(`${method} ${path}: GitHub answered 404`);
    if (!m![2] && method === "GET") return this.row(issue);
    if (m![2] === "comments" && method === "GET") return paged(issue.comments.map((text, id) => ({ id, body: text })));
    if (m![2] === "comments" && method === "POST") {
      issue.comments.push(body.body);
      return { id: issue.comments.length };
    }
    if (m![2] === "labels" && method === "POST") {
      issue.labels.push(...body.labels);
      return issue.labels.map((name) => ({ name }));
    }
    throw new Error(`${method} ${path}: GitHub answered 404`);
  };
  created() {
    return this.calls.filter((c) => c.method === "POST" && c.path === `/repos/${this.repo}/issues`);
  }
}

const RUN_URL = (id: string) => `https://github.com/owner/repo/actions/runs/${id}`;
const LEDGER = [
  { issue: 109, family: "lost-chat-recovery", tests: [{ file: "test/live/history-continuity.live.test.ts", name: "(c) with a profile, a lost cursor-cli chat is answered from the host's history prompt", tier: "live" }] },
  { issue: 11, family: "first-reply-latency", tests: [{ file: "test/regression/gateway/tracer.regression.test.ts", name: "a plain turn returns one reply", tier: "gateway" }] },
];
const redGatewayFindings = () => loop.findingsOf(input({ jobs: { unit: "success", gateway: "failure", ui: "success", live: "success" }, rows: { ...input().rows, gateway: gatewayRed() } }), "fail");
const file = (gh: FakeGitHub, findings: Findings, runId: string, over: Record<string, unknown> = {}) =>
  loop.fileIssues({ findings, bugs: [], request: gh.request, repo: gh.repo, runId, runUrl: RUN_URL(runId), ...over });

describe("fileIssues: one issue per scenario, trusted by the run, never twice", () => {
  it("a new red scenario: one issue, the run marker the issue flow trusts, the scenario line, labels, versions, the run link", async () => {
    const gh = new FakeGitHub();
    const result = await file(gh, redGatewayFindings(), "1001");
    expect(gh.created()).toHaveLength(1);
    const issue = gh.issues[0]!;
    expect(result.items).toEqual([expect.objectContaining({ action: "opened", issue: issue.number, kind: "red", tier: "gateway" })]);
    expect(issue.labels).toEqual([...loop.LABELS]);
    expect(issue.labels).toEqual(["regression:release", "source:regression", "type:bug", "status:todo"]);
    const [first, second] = issue.body.split("\n");
    // The same parser the issue flow uses: a run of release.yml.
    expect(regressionRunRef(issue.body)).toEqual({ runId: "1001", path: ".github/workflows/release.yml" });
    expect(first).toBe("<!-- regression-release run=1001 -->");
    expect(second).toMatch(/^<!-- regression-scenario tier=gateway key=[0-9a-f]{16} file=tracer\.regression\.test\.ts -->$/);
    expect(issue.body).toContain("`test/regression/gateway/tracer.regression.test.ts`");
    expect(issue.body).toContain(`\`${TRACER}\``);
    expect(issue.body).toContain("`2026.10.3`, `2026.11.12`");
    expect(issue.body).toContain(RUN_URL("1001"));
    expect(issue.body).not.toContain(loop.FOOTER);
    expect(issue.title).toBe(`Release regression: T2 Gateway ${TRACER} is red on OpenClaw 2026.10.3, 2026.11.12`);
    // Only the two marker lines are HTML comments.
    expect(issue.body.match(/<!--/g)).toHaveLength(2);
    expect(loop.ownIssueRef(gh.row(issue))).toEqual({ mode: "release", runId: "1001", key: result.items[0]!.key });
  });

  it("the same scenario in the next round: one comment on that open issue, no new issue; a re-run of either job adds nothing", async () => {
    const gh = new FakeGitHub();
    await file(gh, redGatewayFindings(), "1001");
    const again = await file(gh, redGatewayFindings(), "1002");
    expect(gh.created()).toHaveLength(1);
    expect(again.items).toEqual([expect.objectContaining({ action: "commented", issue: gh.issues[0]!.number })]);
    expect(gh.issues[0]!.comments).toHaveLength(1);
    expect(gh.issues[0]!.comments[0]).toMatch(/^<!-- regression-release run=1002 scenario=[0-9a-f]{16} -->\nRed again in the release run https:\/\/github.com\/owner\/repo\/actions\/runs\/1002/);
    const rerun = await file(gh, redGatewayFindings(), "1002");
    expect(rerun.items).toEqual([expect.objectContaining({ action: "commented", existing: true })]);
    const rerunFirst = await file(gh, redGatewayFindings(), "1001");
    expect(rerunFirst.items).toEqual([expect.objectContaining({ action: "opened", existing: true })]);
    expect(gh.created()).toHaveLength(1);
    expect(gh.issues[0]!.comments).toHaveLength(1);
  });

  it("a re-run finds the issue its run opened even when it lost its label, and puts the label back", async () => {
    const gh = new FakeGitHub();
    await file(gh, redGatewayFindings(), "1001");
    gh.issues[0]!.labels = ["status:todo"];
    const rerun = await file(gh, redGatewayFindings(), "1001");
    expect(rerun.items).toEqual([expect.objectContaining({ action: "opened", existing: true })]);
    expect(gh.created()).toHaveLength(1);
    expect(gh.issues[0]!.labels).toContain("regression:release");
  });

  it("an issue by someone else, or a closed one, is not this scenario's issue: a new one is opened", async () => {
    const gh = new FakeGitHub();
    await file(gh, redGatewayFindings(), "1001");
    const mine = gh.issues[0]!;
    gh.add({ number: 5, author: "outsider", body: mine.body, labels: ["regression:release"] });
    mine.state = "closed";
    const next = await file(gh, redGatewayFindings(), "1003");
    expect(next.items).toEqual([expect.objectContaining({ action: "opened" })]);
    expect(gh.created()).toHaveLength(2);
    expect(gh.issues.find((i) => i.number === 5)!.comments).toEqual([]);
  });

  it("a known open issue the ledger names (#109): one comment there per run with the run link, never a new issue", async () => {
    const gh = new FakeGitHub();
    gh.add({ number: 109, title: "A lost Cursor chat fails until /reset", labels: ["type:bug", "status:todo"] });
    const tests = [{ file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3, message: "boom" }];
    const findings = loop.findingsOf(input({ jobs: { unit: "success", gateway: "success", ui: "success", live: "failure" }, rows: { ...input().rows, live: [liveRow("2026.11.12", ["latest"], tests)] } }), "fail");
    for (const id of ["2001", "2002", "2002"]) {
      const result = await loop.fileIssues({ findings, bugs: LEDGER, request: gh.request, repo: gh.repo, runId: id, runUrl: RUN_URL(id) });
      expect(result.items).toEqual([expect.objectContaining({ action: "linked", issue: 109, tier: "live" })]);
    }
    expect(gh.created()).toHaveLength(0);
    const comments = gh.issues[0]!.comments;
    expect(comments).toHaveLength(2);
    expect(comments[0]).toContain(RUN_URL("2001"));
    expect(comments[0]).toContain("names this test for this issue");
    expect(comments[0]).not.toContain("boom");
  });

  it("a test the ledger names for a closed issue: a new issue that says the bug came back", async () => {
    const gh = new FakeGitHub();
    gh.add({ number: 11, state: "closed", title: "15-20 s to first token" });
    const result = await loop.fileIssues({ findings: redGatewayFindings(), bugs: LEDGER, request: gh.request, repo: gh.repo, runId: "3001", runUrl: RUN_URL("3001") });
    expect(result.items).toEqual([expect.objectContaining({ action: "opened", cameBack: [11] })]);
    expect(gh.created()).toHaveLength(1);
    expect(gh.issues.at(-1)!.body).toContain("names this test for #11 (`first-reply-latency`, closed): that bug came back");
  });

  it("forced: one issue per run, marked forced (never trusted), no source:regression and no type", async () => {
    const gh = new FakeGitHub();
    const forced = (v: string, r: string) => row(v, [r], "failed", { failed: ["force_red: failed on purpose (workflow_dispatch input)"] });
    const findings = loop.findingsOf(input({ rows: { ...input().rows, gateway: [forced("2026.10.3", "min"), forced("2026.11.12", "latest")] } }), "fail");
    const result = await file(gh, findings, "4001");
    expect(result.items).toEqual([expect.objectContaining({ action: "opened", kind: "forced" })]);
    const issue = gh.issues[0]!;
    expect(issue.labels).toEqual([...loop.FORCED_LABELS]);
    expect(issue.body.split("\n")[0]).toBe("<!-- regression-release run=4001 forced -->");
    expect(regressionRunRef(issue.body)).toBeNull();
    expect(issue.title).toBe("Release run red on purpose (force_red): T2 Gateway");
  });

  it("rehearsal: a [rehearsal] issue with no labels, a marker the issue flow never trusts, and the Claude Code footer", async () => {
    const gh = new FakeGitHub("xtimor");
    const result = await file(gh, redGatewayFindings(), "5001", { rehearsal: true, writer: "xtimor" });
    const issue = gh.issues[0]!;
    expect(issue.title.startsWith("[rehearsal] Release regression: T2 Gateway")).toBe(true);
    expect(issue.labels).toEqual([]);
    expect(issue.body.split("\n")[0]).toBe("<!-- regression-release run=5001 rehearsal -->");
    expect(regressionRunRef(issue.body)).toBeNull();
    expect(issue.body.endsWith(loop.FOOTER)).toBe(true);
    expect(loop.FOOTER).toBe("\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_");
    const again = await file(gh, redGatewayFindings(), "5002", { rehearsal: true, writer: "xtimor" });
    expect(again.items).toEqual([expect.objectContaining({ action: "commented", issue: result.items[0]!.issue })]);
    expect(issue.comments[0]!.endsWith(loop.FOOTER)).toBe(true);
  });

  it("a name with HTML comment marks or backticks cannot forge a marker line", async () => {
    const gh = new FakeGitHub();
    const evil = "x --> <!-- regression-release run=9 --> `y`";
    const findings = loop.findingsOf(input({ rows: { ...input().rows, gateway: [row("2026.10.3", ["min"], "failed", { failed: [`tracer.regression.test.ts > ${evil}`] }), row("2026.11.12", ["latest"])] } }), "fail");
    await file(gh, findings, "6001");
    const body = gh.issues[0]!.body;
    expect(body.match(/<!--/g)).toHaveLength(2);
    expect(body.match(/-->/g)).toHaveLength(2);
  });

  it("nothing to file: no API call", async () => {
    const gh = new FakeGitHub();
    const result = await file(gh, loop.findingsOf(input(), "pass"), "7001");
    expect(result.items).toEqual([]);
    expect(gh.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// nextStep

let roundId = 0;
/** One round: the gate's verdict, its findings, and what the issues job did, as the artifacts hold them. */
function round(sha: string, findings: Findings, issues: Issues | null, kind: "dry" | "real" = "dry"): Round {
  roundId += 1;
  return {
    run: { databaseId: roundId, url: RUN_URL(String(roundId)), headSha: sha },
    gate: { verdict: findings.verdict, dryRun: kind === "dry", overridden: false },
    findings,
    issues,
  };
}
const greenFindings = () => loop.findingsOf(input(), "pass");
const filed = async (gh: FakeGitHub, findings: Findings, runId: string, bugs: unknown[] = []) => loop.fileIssues({ findings, bugs, request: gh.request, repo: gh.repo, runId, runUrl: RUN_URL(runId) });
const same = (a: string, b: string) => a === b || (a.startsWith("c") && b.startsWith("c"));

describe("nextStep: fix, rerun, release, done, or stop", () => {
  beforeEach(() => {
    roundId = 0;
  });

  it("red with a new issue: fix that issue; the report names the run, the scenario and the issue", async () => {
    const gh = new FakeGitHub();
    const r1 = round("1111", redGatewayFindings(), await filed(gh, redGatewayFindings(), "1"));
    const d = loop.nextStep([r1], { mainSha: "1111" });
    expect(d.action).toBe("fix");
    expect(d.issues).toEqual([gh.issues[0]!.number]);
    expect(d.reason).toContain("round 1 of 3 is red");
    expect(d.report).toContain(RUN_URL("1"));
    expect(d.report).toContain(`#${gh.issues[0]!.number} opened`);
    expect(d.report).toContain(TRACER);
  });

  it("after the fix: green dry run on main's head -> release; main moved by the changelog only -> release; with code -> rerun", async () => {
    const gh = new FakeGitHub();
    const r1 = round("1111", redGatewayFindings(), await filed(gh, redGatewayFindings(), "1"));
    const r2 = round("c222", greenFindings(), await filed(gh, greenFindings(), "2"));
    expect(loop.nextStep([r1, r2], { mainSha: "c222" }).action).toBe("release");
    expect(loop.nextStep([r1, r2], { mainSha: "c333", sameCode: same }).action).toBe("release");
    const moved = loop.nextStep([r1, r2], { mainSha: "4444", sameCode: same });
    expect(moved.action).toBe("rerun");
    expect(moved.reason).toContain("main moved with code changes");
  });

  it("the real release: its gate passed -> done; red after the green dry run on the same code -> stop, a flake", async () => {
    const gh = new FakeGitHub();
    const r1 = round("c111", greenFindings(), await filed(gh, greenFindings(), "1"));
    const real = round("c112", greenFindings(), await filed(gh, greenFindings(), "2"), "real");
    expect(loop.nextStep([r1, real], { sameCode: same }).action).toBe("done");
    const redReal = round("c112", redGatewayFindings(), await filed(gh, redGatewayFindings(), "3"), "real");
    const d = loop.nextStep([r1, redReal], { sameCode: same });
    expect(d.action).toBe("stop");
    expect(d.reason).toContain("a flake");
    expect(d.issues).toEqual([gh.issues[0]!.number]);
  });

  it("red then green on the same commit is a flake: stop", async () => {
    const gh = new FakeGitHub();
    const r1 = round("1111", redGatewayFindings(), await filed(gh, redGatewayFindings(), "1"));
    const r2 = round("1111", greenFindings(), await filed(gh, greenFindings(), "2"));
    const d = loop.nextStep([r1, r2], { mainSha: "1111" });
    expect(d.action).toBe("stop");
    expect(d.reason).toMatch(/a flake: T2 Gateway/);
  });

  it("a live test that passed only after a retry: stop, even with a green gate (a flake counts as a bug)", async () => {
    const gh = new FakeGitHub();
    const tests = [{ file: "exec-tool.live.test.ts", name: "exec > runs a command", state: "passed", tries: 2 }];
    const findings = loop.findingsOf(input({ rows: { ...input().rows, live: [liveRow("2026.11.12", ["latest"], tests)] } }), "pass");
    const r1 = round("1111", findings, await filed(gh, findings, "1"));
    const d = loop.nextStep([r1], { mainSha: "1111" });
    expect(d.action).toBe("stop");
    expect(d.reason).toContain("a flake");
    expect(gh.issues[0]!.title).toContain("is flaky");
    expect(d.issues).toEqual([gh.issues[0]!.number]);
  });

  it("three red rounds stop, also when the third is forced; two red rounds still fix", async () => {
    const gh = new FakeGitHub();
    const r1 = round("1111", redGatewayFindings(), await filed(gh, redGatewayFindings(), "1"));
    const r2 = round("2222", redGatewayFindings(), await filed(gh, redGatewayFindings(), "2"));
    const two = loop.nextStep([r1, r2], { mainSha: "2222" });
    expect(two.action).toBe("fix");
    expect(two.reason).toContain("round 2 of 3");
    expect(gh.created()).toHaveLength(1);
    const forcedRow = (v: string, r: string) => row(v, [r], "failed", { failed: ["force_red: failed on purpose (workflow_dispatch input)"] });
    const forced = loop.findingsOf(input({ rows: { ...input().rows, gateway: [forcedRow("2026.10.3", "min"), forcedRow("2026.11.12", "latest")] } }), "fail");
    const r3 = round("3333", forced, await filed(gh, forced, "3"));
    const d = loop.nextStep([r1, r2, r3], { mainSha: "3333" });
    expect(d.action).toBe("stop");
    expect(d.reason).toBe("3 red rounds: the loop stops after 3");
    for (const id of ["1", "2", "3"]) expect(d.report).toContain(RUN_URL(id));
    expect(d.report).toContain("## Release loop: stopped, for the owner");
  });

  it("a red that is no test (infra): stop with the cause, nothing filed", async () => {
    const gh = new FakeGitHub();
    const findings = loop.findingsOf(input({ jobs: { unit: "success", gateway: "success", ui: "success", live: "failure" }, rows: { ...input().rows, live: [] } }), "fail");
    const d = loop.nextStep([round("1111", findings, await filed(gh, findings, "1"))], { mainSha: "1111" });
    expect(d.action).toBe("stop");
    expect(d.reason).toContain("not a test: T4 live: no result");
    expect(gh.calls).toEqual([]);
  });

  it("only a known open issue is red (#109, live): stop for the owner, never the override", async () => {
    const gh = new FakeGitHub();
    gh.add({ number: 109 });
    const tests = [{ file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3 }];
    const findings = loop.findingsOf(input({ jobs: { unit: "success", gateway: "success", ui: "success", live: "failure" }, rows: { ...input().rows, live: [liveRow("2026.11.12", ["latest"], tests)] } }), "fail");
    const d = loop.nextStep([round("1111", findings, await filed(gh, findings, "1", LEDGER))], { mainSha: "1111" });
    expect(d.action).toBe("stop");
    expect(d.reason).toContain("only known open issues (#109)");
    expect(d.reason).toContain('the owner decides, for example "release despite red"');
    expect(JSON.stringify(d)).not.toContain("live_red_reason");
  });

  it("a new red beside a known open one: fix only the new one", async () => {
    const gh = new FakeGitHub();
    gh.add({ number: 109 });
    gh.add({ number: 11, state: "closed" });
    const tests = [{ file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3 }];
    const findings = loop.findingsOf(input({ jobs: { unit: "success", gateway: "failure", ui: "success", live: "failure" }, rows: { ...input().rows, gateway: gatewayRed(), live: [liveRow("2026.11.12", ["latest"], tests)] } }), "fail");
    const d = loop.nextStep([round("1111", findings, await filed(gh, findings, "1", LEDGER))], { mainSha: "1111" });
    expect(d.action).toBe("fix");
    expect(d.issues).toEqual([gh.issues.find((i) => i.number > 200)!.number]);
  });

  it("missing pieces stop the loop: no gate, no findings, no issues.json, a red with no issue", async () => {
    const r = round("1111", redGatewayFindings(), null);
    expect(loop.nextStep([{ ...r, gate: null }]).reason).toContain("the gate did not decide");
    expect(loop.nextStep([{ ...r, findings: null }]).reason).toContain("wrote no findings.json");
    expect(loop.nextStep([r]).reason).toContain("wrote no issues.json");
    const empty = { runId: "1", runUrl: RUN_URL("1"), rehearsal: false, items: [], infra: [] };
    expect(loop.nextStep([{ ...r, issues: empty }]).reason).toContain("red scenarios without an issue");
  });

  it("at most 6 dry runs", async () => {
    const gh = new FakeGitHub();
    const rounds = [];
    for (let i = 0; i < 6; i += 1) rounds.push(round(`${i}000`, greenFindings(), await filed(gh, greenFindings(), String(i))));
    const d = loop.nextStep(rounds, { mainSha: "9999" });
    expect(d.action).toBe("stop");
    expect(d.reason).toContain("already ran 6 dry runs");
  });
});

describe("gitSameCode: the same code unless something other than CHANGELOG.md changed", () => {
  const repo = mkdtempSync(join(tmpdir(), "release-loop-git-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  const commit = (path: string, text: string) => {
    writeFileSync(join(repo, path), text);
    git("add", path);
    git("commit", "-q", "-m", path);
    return git("rev-parse", "HEAD");
  };

  it("equal, changelog only, code, unknown", () => {
    git("init", "-q");
    mkdirSync(join(repo, "src"), { recursive: true });
    const a = commit("src/a.ts", "1");
    const b = commit("CHANGELOG.md", "## 1.2.3");
    const c = commit("src/a.ts", "2");
    expect(loop.gitSameCode(a, a, repo)).toBe(true);
    expect(loop.gitSameCode(a, b, repo)).toBe(true);
    expect(loop.gitSameCode(b, c, repo)).toBe(false);
    expect(loop.gitSameCode(a, "f".repeat(40), repo)).toBe(false);
    expect(loop.gitSameCode("", a, repo)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The CLI, as release.yml's `issues` job and the agent run it.

let server: Server;
let api = "";
let gh = new FakeGitHub();
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer ghs_STUB") {
        res.writeHead(401).end("{}");
        return;
      }
      gh.request(req.method ?? "GET", req.url ?? "/", raw ? JSON.parse(raw) : undefined).then(
        (payload) => res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" }).end(JSON.stringify(payload)),
        () => res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "Not Found" })),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
});

const work = mkdtempSync(join(tmpdir(), "release-loop-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const cli = async (args: string[], env: Record<string, string> = {}) => {
  // Async, so the in-process stub server can answer while the script runs.
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? "", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
};

describe("the CLI", () => {
  beforeEach(() => {
    gh = new FakeGitHub();
  });

  it("file-issues: files with the real ledger (#109 linked, a new scenario opened), writes issues.json and the summary", async () => {
    gh.add({ number: 109 });
    const tests = [{ file: "history-continuity.live.test.ts", name: HISTORY_C, state: "failed", tries: 3, message: "Cursor said SECRET" }];
    const findings = loop.findingsOf(input({ jobs: { unit: "success", gateway: "failure", ui: "success", live: "failure" }, rows: { ...input().rows, gateway: gatewayRed(), live: [liveRow("2026.11.12", ["latest"], tests)] } }), "fail");
    const dir = join(work, "cli-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "findings.json"), JSON.stringify(findings));
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const run = await cli(["file-issues", "--findings", join(dir, "findings.json"), "--out", join(dir, "issues", "issues.json"), "--run-url", RUN_URL("77")], {
      GITHUB_TOKEN: "ghs_STUB",
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_API_URL: api,
      GITHUB_RUN_ID: "77",
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(run.status, run.stderr).toBe(0);
    const issues = JSON.parse(readFileSync(join(dir, "issues", "issues.json"), "utf8")) as Issues;
    expect(issues.items.map((i) => [i.action, i.kind])).toEqual([
      ["opened", "red"],
      ["linked", "red"],
    ]);
    expect(issues.items[1]!.issue).toBe(109);
    expect(readFileSync(summary, "utf8")).toContain("linked to the known open issue #109");
    expect(JSON.stringify(gh.issues)).not.toContain("SECRET");
    expect(run.stdout + run.stderr).not.toContain("ghs_STUB");
  });

  it("file-issues: findings but no token -> exit 1; nothing to file -> exit 0 with no token; bad arguments -> exit 2", async () => {
    const dir = join(work, "cli-2");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "red.json"), JSON.stringify(redGatewayFindings()));
    writeFileSync(join(dir, "green.json"), JSON.stringify(greenFindings()));
    const base = ["--out", join(dir, "issues.json"), "--run-url", RUN_URL("78"), "--run-id", "78"];
    expect((await cli(["file-issues", "--findings", join(dir, "red.json"), ...base])).status).toBe(1);
    const green = await cli(["file-issues", "--findings", join(dir, "green.json"), ...base]);
    expect(green.status, green.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "issues.json"), "utf8")).items).toEqual([]);
    expect((await cli(["file-issues", "--findings", join(dir, "red.json"), "--out", join(dir, "x.json"), "--run-url", "nope", "--run-id", "1"])).status).toBe(2);
    expect((await cli(["bogus"])).status).toBe(2);
  });

  it("next: reads the round dirs, prints the report, writes the decision", async () => {
    const gh2 = new FakeGitHub();
    const red = redGatewayFindings();
    const issues = await filed(gh2, red, "81");
    const dir = join(work, "round-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ databaseId: 81, url: RUN_URL("81"), headSha: "1111" }));
    writeFileSync(join(dir, "gate.json"), JSON.stringify({ verdict: "fail", dryRun: true }));
    writeFileSync(join(dir, "findings.json"), JSON.stringify(red));
    writeFileSync(join(dir, "issues.json"), JSON.stringify(issues));
    const run = await cli(["next", "--round", dir, "--main", "1111", "--out", join(work, "decision.json")]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("## Release loop: fix batch");
    expect(run.stdout).toContain("release loop: fix");
    expect(JSON.parse(readFileSync(join(work, "decision.json"), "utf8"))).toMatchObject({ action: "fix", issues: [issues.items[0]!.issue] });
    expect((await cli(["next"])).status).toBe(2);
  });
});

describe("release-loop.mjs never touches the Cursor key", () => {
  it("reads no CURSOR_ variable", () => {
    expect(readFileSync(SCRIPT, "utf8")).not.toMatch(/CURSOR_/);
  });
});

