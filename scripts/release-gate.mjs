#!/usr/bin/env node
// The release gate (epic-regression-gate ticket 4.7): decides from every regression tier's result whether
// `.github/workflows/release.yml` may publish the tarball its `prepare` job packed, and writes the one combined release
// summary (results, timings, Cursor tokens across tiers). Dependency-free.
//
//   node scripts/release-gate.mjs decide        (input from GATE_* env, below; writes $GATE_OUT/gate.json and gate-notes.md)
//   node scripts/release-gate.mjs check --gate <gate.json> --sha256 <sha> --version <v> --notes-out <file>
//
// The tiers: T1 unit (scripts/ci-check.sh, run by release.sh prepare: the `prepare` job's result), T2 Gateway, T3 Control
// UI, T4 live (each a call of regression.yml: the call job's result and its `results` output, else the result files it
// uploaded). A tier is green only when its job succeeded, it has at least one result, every result is `passed`, and
// every result tested the prepared tarball (its sha256). T1 to T3 red: red, with no override. T4 red: red, unless the
// owner's reason to "release despite red" is given (the dispatch input `live_red_reason`); then the gate passes and
// gate-notes.md holds the reason and the red live tests by name (never their messages), for the release notes.
//
// decide env: GATE_OUT (dir), GATE_TAG, GATE_VERSION, GATE_SHA256, GATE_TARBALL, GATE_DRY_RUN (true|false),
//   GATE_CHECKS_SECONDS, GATE_PREPARE (the prepare job's result), GATE_GATEWAY, GATE_UI, GATE_LIVE (the call jobs'
//   results), GATE_GATEWAY_RESULTS, GATE_UI_RESULTS, GATE_LIVE_RESULTS (their `results` outputs, JSON), GATE_RESULTS_DIR
//   (holds gateway/, ui/, live/ with the downloaded result-<version>.json files, read when an output is missing),
//   GATE_LIVE_RED_REASON. Also GITHUB_STEP_SUMMARY and GITHUB_OUTPUT (`verdict=pass|fail`) when set.
//   Exit 0 on pass, 1 on red, 2 on usage.
// check: exit 0 when the gate file says pass for this sha256 and version (prints the one summary line, writes the notes
//   addendum, maybe empty, to --notes-out); 1 otherwise, with the reason on stderr.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TIERS = Object.freeze([
  Object.freeze({ id: "unit", title: "T1 unit", overridable: false }),
  Object.freeze({ id: "gateway", title: "T2 Gateway", overridable: false }),
  Object.freeze({ id: "ui", title: "T3 Control UI", overridable: false }),
  Object.freeze({ id: "live", title: "T4 live", overridable: true }),
]);

const REASON_MAX = 500;
const NAMES_PER_VERSION = 20;
const LINE_MAX = 300;

/** One line of text, for a table cell or a list item: control characters and backticks out, capped. */
function flat(text, max = LINE_MAX) {
  const line = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/`/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The owner's reason, as it goes into the notes: one line, no HTML comment, at most REASON_MAX characters; "" when none. */
export function normalizeReason(text) {
  return flat(String(text ?? "").replace(/<!--|-->/g, ""), REASON_MAX);
}

export function duration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "-";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

const tokenTotal = (row) => (row?.tokens && Number.isFinite(row.tokens.total) ? row.tokens.total : null);
const count = (n) => n.toLocaleString("en-US");

/** The result rows of a tier: its `results` output when it parses to a non-empty array, else the result files in `dir`. */
export function tierRows(output, dir) {
  try {
    const parsed = JSON.parse(output ?? "");
    if (Array.isArray(parsed) && parsed.length > 0) return parsed.filter((row) => row && typeof row === "object");
  } catch {
    // No output (the call failed before its summary job): the files.
  }
  if (!dir || !existsSync(dir)) return [];
  const rows = [];
  for (const name of readdirSync(dir).filter((file) => /^result-.+\.json$/.test(file)).sort()) {
    try {
      const row = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (row && typeof row === "object") rows.push(row);
    } catch {
      rows.push({ version: name.slice("result-".length, -".json".length), result: "unreadable", failed: [] });
    }
  }
  return rows;
}

/** The red live tests of one result, by name only (file > test), for the release notes. */
function liveRedNames(row) {
  const names = [];
  for (const test of Array.isArray(row.tests) ? row.tests : []) {
    if (test?.state === "failed") names.push(`${flat(test.file, 100)} > ${flat(test.name, 200)}`);
  }
  for (const file of Array.isArray(row.files) ? row.files : []) {
    if (file?.result === "failed" && !names.some((name) => name.startsWith(`${flat(file.file, 100)} > `))) {
      names.push(`${flat(file.file, 100)} (failed outside its tests)`);
    }
  }
  if (Number(row.refusedTurns) > 0) names.push(`turn cap ${flat(row.turnCap)} reached: ${Number(row.refusedTurns)} turns refused`);
  if (Array.isArray(row.failed) && row.failed.some((entry) => String(entry).startsWith("force_red:"))) {
    names.push("force_red: failed on purpose (dry run input)");
  }
  if (names.length === 0) names.push(row.result === "passed" ? "a different tarball was tested" : `no test result (${flat(row.result || "no result")})`);
  return names;
}

/** One tier's verdict: green, the problems that make it red, and its rows. */
function judgeTier(tier, job, rows, sha256) {
  const problems = [];
  if (tier.id !== "unit") {
    if (job !== "success") problems.push(`the ${tier.title} jobs ended ${job || "without running"}`);
    if (rows.length === 0) problems.push("no result");
    for (const row of rows) {
      const version = flat(row.version || "unknown version", 60);
      if (row.result !== "passed") problems.push(`OpenClaw ${version}: ${flat(row.result || "no result", 40)}`);
      if (row.sha256 !== sha256) problems.push(`OpenClaw ${version}: tested sha256 ${flat(row.sha256 || "none", 80)}, not the release tarball's`);
    }
  } else if (job !== "success") {
    problems.push(`the prepare job (tag and npm checks, scripts/ci-check.sh, pack) ended ${job || "without running"}`);
  }
  return { id: tier.id, title: tier.title, overridable: tier.overridable, job: job || "", green: problems.length === 0, problems, rows };
}

