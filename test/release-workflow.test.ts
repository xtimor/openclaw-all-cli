import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The job graph of `.github/workflows/release.yml` (epic-regression-gate ticket 4.7): the regression tiers test the one
 * tarball `prepare` packed, the gate decides from all of them, and only `publish`, on the gate's pass, holds a secret or
 * a write permission. GitHub runs the workflow only after merge, so this reads its text (no YAML parser in the project):
 * each job is the block under `jobs:` that starts at a two-space `<id>:` line.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const RELEASE = read(".github/workflows/release.yml");
const REGRESSION = read(".github/workflows/regression.yml");

/** The jobs of a workflow: id -> the text of its block. */
function jobsOf(text: string): Map<string, string> {
  const lines = text.split("\n");
  const start = lines.indexOf("jobs:");
  expect(start).toBeGreaterThan(0);
  const jobs = new Map<string, string>();
  let id = "";
  let block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const head = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
    if (head) {
      if (id) jobs.set(id, block.join("\n"));
      id = head[1]!;
      block = [];
    } else if (id) block.push(line);
  }
  if (id) jobs.set(id, block.join("\n"));
  return jobs;
}

/**
 * Every use of the `secrets` context in a workflow that release.yml calls with `secrets: inherit` (backlog 44), except
 * `secrets.CURSOR_API_KEY` in the `live` job: "<job>: <the text from the word on>". GitHub context names are
 * case-insensitive, so any case of the word counts, and so does any form (a property, an index, the bare context in a
 * function). Only whole comment lines are left out; a trailing comment that names secrets fails too (fail closed).
 */
function secretUses(workflow: string): string[] {
  const text = workflow
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const start = text.indexOf("\njobs:\n");
  const parts: Array<[string, string]> = [["(top level)", start < 0 ? text : text.slice(0, start)]];
  if (start >= 0) parts.push(...jobsOf(text.slice(start)).entries());
  const found: string[] = [];
  for (const [id, part] of parts) {
    for (const m of part.matchAll(/\bsecrets\b/gi)) {
      const rest = part.slice(m.index);
      const allowed = id === "live" && /^secrets\.CURSOR_API_KEY(?![\w.])/.test(rest);
      if (!allowed) found.push(`${id}: ${rest.slice(0, 40).split("\n")[0]!.replace(/\s*}}.*$/, "")}`);
    }
  }
  return found;
}

const jobs = jobsOf(RELEASE);
const job = (id: string) => {
  const text = jobs.get(id);
  expect(text, `release.yml has a job ${id}`).toBeDefined();
  return text!;
};

