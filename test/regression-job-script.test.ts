import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * scripts/regression-job.sh (epic-regression-gate ticket 4.10): the tier step both jobs of
 * `.github/workflows/regression.yml` run. The script runs in a copy of `scripts/` whose `regression.sh` is a stub that
 * records its arguments and writes the result the case asks for, so no tier runs.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOB = join(ROOT, "scripts", "regression-job.sh");
const RESULT = ".regression/logs/result-2026.10.3.json";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A checkout with the job script and a stub regression.sh: `STUB_RESULT` (JSON, written to --result) and `STUB_EXIT`. */
function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), "oac-regression-job-"));
  dirs.push(dir);
  mkdirSync(join(dir, "scripts"));
  copyFileSync(JOB, join(dir, "scripts", "regression-job.sh"));
  const stub = join(dir, "scripts", "regression.sh");
  writeFileSync(
    stub,
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" >"$(dirname "$0")/../args.txt"',
      'echo "stub tier output"',
      'result=""',
      'while [ $# -gt 0 ]; do if [ "$1" = --result ]; then result="$2"; fi; shift; done',
      'if [ -n "${STUB_RESULT:-}" ]; then printf "%s" "$STUB_RESULT" >"$result"; fi',
      'exit "${STUB_EXIT:-0}"',
      "",
    ].join("\n"),
  );
  chmodSync(stub, 0o755);
  return dir;
}

type Run = { code: number; stdout: string; args: string[] | undefined; result: any; output: string };

function run(dir: string, tier: string[], env: Record<string, string>): Promise<Run> {
  const githubOutput = join(dir, "github-output");
  writeFileSync(githubOutput, "");
  return new Promise((done) => {
    execFile(
      join(dir, "scripts", "regression-job.sh"),
      tier,
      { env: { PATH: process.env.PATH ?? "", OPENCLAW: "2026.10.3", RESULT, REQUESTS: "min", GITHUB_OUTPUT: githubOutput, ...env }, timeout: 20_000 },
      (error, stdout, stderr) => {
        const argsFile = join(dir, "args.txt");
        const resultFile = join(dir, RESULT);
        done({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: `${stdout}${stderr}`,
          args: existsSync(argsFile) ? readFileSync(argsFile, "utf8").trim().split("\n") : undefined,
          result: existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : undefined,
          output: readFileSync(githubOutput, "utf8"),
        });
      },
    );
  });
}

const passed = JSON.stringify({ version: "2026.10.3", result: "passed", failed: [] });

describe("scripts/regression-job.sh: the regression workflow's tier step", () => {
  it("runs the tier with the version and result file, logs its output, adds the requests, and marks the setup done", async () => {
    const dir = checkout();
    const result = await run(dir, ["gateway"], { STUB_RESULT: passed, REQUESTS: "min, extended-stable" });
    expect(result.code).toBe(0);
    expect(result.args).toEqual(["gateway", "--openclaw", "2026.10.3", "--result", RESULT]);
    expect(result.stdout).toContain("stub tier output");
    expect(readFileSync(join(dir, ".regression/logs/tier.log"), "utf8")).toContain("stub tier output");
    expect(result.result).toEqual({ version: "2026.10.3", result: "passed", failed: [], requests: ["min", "extended-stable"] });
    expect(result.output).toBe("setup=done\n");
  });

  it("exits with the tier's own code, not tee's, and a failed tier still counts as a complete setup", async () => {
    const result = await run(checkout(), ["ui"], { STUB_RESULT: JSON.stringify({ version: "2026.10.3", result: "failed", failed: ["a > b"] }), STUB_EXIT: "3" });
    expect(result.code).toBe(3);
    expect(result.result.result).toBe("failed");
    expect(result.output).toBe("setup=done\n");
  });

  it("writes an error result when the tier wrote none, and no setup line (live keeps its tier field)", async () => {
    const gateway = await run(checkout(), ["gateway"], { STUB_EXIT: "1" });
    expect(gateway.code).toBe(1);
    expect(gateway.result).toEqual({ version: "2026.10.3", result: "error", failed: [], requests: ["min"] });
    expect(gateway.output).toBe("");
    const live = await run(checkout(), ["live"], { STUB_EXIT: "1" });
    expect(live.result).toEqual({ version: "2026.10.3", tier: "live", result: "error", failed: [], requests: ["min"] });
  });

  it("live passes the turn cap (default 400)", async () => {
    expect((await run(checkout(), ["live"], { STUB_RESULT: passed })).args).toEqual(["live", "--openclaw", "2026.10.3", "--result", RESULT, "--turn-cap", "400"]);
    expect((await run(checkout(), ["live"], { STUB_RESULT: passed, TURN_CAP: "12" })).args?.slice(-2)).toEqual(["--turn-cap", "12"]);
  });

  it("tests the one .tgz of TGZ_DIR, and refuses a folder without exactly one before the tier runs", async () => {
    const dir = checkout();
    const tgz = join(dir, "tgz");
    mkdirSync(tgz);
    const none = await run(dir, ["gateway"], { STUB_RESULT: passed, TGZ_DIR: tgz });
    expect(none.code).toBe(1);
    expect(none.stdout).toContain("::error title=Regression tgz::the artifact must hold exactly one .tgz, found 0");
    expect(none.args).toBeUndefined();
    writeFileSync(join(tgz, "openclaw-all-cli-1.0.0.tgz"), "");
    const one = await run(dir, ["gateway"], { STUB_RESULT: passed, TGZ_DIR: tgz });
    expect(one.code).toBe(0);
    expect(one.args?.slice(-2)).toEqual(["--tgz", join(tgz, "openclaw-all-cli-1.0.0.tgz")]);
    writeFileSync(join(tgz, "openclaw-all-cli-1.0.1.tgz"), "");
    rmSync(join(dir, "args.txt"));
    const two = await run(dir, ["gateway"], { STUB_RESULT: passed, TGZ_DIR: tgz });
    expect(two.code).toBe(1);
    expect(two.stdout).toContain("found 2");
    expect(two.args).toBeUndefined();
  });

  it("force_red fails a passed version on purpose after the tier ran", async () => {
    const result = await run(checkout(), ["gateway"], { STUB_RESULT: passed, FORCE_RED: "true" });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("::warning title=Regression::force_red: this version fails on purpose");
    expect(result.result.result).toBe("failed");
    expect(result.result.failed).toEqual(["force_red: failed on purpose (workflow_dispatch input)"]);
    expect(result.output).toBe("setup=done\n");
  });

  it("exits 2 on an unknown tier or a missing version or result file", async () => {
    expect((await run(checkout(), [], {})).code).toBe(2);
    expect((await run(checkout(), ["nightly"], {})).code).toBe(2);
    expect((await run(checkout(), ["gateway"], { OPENCLAW: "" })).code).toBe(2);
    expect((await run(checkout(), ["gateway"], { RESULT: "" })).code).toBe(2);
  });

  it("is the tier step of both regression.yml jobs", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/regression.yml"), "utf8");
    expect(workflow).toContain('run: scripts/regression-job.sh "$TIER"');
    expect(workflow).toContain("run: scripts/regression-job.sh live");
    // The block it replaced is gone from the workflow.
    expect(workflow).not.toContain("PIPESTATUS");
  });
});