/**
 * The gate's decision. `input`: {tag, version, sha256, tarball, dryRun, checksSeconds, jobs: {unit, gateway, ui, live}, rows:
 * {gateway, ui, live}, reason}. Returns {verdict, overridden, reason, tiers, totals, notes, summary, line}.
 */
export function decide(input) {
  const sha256 = String(input.sha256 ?? "");
  const reason = normalizeReason(input.reason);
  const tiers = TIERS.map((tier) => judgeTier(tier, input.jobs?.[tier.id], tier.id === "unit" ? [] : (input.rows?.[tier.id] ?? []), sha256));
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    tiers[0].problems.push("no sha256 of the prepared tarball");
    tiers[0].green = false;
  }
  const blocking = tiers.filter((tier) => !tier.overridable && !tier.green);
  const live = tiers.find((tier) => tier.id === "live");
  let verdict = "fail";
  let overridden = false;
  if (blocking.length === 0 && live.green) verdict = "pass";
  else if (blocking.length === 0 && reason) {
    verdict = "pass";
    overridden = true;
  }

  const seconds = [input.checksSeconds, ...tiers.flatMap((tier) => tier.rows.map((row) => row.seconds))].filter((n) => typeof n === "number" && Number.isFinite(n));
  const liveRows = live.rows;
  const tokens = liveRows.length > 0 && liveRows.every((row) => tokenTotal(row) !== null) ? liveRows.reduce((sum, row) => sum + tokenTotal(row), 0) : null;
  const totals = { seconds: seconds.reduce((sum, n) => sum + n, 0), tokens };

  let notes = "";
  if (overridden) {
    const lines = ["### Released despite a red live tier", "", "The live regression tier (the real cursor-agent and Cursor) was red for this release, and the owner released it anyway (\"release despite red\").", "", `Reason: ${reason}`, ""];
    const redRows = liveRows.filter((r) => r.result !== "passed" || r.sha256 !== sha256);
    if (redRows.length === 0) lines.push(`- ${live.problems.map((problem) => flat(problem)).join("; ")}`);
    for (const row of redRows) {
      const names = liveRedNames(row);
      lines.push(`Red on OpenClaw ${flat(row.version || "unknown version", 60)}:`, "");
      for (const name of names.slice(0, NAMES_PER_VERSION)) lines.push(`- \`${name}\``);
      if (names.length > NAMES_PER_VERSION) lines.push(`- and ${names.length - NAMES_PER_VERSION} more`);
      lines.push("");
    }
    notes = `${lines.join("\n").trimEnd()}\n`;
  }

  let line;
  if (verdict === "pass" && overridden) line = `passed with the owner's override of the red live tier ("release despite red": ${reason})`;
  else if (verdict === "pass") line = "passed: every tier is green on the release tarball";
  else line = `red: ${blocking.length > 0 ? blocking.map((tier) => tier.title).join(", ") : "T4 live"} — nothing is published`;

  const summary = summaryOf({ input, sha256, reason, tiers, verdict, overridden, totals, live });
  return { verdict, overridden, reason: overridden ? reason : "", reasonGiven: reason !== "", tiers, totals, notes, summary, line };
}