describe("release.yml: nothing publishes while a tier is red", () => {
  it("has exactly the jobs prepare, the three tiers, gate, issues, and publish", () => {
    expect([...jobs.keys()]).toEqual(["prepare", "gateway", "ui", "live", "gate", "issues", "publish"]);
  });

  it("issues files the gate's red scenarios (release-loop.mjs) only on a dispatch from main, after the gate decided (ticket 4.8)", () => {
    const issues = job("issues");
    expect(issues).toContain("needs: [prepare, gate]");
    // The issue flow trusts the issue only for a run of release.yml on main (REGRESSION_WORKFLOWS); a tag push files nothing.
    expect(issues).toContain(
      "if: ${{ !cancelled() && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && (needs.gate.result == 'success' || needs.gate.result == 'failure') }}",
    );
    expect(issues).toMatch(/permissions:\n\s+contents: read\n\s+issues: write/);
    expect(issues).toContain("name: release-gate\n          path: ${{ runner.temp }}/release-gate");
    expect(issues).toContain('run: node scripts/release-loop.mjs file-issues --gate "$RUNNER_TEMP/release-gate" --out "$RUNNER_TEMP/release-issues/issues.json" --run-url "$RUN_URL" --forced "$FORCED"');
    // The dispatch input force_red reaches the job: a forced run's one issue is marked forced (never trusted), whatever else is red.
    expect(issues).toContain("FORCED: ${{ inputs.force_red || 'none' }}");
    // The gate (the publish path) imports nothing of the loop; both read result rows through scripts/regression-rows.mjs.
    expect(read("scripts/release-gate.mjs")).not.toMatch(/(from|import\()\s*["'][^"']*release-loop/);
    expect(read("scripts/release-gate.mjs")).toContain('from "./regression-rows.mjs"');
    expect(issues).toContain("GITHUB_TOKEN: ${{ github.token }}");
    expect(issues).toContain("name: release-issues");
    expect(issues).toContain("persist-credentials: false");
    // The marker the issue flow trusts names a run of this very file, and it is the one the script writes.
    expect(read("scripts/issue-flow/transitions.mjs")).toContain('{ path: ".github/workflows/release.yml", marker: /^<!-- regression-release run=(\\d{1,20}) -->$/ }');
    expect(read("scripts/release-loop.mjs")).toContain("const marker = (runId, mode) => `<!-- regression-release run=${runId}${MODES[mode]} -->`;");
  });

  it("prepare runs the unit checks and packs (release.sh prepare), and uploads that one tarball as release-tgz", () => {
    const prepare = job("prepare");
    expect(prepare).toContain("run: scripts/release.sh prepare");
    expect(prepare).toContain("tgz_artifact: release-tgz");
    expect(prepare).toMatch(/name: release-tgz\n\s+path: out\/\$\{\{ steps\.prepare\.outputs\.tarball \}\}\n\s+if-no-files-found: error/);
    for (const output of ["tag", "version", "sha256", "tarball", "dry_run", "checks_seconds"]) {
      expect(prepare).toContain(`${output}: \${{ steps.prepare.outputs.${output} }}`);
    }
    expect(prepare).toContain("RELEASE_FORCE_RED: ${{ github.event_name == 'workflow_dispatch' && inputs.force_red || 'none' }}");
  });

  it("each tier calls regression.yml on the prepared tarball with the release's versions", () => {
    const expected = { gateway: ["gateway", "min extended-stable latest"], ui: ["ui", "min extended-stable latest"], live: ["live", "latest"] } as const;
    for (const [id, [tier, versions]] of Object.entries(expected)) {
      const text = job(id);
      expect(text).toContain("needs: prepare");
      expect(text).toContain("uses: ./.github/workflows/regression.yml");
      expect(text).toContain(`tier: ${tier}\n`);
      expect(text).toContain(`versions: ${versions}\n`);
      expect(text).toContain("tgz_artifact: ${{ needs.prepare.outputs.tgz_artifact }}");
      expect(text).toContain(`force_red: \${{ inputs.force_red == '${tier}' }}`);
      expect(text).toMatch(/permissions:\n\s+contents: read\n/);
    }
    expect(job("live")).toContain("live_turn_cap: 400");
  });

  it("the gate expects a result for every version each tier call requests (the live override needs one per live version)", () => {
    const gate = job("gate");
    for (const id of ["gateway", "ui", "live"]) {
      const versions = /\n\s+versions: ([^\n]+)\n/.exec(job(id))?.[1];
      expect(versions, id).toBeTruthy();
      expect(gate).toContain(`GATE_${id.toUpperCase()}_VERSIONS: ${versions}\n`);
    }
  });

  it("the gate runs after every tier, even a failed one, and decides with release-gate.mjs from all their results", () => {
    const gate = job("gate");
    expect(gate).toContain("needs: [prepare, gateway, ui, live]");
    expect(gate).toContain("if: ${{ !cancelled() }}");
    expect(gate).toContain("run: node scripts/release-gate.mjs decide");
    for (const [env, value] of [
      ["GATE_PREPARE", "needs.prepare.result"],
      ["GATE_GATEWAY", "needs.gateway.result"],
      ["GATE_UI", "needs.ui.result"],
      ["GATE_LIVE", "needs.live.result"],
      ["GATE_GATEWAY_RESULTS", "needs.gateway.outputs.results"],
      ["GATE_UI_RESULTS", "needs.ui.outputs.results"],
      ["GATE_LIVE_RESULTS", "needs.live.outputs.results"],
      ["GATE_SHA256", "needs.prepare.outputs.sha256"],
      ["GATE_VERSION", "needs.prepare.outputs.version"],
    ]) {
      expect(gate).toContain(`${env}: \${{ ${value} }}`);
    }
    // The override reason only from a dispatch (a tag push has no inputs and never overrides).
    expect(gate).toContain("GATE_LIVE_RED_REASON: ${{ github.event_name == 'workflow_dispatch' && inputs.live_red_reason || '' }}");
    expect(gate).toContain("name: release-gate");
  });

  it("every GATE_ variable the script reads is set by the gate job, and no other", () => {
    const script = read("scripts/release-gate.mjs");
    const read_ = new Set([...script.matchAll(/env\.(GATE_[A-Z0-9_]+)/g)].map((m) => m[1]));
    // GATE_<TIER>_RESULTS and GATE_<TIER>_VERSIONS are read through a template.
    for (const tier of ["GATEWAY", "UI", "LIVE"]) for (const suffix of ["RESULTS", "VERSIONS"]) read_.add(`GATE_${tier}_${suffix}`);
    const set = new Set([...job("gate").matchAll(/^\s+(GATE_[A-Z0-9_]+):/gm)].map((m) => m[1]));
    expect([...set].sort()).toEqual([...read_].sort());
  });

  it("the gate reads the result artifacts regression.yml names per tier", () => {
    const gate = job("gate");
    expect(REGRESSION).toContain("ARTIFACTS: ${{ inputs.tier == 'ui' && 'regression-ui' || inputs.tier == 'live' && 'regression-live' || 'regression' }}");
    expect(REGRESSION).toContain("name: ${{ env.ARTIFACTS }}-result-${{ matrix.version }}");
    for (const [pattern, dir] of [
      ["regression-result-*", "gateway"],
      ["regression-ui-result-*", "ui"],
      ["regression-live-result-*", "live"],
    ]) {
      expect(gate).toContain(`pattern: ${pattern}\n          path: \${{ runner.temp }}/results/${dir}`);
    }
  });

  it("regression.yml takes what release.yml passes", () => {
    const call = REGRESSION.slice(REGRESSION.indexOf("workflow_call:"), REGRESSION.indexOf("workflow_dispatch:"));
    for (const input of ["versions", "tier", "live_turn_cap", "tgz_artifact", "force_red"]) expect(call).toContain(`\n      ${input}:\n`);
    expect(call).toContain("value: ${{ jobs.summary.outputs.results }}");
  });

  it("publish runs only on the gate's pass, not on the implicit success() (a live override leaves the live call failed)", () => {
    const publish = job("publish");
    expect(publish).toContain("needs: [prepare, gate]");
    expect(publish).toContain(
      "if: ${{ !cancelled() && needs.prepare.result == 'success' && needs.gate.result == 'success' && needs.gate.outputs.verdict == 'pass' }}",
    );
    expect(publish).toContain("run: scripts/release.sh publish");
    expect(publish).toContain("name: release-tgz");
    expect(publish).toContain("name: release-gate");
    expect(publish).toContain("RELEASE_TAG: ${{ needs.prepare.outputs.tag }}");
    expect(publish).toContain("DRY_RUN: ${{ needs.prepare.outputs.dry_run }}");
    expect(publish).toContain("RELEASE_SHA256: ${{ needs.prepare.outputs.sha256 }}");
    expect(publish).toContain("RELEASE_GATE: ${{ runner.temp }}/release-gate/gate.json");
    expect(publish).toContain("RELEASE_TGZ: ${{ runner.temp }}/release-tgz");
  });

  it("only the live call passes secrets: inherit (backlog 44: the called live job saw an empty key without it); no other job or call does", () => {
    expect(RELEASE.match(/^\s*secrets:/gm)).toHaveLength(1);
    expect(job("live")).toMatch(/\n {4}secrets: inherit\n/);
    for (const [id, text] of jobs) if (id !== "live") expect(text, id).not.toMatch(/^\s*secrets:/m);
  });

  it("regression.yml names only CURSOR_API_KEY, only in its live job, and never the whole secrets context (the live call inherits every repository and organization secret)", () => {
    expect(secretUses(REGRESSION)).toEqual([]);
    expect(jobsOf(REGRESSION).get("live")).toContain("CURSOR_API_KEY: ${{ secrets.CURSOR_API_KEY }}");
  });

  it("the secrets check refuses every other way to reach a secret, in any case, and in any other job", () => {
    const workflow = (live: string, other = "") =>
      `on: push\n# a comment may say secrets.NPM_TOKEN\njobs:\n  live:\n    steps:\n      - run: x\n        env:\n          K: ${live}\n  tier:\n    steps:\n      - run: y ${other}\n`;
    expect(secretUses(workflow("${{ secrets.CURSOR_API_KEY }}"))).toEqual([]);
    for (const bad of [
      "${{ secrets.NPM_TOKEN }}",
      "${{ toJSON(secrets) }}",
      "${{ toJSON(secrets.NPM_TOKEN) }}",
      "${{ join(secrets.*, ',') }}",
      "${{ contains(secrets, 'x') }}",
      "${{ secrets }}",
      "${{ secrets['NPM_TOKEN'] }}",
      "${{ SECRETS.NPM_TOKEN }}",
      "${{ Secrets.CURSOR_API_KEY }}",
      "${{ secrets.CURSOR_API_KEY_2 }}",
      "${{ secrets . CURSOR_API_KEY }}",
    ]) {
      expect(secretUses(workflow(bad)), bad).not.toEqual([]);
    }
    expect(secretUses(workflow("${{ secrets.CURSOR_API_KEY }}", "${{ secrets.CURSOR_API_KEY }}"))).toEqual(["tier: secrets.CURSOR_API_KEY"]);
    expect(secretUses(`env:\n  K: \${{ secrets.CURSOR_API_KEY }}\n${workflow("${{ secrets.CURSOR_API_KEY }}").slice(9)}`)).toEqual(["(top level): secrets.CURSOR_API_KEY"]);
  });

  it("only publish holds a secret; only publish and issues a write permission (issues: write alone)", () => {
    for (const [id, text] of jobs) {
      const secrets = [...text.matchAll(/secrets\.[A-Z0-9_]+[^}]*/g)].map((m) => m[0].trim());
      const writes = [...text.matchAll(/^\s+([a-z-]+): write/gm)].map((m) => m[1]);
      if (id === "publish") {
        expect(secrets.sort()).toEqual(["secrets.CLAWHUB_TOKEN", "secrets.NPM_TOKEN"]);
        expect(writes.sort()).toEqual(["contents", "id-token"]);
      } else if (id === "issues") {
        expect(secrets, id).toEqual([]);
        expect(writes, id).toEqual(["issues"]);
      } else {
        expect(secrets, id).toEqual([]);
        expect(writes, id).toEqual([]);
      }
    }
    // The workflow's own default is read-only.
    expect(RELEASE).toMatch(/\npermissions:\n {2}contents: read\n/);
  });

  it("keeps the triggers, the dispatch inputs, and adds the override and force_red inputs", () => {
    expect(RELEASE).toContain("tags: ['v*']");
    for (const input of ["tag", "bump", "dry_run", "live_red_reason", "force_red"]) expect(RELEASE).toContain(`\n      ${input}:\n`);
    expect(RELEASE).toContain("options: [none, gateway, ui, live]");
    expect(RELEASE).toContain("group: release");
  });
});

describe("ci.yml: actionlint proves the workflows on every pull request", () => {
  it("runs the official actionlint image pinned by digest, read-only", () => {
    const ci = jobsOf(read(".github/workflows/ci.yml")).get("actionlint");
    expect(ci).toBeDefined();
    // By digest, like every action is pinned by full sha; the comment names the version.
    expect(ci).toMatch(/uses: docker:\/\/rhysd\/actionlint@sha256:[0-9a-f]{64} # \d+\.\d+\.\d+\n/);
    expect(ci).toMatch(/permissions:\n\s+contents: read\n/);
    expect(ci).not.toMatch(/secrets\./);
  });

  it("keeps its shellcheck pass on, so the bash of every run: block is linted (ticket 4.10)", () => {
    const ci = jobsOf(read(".github/workflows/ci.yml")).get("actionlint") ?? "";
    expect(ci).toMatch(/args: -color -pyflakes=\n/);
    expect(ci).not.toContain("-shellcheck=");
  });
});

describe("regression.yml: the live job always ends with a result (backlog 48)", () => {
  const live = jobsOf(REGRESSION).get("live") ?? "";
  /** The minutes between the tests' budget and the job's limit: setup, the token reader and the steps after the tier. */
  const MARGIN_MINUTES = 25;

  it("gives the job's timeout-minutes at least the documented margin above the tests' LIVE_BUDGET_MINUTES", () => {
    const timeout = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(live)?.[1]);
    const budget = Number(/^ +LIVE_BUDGET_MINUTES: "(\d+)"$/m.exec(live)?.[1]);
    expect(timeout).toBeGreaterThan(0);
    expect(budget).toBeGreaterThan(0);
    expect(timeout - budget).toBeGreaterThanOrEqual(MARGIN_MINUTES);
    // The script's own default is the job's value, so a local run is bounded the same way.
    expect(read("scripts/regression.sh")).toContain(`BUDGET_MINUTES="\${LIVE_BUDGET_MINUTES:-${budget}}"`);
  });

  it("collects and uploads the failure logs also when the job is cancelled", () => {
    const steps = live.split(/\n(?= {6}- )/);
    const collect = steps.find((step) => step.includes("name: Collect the failure logs"));
    const upload = steps.find((step) => step.includes("uses: actions/upload-artifact@") && step.includes("-logs-"));
    expect(collect).toMatch(/- if: failure\(\) \|\| cancelled\(\)\n/);
    expect(upload).toMatch(/- if: failure\(\) \|\| cancelled\(\)\n/);
  });
});