function summaryOf({ input, sha256, reason, tiers, verdict, overridden, totals, live }) {
  const out = [];
  const mode = input.dryRun ? "dry run" : "release";
  out.push(`## Release gate: openclaw-all-cli ${flat(input.version || "?", 60)} (${mode})`, "");
  if (verdict === "pass" && overridden) out.push(`**Passed with the owner's override.** The live tier (T4) is red; the owner's "release despite red" lets it through, and the reason goes into the release notes. ${input.dryRun ? "The publish dry run runs next." : "Publish runs next."}`);
  else if (verdict === "pass") out.push(`**Passed.** Every tier is green on the release tarball. ${input.dryRun ? "The publish dry run runs next." : "Publish runs next."}`);
  else out.push("**Red: nothing is published.** Fix the red tiers below (or, for the live tier only, the owner may release despite red) and run the release again.");
  out.push("", `Tarball \`${flat(input.tarball || "?", 120)}\`, sha256 \`${flat(sha256 || "?", 80)}\`: a result counts only when it tested this file.`, "");
  out.push("| Tier | OpenClaw | Requested | Result | Time | Cursor tokens |", "| --- | --- | --- | --- | --- | --- |");
  const unit = tiers[0];
  out.push(`| ${unit.title} (\`scripts/ci-check.sh\`) | - | - | ${unit.green ? "passed" : `failed (${unit.job || "not run"})`} | ${duration(input.checksSeconds)} | - |`);
  for (const tier of tiers.slice(1)) {
    if (tier.rows.length === 0) out.push(`| ${tier.title} | - | - | ${tier.job === "skipped" || !tier.job ? "not run" : `no result (${tier.job})`} | - | - |`);
    for (const row of tier.rows) {
      const requests = Array.isArray(row.requests) ? row.requests.map((r) => flat(r, 40)).join(", ") : flat(row.requested || "-", 40);
      const result = row.sha256 && row.sha256 !== sha256 ? `${flat(row.result, 20)}, other tarball` : flat(row.result || "no result", 30);
      const tokens = tier.id === "live" ? (tokenTotal(row) === null ? "unknown" : count(tokenTotal(row))) : "-";
      out.push(`| ${tier.title} | ${flat(row.version || "?", 60)} | ${requests} | ${result} | ${duration(row.seconds)} | ${tokens} |`);
    }
  }
  out.push("", `Total: ${duration(totals.seconds)} of tier time (the version jobs added up; they partly ran in parallel), Cursor tokens ${totals.tokens === null ? "unknown" : count(totals.tokens)}${live.rows.length > 0 ? "" : " (no live result)"}.`);
  const red = tiers.filter((tier) => !tier.green);
  if (red.length > 0) {
    out.push("", "### Red", "");
    for (const tier of red) {
      for (const problem of tier.problems) out.push(`- ${tier.title}: ${flat(problem)}`);
      for (const row of tier.rows.filter((r) => Array.isArray(r.failed) && r.failed.length > 0)) {
        for (const failed of row.failed.slice(0, 30)) out.push(`  - OpenClaw ${flat(row.version, 60)}: \`${flat(failed)}\``);
        if (row.failed.length > 30) out.push(`  - and ${row.failed.length - 30} more (the tier's own summary lists them)`);
      }
    }
  }
  if (reason) {
    out.push("", "### Override (live tier only)", "");
    if (overridden) out.push(`The owner released despite a red live tier. Reason: ${reason}`, "", "The release notes get the reason and the red live tests.");
    else if (tiers.some((tier) => !tier.overridable && !tier.green)) out.push(`A reason was given (${reason}), but T1 to T3 have no override: the release stays red.`);
    else out.push(`A reason was given (${reason}), but the live tier is green: the override is not used and the notes stay as they are.`);
  } else if (!live.green && tiers.every((tier) => tier.overridable || tier.green)) {
    out.push("", "Only the live tier is red. The owner may release despite red: a new dispatch with `live_red_reason` set to the owner's reason (docs/release.md, \"Release gate\").");
  }
  return `${out.join("\n")}\n`;
}

function readGateEnv(env) {
  const dir = env.GATE_RESULTS_DIR || "";
  const rows = {};
  for (const id of ["gateway", "ui", "live"]) rows[id] = tierRows(env[`GATE_${id.toUpperCase()}_RESULTS`], dir ? join(dir, id) : "");
  const checks = env.GATE_CHECKS_SECONDS === undefined || env.GATE_CHECKS_SECONDS === "" ? null : Number(env.GATE_CHECKS_SECONDS);
  return {
    tag: env.GATE_TAG || "",
    version: env.GATE_VERSION || "",
    sha256: env.GATE_SHA256 || "",
    tarball: env.GATE_TARBALL || "",
    dryRun: env.GATE_DRY_RUN !== "false",
    checksSeconds: Number.isFinite(checks) ? checks : null,
    jobs: { unit: env.GATE_PREPARE || "", gateway: env.GATE_GATEWAY || "", ui: env.GATE_UI || "", live: env.GATE_LIVE || "" },
    rows,
    reason: env.GATE_LIVE_RED_REASON || "",
  };
}

export function runDecide(env = process.env) {
  if (!env.GATE_OUT) {
    console.error("release-gate: GATE_OUT (the output directory) is required");
    return 2;
  }
  const input = readGateEnv(env);
  const result = decide(input);
  mkdirSync(env.GATE_OUT, { recursive: true });
  const gate = {
    verdict: result.verdict,
    overridden: result.overridden,
    reason: result.reason,
    tag: input.tag,
    version: input.version,
    sha256: input.sha256,
    tarball: input.tarball,
    dryRun: input.dryRun,
    line: result.line,
    totals: result.totals,
    tiers: result.tiers.map(({ id, title, job, green, problems, rows }) => ({
      id,
      title,
      job,
      green,
      problems,
      rows: rows.map((row) => ({ version: row.version ?? null, requests: row.requests ?? null, result: row.result ?? null, seconds: row.seconds ?? null, sha256: row.sha256 ?? null, tokens: tokenTotal(row) })),
    })),
  };
  writeFileSync(join(env.GATE_OUT, "gate.json"), `${JSON.stringify(gate, null, 2)}\n`);
  writeFileSync(join(env.GATE_OUT, "gate-notes.md"), result.notes);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, result.summary);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `verdict=${result.verdict}\n`);
  process.stdout.write(result.summary);
  console.log(`\nrelease gate: ${result.line}`);
  return result.verdict === "pass" ? 0 : 1;
}

export function runCheck(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = { "--gate": "gate", "--sha256": "sha256", "--version": "version", "--notes-out": "notesOut" }[argv[i]];
    if (!name || argv[i + 1] === undefined) {
      console.error(`release-gate: unknown or incomplete argument ${JSON.stringify(argv[i])}`);
      return 2;
    }
    options[name] = argv[i + 1];
  }
  if (!options.gate || !options.sha256 || !options.version || !options.notesOut) {
    console.error("usage: release-gate.mjs check --gate <gate.json> --sha256 <sha> --version <v> --notes-out <file>");
    return 2;
  }
  let gate;
  try {
    gate = JSON.parse(readFileSync(options.gate, "utf8"));
  } catch (error) {
    console.error(`release-gate: no readable gate file at ${options.gate} (${error instanceof Error ? error.code ?? error.message : String(error)})`);
    return 1;
  }
  if (gate?.verdict !== "pass") {
    console.error(`release-gate: the gate is ${JSON.stringify(gate?.verdict ?? null)}, not pass: ${flat(gate?.line ?? "")}`);
    return 1;
  }
  if (gate.sha256 !== options.sha256) {
    console.error(`release-gate: the gate passed sha256 ${flat(gate.sha256 ?? "none", 80)}, not this tarball's ${flat(options.sha256, 80)}`);
    return 1;
  }
  if (gate.version !== options.version) {
    console.error(`release-gate: the gate passed version ${flat(gate.version ?? "none", 60)}, not ${flat(options.version, 60)}`);
    return 1;
  }
  const reason = normalizeReason(gate.reason);
  if (gate.overridden === true && !reason) {
    console.error("release-gate: the gate says overridden but holds no reason");
    return 1;
  }
  // gate-notes.md beside the gate file; the reason always reaches the notes, even when that file was lost or holds another.
  const notesFile = join(resolve(options.gate, ".."), "gate-notes.md");
  let notes = gate.overridden === true && existsSync(notesFile) ? readFileSync(notesFile, "utf8") : "";
  if (gate.overridden === true && !notes.includes(`Reason: ${reason}`)) notes = `### Released despite a red live tier\n\nReason: ${reason}\n`;
  writeFileSync(options.notesOut, notes);
  console.log(flat(gate.line ?? "passed", 700));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "decide" && rest.length === 0) process.exitCode = runDecide();
  else if (command === "check") process.exitCode = runCheck(rest);
  else {
    console.error("usage: release-gate.mjs decide | check --gate <gate.json> --sha256 <sha> --version <v> --notes-out <file>");
    process.exitCode = 2;
  }
}
