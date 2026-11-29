#!/usr/bin/env node
// The release loop (epic-regression-gate ticket 4.8, docs/release.md "Release loop"): on the owner's "release" the agent
// dispatches a release dry run on main's head; every red regression scenario of that run becomes one trusted `type:bug`
// issue; one fix batch fixes them; the dry run repeats; green dispatches the real release, whose own gate runs again
// before it publishes; 3 red rounds or a flake stop the loop with a report to the owner. Dependency-free.
//
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/release-loop.mjs file-issues --gate <release-gate dir>
//     --out <issues.json> --run-url <url> [--run-id <id>] [--forced none|gateway|ui|live|true|false] [--ledger <ledger.toml>]
//     [--rehearsal true|false] [--writer <login>]
//   node scripts/release-loop.mjs next --round <dir> [--round <dir> ...] [--main <sha>] [--out <decision.json>]
//   GITHUB_TOKEN=... node scripts/release-loop.mjs mark-flaky --decision <decision.json> [--rehearsal true|false]
//
// A scenario is one test of one tier (tier, test file, test name), whatever OpenClaw versions it is red on; its key is a
// hash of the three. Findings (`findingsOf`, from the gate's `gate-input.json`: the gate itself imports nothing of this
// module): a red test (`red`); a live test that passed only after a retry (`flaky`: a flake counts as a bug, owner rule).
// A red that is not a test (T1, a tier with no or a missing result, an `error` result, a result for another tarball, the
// turn cap, a cancelled or skipped tier, a tier job that failed with every result passed, a failure with no test to name)
// is `infra`: no issue, and the loop stops. A row for another tarball or with refused turns, and every row of a cancelled
// or skipped tier, name no scenario at all: their failed tests are not this tarball's complete run. Live tests go by
// name only, never by failure message (it can quote Cursor's answers). A run with `force_red` (a `force_red:` entry in a
// row, or --forced <tier> from the dispatch input) is no finding: all of it becomes one `forced` finding (its `tiers` only the
// tiers whose usable result shows the forced failure, else only the input) that lists the other reds of the run (`also`, never
// filed), never trusted. A forced round is neither green nor red for flake detection.
//
// file-issues (release.yml job `issues`, `issues: write`, GITHUB_TOKEN, a dispatch on main only; first run attempt only:
// a re-run attempt files nothing, since the issue flow trusts only issues from a run's first attempt). Writes
// findings.json beside --out, then per finding, in order:
//   1. a test the regression ledger names for an issue that is open (a known bug, such as #109): one comment on that issue
//      per run, with the run link; no new issue;
//   2. an open issue this script opened for the same scenario (author --writer, its marker on the first line, the scenario
//      key on the second): one comment per run. When the owner stopped it (`status:blocked`, `status:declined`, or, for a
//      release issue, no `source:regression` any more) the item says `ownerStopped` and no fix batch takes it;
//   3. else one new issue: first line `<!-- regression-release run=<id> -->` (the run binding the issue flow trusts,
//      scripts/issue-flow/transitions.mjs REGRESSION_WORKFLOWS), second line the scenario, labels `regression:release`,
//      `source:regression`, `type:bug`, `status:todo`. A test the ledger names for a closed issue is the bug come back: the
//      new issue says so.
//   The forced finding has one issue while it is open: the first forced run opens it (`... forced -->`, labels
//   `regression:release` and `status:todo` only: never trusted, triage looks at it), later forced runs comment on it.
//   --rehearsal makes `[rehearsal]` issues with no labels, the never-trusted marker `... rehearsal -->`, and a Claude Code
//   footer (a local rehearsal of the loop). The run's marker in an issue or comment keeps a repeat from reporting twice.
//   Writes --out (issues.json: what it did per finding; on an API failure also `error`, with everything filed before it)
//   and the step summary. Exit 0 done or nothing to file; 1 no GITHUB_TOKEN with findings, or the API failed; 2 usage.
//
// next: the agent's next step from the rounds of this loop, oldest first. A round dir holds `run.json` (`gh run view <id>
// --json databaseId,url,headSha`), the run's `release-gate` artifact (`gate.json`) and its `release-issues` artifact
// (`findings.json`, `issues.json`). --main is origin/main's head now. Prints the report for the owner and writes --out
// ({action, reason, issues, flakes, report}). Actions: `fix` (build one batch over `issues`, then a new dry run), `rerun`
// (main moved with code changes after a green dry run), `release` (stamp the changelog, then dispatch the real release),
// `done` (the real release's gate passed, so it published: the version and links, and any flake or untested code to
// report), `stop` (report to the owner and wait). `flakes` are scenarios red in one round and green in another on the
// same code; mark-flaky comments on their issues that they are flakes. The loop never sets `live_red_reason`: only the
// owner's explicit "release despite red" does (docs/release.md, "Release gate"). Exit 0 with a decision, 2 usage.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FILE_ERROR, fileErrorFiles as rawFileErrorFiles } from "./regression-rows.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MAX_RED_ROUNDS = 3;
export const MAX_DRY_ROUNDS = 6;
const DEFAULT_API = "https://api.github.com";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 30_000;
export const LABEL = "regression:release";
export const LABELS = Object.freeze([LABEL, "source:regression", "type:bug", "status:todo"]);
export const FORCED_LABELS = Object.freeze([LABEL, "status:todo"]);
/** The GITHUB_TOKEN login in Actions: an issue by anyone else is never this script's. */
const WRITER = "github-actions[bot]";
export const FOOTER = "\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_";
const MODES = Object.freeze({ release: "", forced: " forced", rehearsal: " rehearsal" });
const FIRST_LINE = /^<!-- regression-release run=(\d{1,20})( forced| rehearsal)? -->$/;
const SCENARIO_LINE = /^<!-- regression-scenario tier=(gateway|ui|live|forced) key=([0-9a-f]{16})(?: file=[^\s]+)? -->$/;
export const TIER_IDS = Object.freeze(["gateway", "ui", "live"]);
const TIER_TITLES = Object.freeze({ unit: "T1 unit", gateway: "T2 Gateway", ui: "T3 Control UI", live: "T4 live", forced: "force_red" });
const TIER_DIRS = Object.freeze({ gateway: "test/regression/gateway", ui: "test/regression/ui", live: "test/live" });
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.[cm]?[jt]sx?$/;
/** The name of the scenario for a test file that failed outside its tests (an import, a describe's beforeAll). */
export const OUTSIDE_TESTS = "(failed outside its tests)";
const LINE_MAX = 300;
const NAME_MAX = 240;

class LoopError extends Error {}
class UsageError extends LoopError {}

/** One line of text for Markdown: control characters, backticks and HTML comment marks out, capped. */
export function flat(text, max = LINE_MAX) {
  const line = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/`/g, "'")
    .replace(/<!--/g, "<!- -")
    .replace(/-->/g, "- ->")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
const code = (text, max) => `\`${flat(text, max)}\``;

/** The test files of a result that failed outside their tests (scripts/regression-rows.mjs), one line each. */
export function fileErrorFiles(row) {
  return [...new Set(rawFileErrorFiles(row).map((file) => flat(file, 100)))];
}

export function scenarioKey(tier, file, name) {
  return createHash("sha256").update(`${tier}\n${file}\n${name}`).digest("hex").slice(0, 16);
}

/** The requests a result row answers: its `requests` (regression.yml adds them) and its own `requested`. */
function requestsOf(row) {
  const out = new Set(Array.isArray(row?.requests) ? row.requests.map(String) : []);
  if (typeof row?.requested === "string" && row.requested) out.add(row.requested);
  return out;
}

const KIND_RANK = { forced: 0, flaky: 1, red: 2 };
const FORCED_KEY = scenarioKey("forced", "", "force_red");
const isForcedEntry = (entry) => String(entry).startsWith("force_red:");

/**
 * The scenarios and the non-scenario reds of one release run, from the gate's input (scripts/release-gate.mjs readGateEnv,
 * written as gate-input.json: {sha256, version, tag, dryRun, jobs: {unit, gateway, ui, live}, rows: {gateway, ui, live},
 * expected: {...}}). Returns {tag, version, sha256, dryRun, forced, findings: [{key, tier, file, name, kind, versions}],
 * infra: [{tier, text}]}. The tiers are whatever rows the run has: no OpenClaw version or tier list is assumed beyond the
 * requests the gate got. `forced` (the dispatch input force_red was set) makes the whole run one forced finding.
 */
export function findingsOf(input, verdict = "", { forced = false } = {}) {
  // `forced`: true, or the dispatch input's tier (gateway, ui, live); "none", false, or anything else is not forced.
  const forcedInput = typeof forced === "string" && TIER_IDS.includes(forced) ? forced : "";
  const sha256 = String(input?.sha256 ?? "");
  const scenarios = new Map();
  const infra = [];
  const add = (tier, file, name, kind, version) => {
    const cleanFile = flat(basename(String(file ?? "")), 120);
    const cleanName = flat(name, NAME_MAX);
    const key = kind === "forced" ? FORCED_KEY : scenarioKey(tier, cleanFile, cleanName);
    const entry = scenarios.get(key) ?? (kind === "forced" ? { key, tier: "forced", file: "", name: "force_red", kind, versions: [], tiers: [] } : { key, tier, file: cleanFile, name: cleanName, kind, versions: [] });
    if (KIND_RANK[kind] > KIND_RANK[entry.kind]) entry.kind = kind;
    const v = flat(version || "unknown version", 60);
    if (!entry.versions.includes(v)) entry.versions.push(v);
    if (entry.tiers && !entry.tiers.includes(tier)) entry.tiers.push(tier);
    scenarios.set(key, entry);
  };
  const unit = input?.jobs?.unit ?? "";
  if (unit !== "success") infra.push({ tier: "unit", text: `T1 unit: the prepare job (tag and npm checks, scripts/ci-check.sh, pack) ended ${unit || "without running"}` });
  else if (!/^[0-9a-f]{64}$/.test(sha256)) infra.push({ tier: "unit", text: "T1 unit: no sha256 of the prepared tarball" });
  let sawForced = false;
  for (const tier of TIER_IDS) {
    const title = TIER_TITLES[tier];
    const rows = Array.isArray(input?.rows?.[tier]) ? input.rows[tier] : [];
    const job = input?.jobs?.[tier] ?? "";
    // With a red T1 no tier ran: that one cause is enough.
    if (unit !== "success") continue;
    if (rows.length === 0) {
      infra.push({ tier, text: `${title}: no result (the jobs ended ${job || "without running"})` });
      continue;
    }
    // A cancelled or skipped tier did not run to its end: none of its rows names a scenario.
    const jobEnded = job === "success" || job === "failure";
    if (!jobEnded) infra.push({ tier, text: `${title}: the jobs ended ${job || "without running"}, so its results are not filed` });
    const answered = new Set(rows.flatMap((row) => [...requestsOf(row)]));
    const expected = Array.isArray(input?.expected?.[tier]) ? input.expected[tier] : [];
    for (const request of expected) if (!answered.has(String(request))) infra.push({ tier, text: `${title}: no result for the requested OpenClaw ${flat(request, 40)}` });
    let anyRed = false;
    for (const row of rows) {
      const version = flat(row?.version || "unknown version", 60);
      const failed = Array.isArray(row?.failed) ? row.failed.map(String) : [];
      if (failed.some(isForcedEntry)) sawForced = true;
      if (row?.result !== "passed") anyRed = true;
      const otherTarball = row?.sha256 !== sha256;
      if (otherTarball) infra.push({ tier, text: `${title} on OpenClaw ${version}: tested another tarball (sha256 ${flat(row?.sha256 || "none", 80)}), so its results are not filed` });
      const refused = Number(row?.refusedTurns) > 0;
      if (refused) infra.push({ tier, text: `${title} on OpenClaw ${version}: the turn cap refused ${Number(row.refusedTurns)} turns, so not every test ran and its results are not filed` });
      if (row?.result !== "passed" && row?.result !== "failed") {
        infra.push({ tier, text: `${title} on OpenClaw ${version}: ${flat(row?.result || "no result", 40)} (the tier stopped before its tests ended)` });
        continue;
      }
      // Only this tarball's complete run of the tier names scenarios.
      if (!jobEnded || otherTarball || refused) continue;
      const tests = Array.isArray(row.tests) ? row.tests : [];
      // A live test that passed only after a retry is a flake, which counts as a bug.
      for (const test of tests) if (test?.state === "passed" && Number(test.tries) > 1) add(tier, test.file, test.name, "flaky", version);
      if (row.result === "passed") continue;
      let named = 0;
      for (const entry of failed.filter(isForcedEntry)) {
        add(tier, "", entry, "forced", version);
        named += 1;
      }
      if (tier === "live") {
        // By name only: a live entry of `failed` ends with its failure message.
        for (const test of tests.filter((t) => t?.state === "failed")) {
          add(tier, test.file, test.name, "red", version);
          named += 1;
        }
      } else {
        for (const entry of failed) {
          const test = /^([^\s>]+) > (.+)$/.exec(entry);
          if (test && !FILE_ERROR.test(entry)) {
            add(tier, test[1], test[2], "red", version);
            named += 1;
          }
        }
      }
      for (const file of fileErrorFiles(row)) {
        add(tier, file, OUTSIDE_TESTS, "red", version);
        named += 1;
      }
      if (named === 0) infra.push({ tier, text: `${title} on OpenClaw ${version}: failed with no test to name` });
    }
    // The job failed although every result passed: a step outside the tests (the result upload, a cleanup) failed.
    if (job === "failure" && !anyRed) infra.push({ tier, text: `${title}: the jobs ended failure although every result passed (a step outside the tests failed)` });
  }
  // Red first, then flaky, then forced; otherwise in the order the rows name them.
  let findings = [...scenarios.values()].sort((a, b) => KIND_RANK[b.kind] - KIND_RANK[a.kind]);
  const isForced = forced === true || forcedInput !== "" || sawForced;
  if (isForced && findings.length > 0) {
    // A forced run is no finding: its results exercise the issue path only. Its other reds are listed, never filed.
    // `tiers` and `versions` are only the forced rows' (a usable result with a force_red entry); `input` the dispatch input.
    const one = scenarios.get(FORCED_KEY) ?? { key: FORCED_KEY, tier: "forced", file: "", name: "force_red", kind: "forced", versions: [], tiers: [] };
    const also = findings.filter((f) => f.kind !== "forced").map(({ key, tier, file, name, kind, versions }) => ({ key, tier, file, name, kind, versions }));
    findings = [{ ...one, ...(forcedInput ? { input: forcedInput } : {}), also }];
  }
  return {
    schema: 1,
    tag: String(input?.tag ?? ""),
    version: String(input?.version ?? ""),
    sha256,
    dryRun: input?.dryRun !== false,
    forced: isForced,
    verdict: String(verdict ?? ""),
    findings,
    infra,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// file-issues

const marker = (runId, mode) => `<!-- regression-release run=${runId}${MODES[mode]} -->`;
const scenarioLine = (finding) => `<!-- regression-scenario tier=${finding.tier} key=${finding.key}${FILE_NAME.test(finding.file) ? ` file=${finding.file}` : ""} -->`;
const commentMarker = (runId, key) => `<!-- regression-release run=${runId} scenario=${key} -->`;
const modeOf = (finding, rehearsal) => (rehearsal ? "rehearsal" : finding.kind === "forced" ? "forced" : "release");

/** `{mode, runId, key}` of an issue this script opened (author `writer`, its two marker lines), or null. */
export function ownIssueRef(row, writer = WRITER) {
  if (!row || typeof row.number !== "number" || row.pull_request || String(row.user?.login ?? "").toLowerCase() !== String(writer).toLowerCase()) return null;
  const [first = "", second = ""] = String(row.body ?? "").split("\n", 2).map((line) => line.replace(/\r$/, ""));
  const head = FIRST_LINE.exec(first);
  const scenario = SCENARIO_LINE.exec(second);
  if (!head || !scenario) return null;
  const mode = head[2] === " forced" ? "forced" : head[2] === " rehearsal" ? "rehearsal" : "release";
  return { mode, runId: head[1], key: scenario[2] };
}

/** The repo path of a scenario's test file, when the file name is plain. */
const testPath = (finding) => (FILE_NAME.test(finding.file) && TIER_DIRS[finding.tier] ? `${TIER_DIRS[finding.tier]}/${finding.file}` : finding.file);

/** The ledger entries whose tests name this scenario: same tier, same file, a ledger name inside the scenario's name. */
export function ledgerMatches(bugs, finding) {
  if (finding.kind === "forced") return [];
  return (Array.isArray(bugs) ? bugs : []).filter((bug) =>
    (Array.isArray(bug?.tests) ? bug.tests : []).some((test) => test?.tier === finding.tier && basename(String(test.file ?? "")) === finding.file && String(test.name ?? "") !== "" && finding.name.includes(String(test.name))),
  );
}

function versionsText(finding) {
  return finding.versions.map((v) => code(v, 60)).join(", ");
}

function issueTitle(finding, mode) {
  const prefix = mode === "rehearsal" ? "[rehearsal] " : "";
  if (finding.kind === "forced") {
    const tiers = Array.isArray(finding.tiers) ? finding.tiers : [];
    return tiers.length > 0 ? `${prefix}Release run red on purpose (force_red): ${tierNames(tiers).join(", ")}` : `${prefix}Release run red on purpose (force_red${finding.input ? ` ${flat(finding.input, 20)}` : ""}): no forced result`;
  }
  const what = finding.kind === "flaky" ? "is flaky" : "is red";
  return `${prefix}Release regression: ${TIER_TITLES[finding.tier]} ${flat(finding.name, 140)} ${what} on OpenClaw ${finding.versions.join(", ")}`.slice(0, 250);
}

const scenarioText = (f) => `${TIER_TITLES[f.tier] ?? f.tier} ${code(testPath(f), 200)} > ${code(f.name, NAME_MAX)} (${f.kind}, OpenClaw ${versionsText(f)})`;
const tierNames = (tiers) => tiers.map((t) => TIER_TITLES[t] ?? t);
/** What was forced: the tiers whose usable result carries the force_red failure, else only the dispatch input. */
function forcedWhat(finding) {
  const tiers = Array.isArray(finding.tiers) ? finding.tiers : [];
  if (tiers.length > 0) return `the dispatch input \`force_red\` failed ${tierNames(tiers).map((t) => code(t)).join(", ")} after the tier ran`;
  const input = finding.input ? ` (\`${flat(finding.input, 20)}\`)` : "";
  return `the dispatch input \`force_red\`${input} was set, but no usable result shows the forced failure (the forced tier did not run to its end, or its result is for another tarball)`;
}

/** The other reds of a forced run: listed, never filed (the next dry run without force_red files them). */
function alsoLines(finding) {
  const also = Array.isArray(finding.also) ? finding.also : [];
  if (also.length === 0) return [];
  return ["", "Also red in this run (not filed: a forced run's results are no findings, and the next dry run without `force_red` files them):", "", ...also.map((f) => `- ${scenarioText(f)}`)];
}

function issueBody(finding, ctx, mode, cameBack) {
  const out = [marker(ctx.runId, mode), scenarioLine(finding)];
  if (finding.kind === "forced") {
    out.push(
      `The release run ${ctx.runUrl} was red on purpose: ${forcedWhat(finding)}, to show the gate stops the run before publish. It is no regression finding, so it has no \`source:regression\` and no type, and it goes through triage like any issue. While this issue is open, a later forced run comments here instead of opening another.`,
      "",
      `Run: ${ctx.runUrl}`,
      ...alsoLines(finding),
    );
  } else {
    out.push(
      finding.kind === "flaky"
        ? "The release gate (`.github/workflows/release.yml`) found a flaky regression scenario: it passed only after a retry. A flake counts as a bug (owner rule), and the release loop stops for the owner (docs/release.md, \"Release loop\")."
        : "The release gate (`.github/workflows/release.yml`) found a red regression scenario; nothing was published.",
      "",
      `- Tier: ${TIER_TITLES[finding.tier]} (\`${finding.tier}\`)`,
      `- Test file: ${code(testPath(finding), 200)}`,
      `- Test: ${code(finding.name, NAME_MAX)}`,
      `- ${finding.kind === "flaky" ? "Flaky" : "Red"} on OpenClaw: ${versionsText(finding)}`,
      `- Release tarball: ${code(ctx.version || "?", 60)}${ctx.dryRun ? " (dry run)" : ""}, sha256 ${code(ctx.sha256 || "?", 80)}`,
      `- Run: ${ctx.runUrl}`,
    );
    for (const bug of cameBack) out.push(`- The regression ledger names this test for #${bug.issue} (${code(bug.family, 60)}, closed): that bug came back.`);
    out.push(
      "",
      `A regression finding is fixed at once: \`source:regression\` skips triage and the owner's approval, and the release loop's fix batch takes it (docs/agents/implement.md, "Regression issues"): it reproduces the scenario on \`main\` at the tier above, fixes the plugin through the normal batch pull request with a ledger entry, and hands the issue to the owner (\`status:blocked\`) when it does not reproduce or the fault is in OpenClaw.`,
      "",
      "While this issue is open, a later release run that finds the same scenario red comments here instead of opening another.",
    );
  }
  const text = out.join("\n");
  return mode === "rehearsal" ? `${text}${FOOTER}` : text;
}

function commentBody(finding, ctx, mode, known, stopped = "") {
  const out = [commentMarker(ctx.runId, finding.key)];
  if (finding.kind === "forced") {
    out.push(`Red on purpose again in the release run ${ctx.runUrl}: ${forcedWhat(finding)} (tarball ${code(ctx.version || "?", 60)}, sha256 ${code(ctx.sha256 || "?", 80)}).`, ...alsoLines(finding));
  } else if (known) {
    out.push(
      `The release run ${ctx.runUrl} found ${TIER_TITLES[finding.tier] ?? finding.tier} ${code(testPath(finding), 200)} > ${code(finding.name, NAME_MAX)} ${finding.kind === "flaky" ? "flaky" : "red"} on OpenClaw ${versionsText(finding)}. The regression ledger names this test for this issue, so the release run links it here instead of opening another issue. While it is red, a release needs it fixed, or (live tier only) the owner's explicit "release despite red".`,
    );
  } else {
    out.push(`${finding.kind === "flaky" ? "Flaky" : "Red"} again in the release run ${ctx.runUrl} on OpenClaw ${versionsText(finding)} (tarball ${code(ctx.version || "?", 60)}, sha256 ${code(ctx.sha256 || "?", 80)}).`);
    if (stopped) out.push("", `The owner stopped this issue (${stopped}), so no fix batch takes it: the release loop stops for the owner.`);
  }
  const text = out.join("\n");
  return mode === "rehearsal" ? `${text}${FOOTER}` : text;
}

const labelNames = (row) => new Set((Array.isArray(row?.labels) ? row.labels : []).map((label) => (typeof label === "string" ? label : label?.name)));
const OWNER_STOPS = Object.freeze(["status:blocked", "status:declined"]);

/** The statuses of an issue on the owner's approved path (approved, then built): it is fixable without `source:regression`. */
const APPROVED_PATH = Object.freeze(["status:approved", "status:in-progress", "status:in-review"]);

/**
 * Why the owner stopped one of this script's issues ("" when not): a stopping status, or a release issue without
 * `source:regression` that is not on the approved path (the owner approved it since: the normal path builds it).
 */
export function ownerStopped(row, mode) {
  const names = labelNames(row);
  const status = OWNER_STOPS.find((name) => names.has(name));
  if (status) return status;
  if (mode === "release" && !names.has("source:regression") && !APPROVED_PATH.some((name) => names.has(name))) return "no source:regression";
  return "";
}

function client(api, token) {
  return async (method, path, body) => {
    let response;
    try {
      response = await fetch(`${api}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "release-loop",
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new LoopError(`${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) throw new LoopError(`${method} ${path}: GitHub answered ${response.status}`);
    return response.json().catch(() => null);
  };
}

async function all(request, path) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await request("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE_SIZE}&page=${page}`);
    if (!Array.isArray(batch)) throw new LoopError(`GET ${path}: GitHub answered with no list`);
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
  throw new LoopError(`GET ${path}: more than ${MAX_PAGES * PAGE_SIZE} rows`);
}

/** GitHub drops labels silently for a token that may not set them; add them again so the next run finds the issue. */
async function ensureLabels(request, base, issue, wanted) {
  const names = labelNames(issue);
  const missing = wanted.filter((name) => !names.has(name));
  if (missing.length > 0) await request("POST", `${base}/${issue.number}/labels`, { labels: missing });
}

/**
 * Files the findings of one release run (see the header). `findings` is findings.json; `bugs` the ledger; `request` a
 * GitHub REST client. Returns issues.json: {runId, runUrl, rehearsal, items: [{key, tier, file, name, kind, versions,
 * action: opened|commented|linked, issue, existing?, cameBack?, ownerStopped?}], infra, error?}. It never throws for the
 * API: on a failure `error` says what failed, and `items` holds everything opened or commented on before it.
 */
export async function fileIssues({ findings, bugs, request, repo, runId, runUrl, rehearsal = false, writer = WRITER }) {
  const base = `/repos/${repo}/issues`;
  const list = Array.isArray(findings?.findings) ? findings.findings : [];
  const ctx = { runId, runUrl, version: findings?.version ?? "", sha256: findings?.sha256 ?? "", dryRun: findings?.dryRun !== false };
  const items = [];
  const out = { runId, runUrl, rehearsal, items, infra: Array.isArray(findings?.infra) ? findings.infra : [] };
  if (list.length === 0) return out;
  try {
    await fileAll({ list, bugs, request, base, runId, ctx, rehearsal, writer, items });
  } catch (error) {
    out.error = flat(error instanceof Error ? error.message : String(error), 500);
  }
  return out;
}

async function fileAll({ list, bugs, request, base, runId, ctx, rehearsal, writer, items }) {
  // This script's open issues, by mode and scenario key (the lowest number first), and this run's own (a repeat).
  const openRows = rehearsal
    ? await request("GET", `${base}?state=open&sort=created&direction=desc&per_page=${PAGE_SIZE}&page=1`)
    : await all(request, `${base}?state=open&labels=${encodeURIComponent(LABEL)}`);
  if (!Array.isArray(openRows)) throw new LoopError(`GET ${base}: GitHub answered with no list`);
  const recent = await request("GET", `${base}?state=all&sort=created&direction=desc&per_page=${PAGE_SIZE}&page=1`);
  if (!Array.isArray(recent)) throw new LoopError(`GET ${base}: GitHub answered with no list`);
  const own = new Map();
  for (const row of [...openRows].sort((a, b) => a.number - b.number)) {
    const ref = ownIssueRef(row, writer);
    if (ref && row.state !== "closed" && !own.has(`${ref.mode}:${ref.key}`)) own.set(`${ref.mode}:${ref.key}`, row);
  }
  const thisRun = new Map();
  for (const row of recent) {
    const ref = ownIssueRef(row, writer);
    if (ref && ref.runId === String(runId)) thisRun.set(`${ref.mode}:${ref.key}`, row);
  }
  const issueState = new Map();
  const readIssue = async (number) => {
    if (!issueState.has(number)) issueState.set(number, await request("GET", `${base}/${number}`));
    return issueState.get(number);
  };
  const commentOnce = async (number, finding, mode, known, stopped = "") => {
    const seen = (await all(request, `${base}/${number}/comments`)).some((row) => String(row?.body ?? "").includes(commentMarker(runId, finding.key)));
    if (!seen) await request("POST", `${base}/${number}/comments`, { body: commentBody(finding, ctx, mode, known, stopped) });
    return seen;
  };

  for (const finding of list) {
    const mode = modeOf(finding, rehearsal);
    const item = { key: finding.key, tier: finding.tier, file: finding.file, name: finding.name, kind: finding.kind, versions: finding.versions };
    const matches = ledgerMatches(bugs, finding);
    const open = [];
    const closed = [];
    for (const bug of [...matches].sort((a, b) => a.issue - b.issue)) {
      const row = await readIssue(bug.issue);
      if (row && !row.pull_request && row.state === "open") open.push(bug);
      else if (row && !row.pull_request) closed.push(bug);
    }
    if (open.length > 0) {
      const seen = await commentOnce(open[0].issue, finding, mode, true);
      items.push({ ...item, action: "linked", issue: open[0].issue, ...(seen ? { existing: true } : {}) });
      continue;
    }
    // A repeat for this run: it opened the issue already (maybe it lost its label since, so it is not in the open list).
    const already = thisRun.get(`${mode}:${finding.key}`);
    if (already) {
      if (already.state === "open" && mode !== "rehearsal") await ensureLabels(request, base, already, [LABEL]);
      const stopped = already.state === "open" ? ownerStopped(already, mode) : "";
      items.push({ ...item, action: "opened", issue: already.number, existing: true, ...(stopped ? { ownerStopped: stopped } : {}) });
      continue;
    }
    const mine = own.get(`${mode}:${finding.key}`);
    if (mine) {
      // The owner's stop holds: the run reports here, and no new issue (and no fix batch) goes around it.
      const stopped = ownerStopped(mine, mode);
      const seen = await commentOnce(mine.number, finding, mode, false, stopped);
      items.push({ ...item, action: "commented", issue: mine.number, ...(seen ? { existing: true } : {}), ...(stopped ? { ownerStopped: stopped } : {}) });
      continue;
    }
    const labels = mode === "rehearsal" ? [] : mode === "forced" ? [...FORCED_LABELS] : [...LABELS];
    const created = await request("POST", base, { title: issueTitle(finding, mode), body: issueBody(finding, ctx, mode, closed), labels });
    if (!created || typeof created.number !== "number") throw new LoopError(`POST ${base}: GitHub answered with no issue`);
    // Recorded before the labels: an API failure after this point still reports the issue it opened.
    items.push({ ...item, action: "opened", issue: created.number, ...(closed.length > 0 ? { cameBack: closed.map((bug) => bug.issue) } : {}) });
    own.set(`${mode}:${finding.key}`, created);
    if (labels.length > 0) await ensureLabels(request, base, created, labels);
  }
}

function issuesSummary(result) {
  const out = ["## Release loop: issues", ""];
  if (result.refused) out.push(flat(result.refused, 500));
  else if (result.items.length === 0 && !result.error) out.push("No regression scenario to file.");
  for (const item of result.items) {
    const verb = item.action === "linked" ? "linked to the known open issue" : item.action === "commented" ? "commented on" : "opened";
    const stopped = item.ownerStopped ? ` (the owner stopped it: ${flat(item.ownerStopped, 60)})` : "";
    out.push(`- ${TIER_TITLES[item.tier] ?? item.tier} ${code(item.name, NAME_MAX)} (${item.kind}, OpenClaw ${item.versions.map((v) => code(v, 60)).join(", ")}): ${verb} #${item.issue}${item.existing ? " (already reported by this run)" : ""}${stopped}`);
  }
  if (result.error) out.push("", `The GitHub API failed, so not every finding is filed: ${flat(result.error, 500)}`);
  if (result.infra.length > 0) {
    out.push("", "Not a scenario (no issue; the release loop stops):", "");
    for (const entry of result.infra) out.push(`- ${flat(entry.text)}`);
  }
  return `${out.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// next

/** Whether two commits hold the same code: equal, or only CHANGELOG.md differs (`git diff --name-only`). */
export function gitSameCode(a, b, cwd = process.cwd()) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const changed = execFileSync("git", ["diff", "--name-only", a, b], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean);
    return changed.every((file) => file === "CHANGELOG.md");
  } catch {
    return false;
  }
}

const readJson = (file) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
};

/** One round from its dir: run.json, gate.json, findings.json, issues.json (any may be missing). */
export function readRound(dir) {
  return { dir, run: readJson(join(dir, "run.json")), gate: readJson(join(dir, "gate.json")), findings: readJson(join(dir, "findings.json")), issues: readJson(join(dir, "issues.json")) };
}

const PACKAGE = "openclaw-all-cli";
const shortSha = (sha) => (typeof sha === "string" && sha ? sha.slice(0, 12) : "?");
const redScenarios = (round) => (Array.isArray(round.findings?.findings) ? round.findings.findings.filter((f) => f.kind === "red") : []);
const infraTiers = (round) => new Set((Array.isArray(round.findings?.infra) ? round.findings.infra : []).map((entry) => entry.tier));
const kindOf = (round) => (round.gate?.dryRun === false ? "real" : "dry");
const isRed = (round) => round.gate?.verdict !== "pass";
const where = (round) => round.run?.url ?? round.dir ?? "?";
const itemsOf = (round) => (Array.isArray(round.issues?.items) ? round.issues.items : []);
const issueOf = (round, key) => itemsOf(round).find((item) => item.key === key)?.issue;

/**
 * Scenarios red in one of two rounds on the same code and not red in the other, where the other ran that tier to the end
 * (no infra red in it, and its gate decided; neither is a forced round): flakes, each `{finding, red, green}` with the round
 * it was red and green in.
 */
function crossFlakes(a, b) {
  if (!a.findings || !b.findings || !a.gate || !b.gate) return [];
  // A forced round is no green: its reds are folded into the forced finding, so a real red there would look "green".
  if (a.findings.forced === true || b.findings.forced === true) return [];
  if (infraTiers(a).has("unit") || infraTiers(b).has("unit")) return [];
  const out = [];
  for (const [one, other] of [
    [a, b],
    [b, a],
  ]) {
    const otherKeys = new Set(redScenarios(other).map((f) => f.key));
    for (const finding of redScenarios(one)) if (!otherKeys.has(finding.key) && !infraTiers(other).has(finding.tier) && !out.some((f) => f.finding.key === finding.key)) out.push({ finding, red: one, green: other });
  }
  return out;
}

const flakeName = (f) => `${TIER_TITLES[f.tier] ?? f.tier} ${code(f.name, 120)}`;

/** The publish job's conclusion from run.json `jobs` (`gh run view --json ...,jobs`), or "" when run.json names none. */
function publishConclusion(round) {
  const jobs = Array.isArray(round.run?.jobs) ? round.run.jobs : [];
  const job = jobs.find((entry) => String(entry?.name ?? "") === "publish");
  if (!job) return "";
  return String(job.conclusion || job.status || "unknown");
}

/** What the real release published, from its gate file and run link: the version, the tag, the release and npm links. */
function publishedText(round, what) {
  const tag = flat(round.gate?.tag ?? "", 80);
  const version = flat(round.gate?.version ?? "", 80);
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+/.exec(String(round.run?.url ?? ""))?.[1] ?? "";
  const links = [];
  if (repo && tag) links.push(`https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`);
  if (/^[0-9A-Za-z.+-]+$/.test(version)) links.push(`https://www.npmjs.com/package/${PACKAGE}/v/${version}`);
  return `the real release's gate passed in ${where(round)}, so ${what}: ${PACKAGE} ${version || "?"} (tag ${tag || "?"})${links.length > 0 ? `, ${links.join(", ")}` : ""}`;
}

/**
 * The next step of the loop (see the header). `rounds` oldest first, each {run, gate, findings, issues}. `mainSha` is
 * origin/main's head now; `sameCode(a, b)` says whether two commits hold the same code. Returns {action, reason, issues,
 * flakes, report}; `flakes` are the scenarios red in one round and green in another on the same code, with their issue.
 */
export function nextStep(rounds, { mainSha = "", sameCode = (a, b) => a === b, maxRedRounds = MAX_RED_ROUNDS, maxDryRounds = MAX_DRY_ROUNDS } = {}) {
  if (!Array.isArray(rounds) || rounds.length === 0) throw new UsageError("next needs at least one --round");
  const latest = rounds[rounds.length - 1];
  const dry = rounds.filter((round) => kindOf(round) === "dry");
  const redDry = dry.filter(isRed);
  const url = where(latest);
  const headSha = latest.run?.headSha ?? "";

  // Flakes: a live test that passed only after a retry in this round, or a scenario red and green on the same code.
  const retried = latest.findings && Array.isArray(latest.findings.findings) ? latest.findings.findings.filter((f) => f.kind === "flaky") : [];
  const cross = [];
  for (const earlier of rounds.slice(0, -1)) {
    if (!sameCode(earlier.run?.headSha ?? "", headSha)) continue;
    for (const { finding, red, green } of crossFlakes(earlier, latest)) {
      if (retried.some((f) => f.key === finding.key) || cross.some((f) => f.key === finding.key)) continue;
      const issue = issueOf(red, finding.key);
      cross.push({ key: finding.key, tier: finding.tier, file: finding.file, name: finding.name, versions: finding.versions, ...(typeof issue === "number" ? { issue } : {}), redIn: where(red), greenIn: where(green) });
    }
  }
  const flakeNames = [...retried, ...cross].map(flakeName).join("; ");
  const flakeIssues = [...new Set([...retried.map((f) => issueOf(latest, f.key)), ...cross.map((f) => f.issue)].filter((n) => typeof n === "number"))].sort((a, b) => a - b);
  const markHint = cross.length > 0 ? "; mark the flakes' issues first: node scripts/release-loop.mjs mark-flaky --decision <decision.json>" : "";
  const decision = (action, reason, issues = []) => ({ action, reason, issues, flakes: cross, report: report(rounds, action, reason, issues, cross) });

  if (!latest.gate) return decision("stop", `${url} has no gate.json, so next cannot tell whether its gate passed or, for a real release, whether it published: check the run's gate and publish jobs`);
  const flaky = retried.length + cross.length > 0;
  // What went wrong with the issues job, if anything: on a real round it is reported beside the publish result.
  const filedBefore = () => [...new Set(itemsOf(latest).map((item) => `#${item.issue}`))].join(", ") || "none";
  const issuesProblem = !latest.findings
    ? `the run ${url} has no findings.json (the issues job did not run, or failed before it wrote it)`
    : latest.issues?.refused
      ? flat(latest.issues.refused, 500)
      : latest.issues?.error
        ? `the issues job of ${url} failed, so not every finding is filed: ${flat(latest.issues.error, 300)} (filed before the failure: ${filedBefore()})`
        : "";

  if (kindOf(latest) === "real") {
    // First what was published: that never depends on the issues job.
    const publish = publishConclusion(latest);
    // The real release must have run the code a green dry run of this loop tested (only CHANGELOG.md may differ).
    const lastGreen = rounds
      .slice(0, -1)
      .filter((round) => kindOf(round) === "dry" && round.gate && !isRed(round))
      .at(-1);
    const untested = lastGreen
      ? sameCode(lastGreen.run?.headSha ?? "", headSha)
        ? ""
        : `the release ran code the dry run never tested: ${shortSha(headSha)} differs in code from the green dry run on ${shortSha(lastGreen.run?.headSha)}`
      : `the release ran code the dry run never tested: no green dry run of this loop came before it on ${shortSha(headSha)}`;
    const extras = [];
    if (flaky) extras.push(isRed(latest) ? `a flake: ${flakeNames} (a flake counts as a bug; it is filed, and the loop stops for the owner)` : `a flake, filed as a bug for the owner: ${flakeNames}`);
    if (untested) extras.push(untested);
    if (issuesProblem) extras.push(`and its findings are not all filed: ${issuesProblem}`);
    const reason = (head) => `${[head, ...extras].join("; ")}${markHint}`;
    if (!isRed(latest)) {
      if (publish === "success") return decision("done", reason(publishedText(latest, "it published")), flakeIssues);
      if (publish === "") return decision("done", reason(publishedText(latest, "its publish job ran (run.json names no publish job, so next cannot tell whether it succeeded: check it before reporting)")), flakeIssues);
      return decision("stop", reason(publishedText(latest, `but its publish job ended ${flat(publish, 30)}, so next cannot tell what reached npm, the GitHub release and ClawHub: check that job before reporting`)), flakeIssues);
    }
    return decision("stop", reason(`the real release's gate was red in ${url}: publish runs only on the gate's pass, so nothing was published`), flaky ? flakeIssues : fixable(latest));
  }

  if (issuesProblem) return decision("stop", issuesProblem, latest.issues?.error ? fixable(latest) : []);

  if (!isRed(latest) && !flaky) {
    if (mainSha && !sameCode(headSha, mainSha)) {
      if (dry.length >= maxDryRounds) return decision("stop", `main moved with code changes after the green dry run, and the loop already ran ${dry.length} dry runs`);
      return decision("rerun", `main moved with code changes after the green dry run on ${shortSha(headSha)} (main is ${shortSha(mainSha)}): the real release must test the code the dry run tested`);
    }
    return decision("release", `the dry run ${url} is green on ${shortSha(headSha)}: stamp the changelog (a pull request that changes only CHANGELOG.md), then dispatch the real release on main's head`);
  }
  if (flaky) return decision("stop", `a flake: ${flakeNames} (a flake counts as a bug; it is filed, and the loop stops for the owner)${markHint}`, flakeIssues);
  if (redDry.length >= maxRedRounds) return decision("stop", `${redDry.length} red rounds: the loop stops after ${maxRedRounds}`, fixable(latest));
  const infra = Array.isArray(latest.findings.infra) ? latest.findings.infra : [];
  if (infra.length > 0) return decision("stop", `the gate is red for a reason that is not a test: ${infra.map((entry) => flat(entry.text, 200)).join("; ")}`);
  if (dry.length >= maxDryRounds) return decision("stop", `the loop already ran ${dry.length} dry runs`);
  const reds = latest.findings.findings;
  if (!latest.issues) return decision("stop", `the issues job of ${url} wrote no issues.json, so its red scenarios are not filed`);
  const missing = reds.filter((f) => !itemsOf(latest).some((item) => item.key === f.key));
  if (missing.length > 0) return decision("stop", `red scenarios without an issue: ${missing.map((f) => code(f.name, 120)).join("; ")}`);
  const issues = fixable(latest);
  if (issues.length === 0) {
    const items = itemsOf(latest);
    const linked = items.filter((item) => item.action === "linked");
    const stopped = items.filter((item) => item.ownerStopped);
    const forced = reds.some((f) => f.kind === "forced");
    const liveOnly = reds.every((f) => f.tier === "live");
    const parts = [];
    if (linked.length > 0) parts.push(`the red is only known open issues (${[...new Set(linked.map((item) => `#${item.issue}`))].join(", ")}), which this loop cannot fix`);
    if (stopped.length > 0) parts.push(`the owner stopped ${[...new Set(stopped.map((item) => `#${item.issue} (${flat(item.ownerStopped, 60)})`))].join(", ")}, so no fix batch takes it: the owner decides`);
    if (forced) parts.push("the run was red on purpose (force_red)");
    if (liveOnly && linked.length > 0) parts.push(`only the live tier is red: the owner decides, for example "release despite red" with a reason`);
    return decision("stop", parts.join("; ") || "nothing for the loop to fix", stopped.map((item) => item.issue).filter((n, i, all) => all.indexOf(n) === i));
  }
  return decision("fix", `round ${redDry.length} of ${maxRedRounds} is red: build one fix batch over ${issues.map((n) => `#${n}`).join(", ")}, wait for its merge, then dispatch the next dry run`, issues);
}

/** The issues a fix batch takes: this script's own issues (opened or commented) for red scenarios that the owner did not stop. */
function fixable(round) {
  return [...new Set(itemsOf(round).filter((item) => (item.action === "opened" || item.action === "commented") && item.kind === "red" && !item.ownerStopped).map((item) => item.issue))].sort((a, b) => a - b);
}

function report(rounds, action, reason, issues, cross = []) {
  const heads = { fix: "fix batch", rerun: "dry run again", release: "real release", done: "released", stop: "stopped, for the owner" };
  const out = [`## Release loop: ${heads[action] ?? action}`, "", `${flat(reason, 2000)}.`, "", "| Round | Run | Commit | Kind | Gate | Findings | Issues |", "| --- | --- | --- | --- | --- | --- | --- |"];
  rounds.forEach((round, index) => {
    const reds = Array.isArray(round.findings?.findings) ? round.findings.findings : [];
    const verdict = round.gate ? (round.gate.verdict === "pass" ? (round.gate.overridden ? "passed (override)" : "passed") : "red") : "no gate";
    const issueText = itemsOf(round).map((item) => `#${item.issue} ${item.action}${item.ownerStopped ? " (owner stopped)" : ""}`).join(", ") || "-";
    out.push(`| ${index + 1} | ${where(round)} | \`${shortSha(round.run?.headSha)}\` | ${kindOf(round)} | ${verdict} | ${reds.length} | ${issueText} |`);
  });
  const latest = rounds[rounds.length - 1];
  const findings = Array.isArray(latest.findings?.findings) ? latest.findings.findings : [];
  if (findings.length > 0) {
    out.push("", "Last round:", "");
    for (const f of findings) {
      const item = itemsOf(latest).find((entry) => entry.key === f.key);
      out.push(`- ${TIER_TITLES[f.tier] ?? f.tier} ${code(f.name, NAME_MAX)} (${f.kind}, OpenClaw ${f.versions.map((v) => code(v, 60)).join(", ")}): ${item ? `${item.action} #${item.issue}` : "no issue"}`);
      for (const other of Array.isArray(f.also) ? f.also : []) out.push(`  - also red, not filed: ${TIER_TITLES[other.tier] ?? other.tier} ${code(other.name, NAME_MAX)} (${other.kind})`);
    }
  }
  if (cross.length > 0) {
    out.push("", "Flakes (red and green on the same code):", "");
    for (const f of cross) out.push(`- ${flakeName(f)}: red in ${f.redIn}, green in ${f.greenIn}${typeof f.issue === "number" ? `, #${f.issue}` : ", no issue"}`);
  }
  const infra = Array.isArray(latest.findings?.infra) ? latest.findings.infra : [];
  if (infra.length > 0) {
    out.push("", "Not a scenario:", "");
    for (const entry of infra) out.push(`- ${flat(entry.text)}`);
  }
  if (issues.length > 0) out.push("", `Issues: ${issues.map((n) => `#${n}`).join(", ")}`);
  return `${out.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// mark-flaky

const flakyMarker = (key) => `<!-- regression-release flaky=${key} -->`;

/**
 * Marks each cross-round flake of a decision (`next`'s `flakes`) on its issue: one comment, once, saying it is a flake (red
 * in one run, green in another on the same code). A flake counts as a bug: the issue stays open as one. Returns {items:
 * [{issue, key, existing?}], error?}; never throws for the API.
 */
export async function markFlaky({ flakes, request, repo, rehearsal = false }) {
  const base = `/repos/${repo}/issues`;
  const items = [];
  const out = { items };
  try {
    for (const f of Array.isArray(flakes) ? flakes : []) {
      if (typeof f?.issue !== "number" || !/^[0-9a-f]{16}$/.test(String(f.key ?? ""))) continue;
      const seen = (await all(request, `${base}/${f.issue}/comments`)).some((row) => String(row?.body ?? "").includes(flakyMarker(f.key)));
      if (!seen) {
        const text = [
          flakyMarker(f.key),
          `This scenario is a **flake**: ${TIER_TITLES[f.tier] ?? flat(f.tier, 20)} ${code(f.name, NAME_MAX)} was red in ${flat(f.redIn, 300)} and green in ${flat(f.greenIn, 300)} on the same code (only \`CHANGELOG.md\` may differ). A flake counts as a bug (owner rule): this issue stays open as one, its fix makes the scenario pass every time (docs/agents/implement.md, "Regression issues": reproduce it within up to 3 runs), and the release loop stops for the owner.`,
        ].join("\n");
        await request("POST", `${base}/${f.issue}/comments`, { body: rehearsal ? `${text}${FOOTER}` : text });
      }
      items.push({ issue: f.issue, key: f.key, ...(seen ? { existing: true } : {}) });
    }
  } catch (error) {
    out.error = flat(error instanceof Error ? error.message : String(error), 500);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI

function options(argv, names, repeat = []) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = Object.hasOwn(names, argv[i]) ? names[argv[i]] : undefined;
    if (!name || argv[i + 1] === undefined) throw new UsageError(`unknown or incomplete argument ${JSON.stringify(argv[i])}`);
    if (repeat.includes(name)) (out[name] ??= []).push(argv[i + 1]);
    else out[name] = argv[i + 1];
  }
  return out;
}

/** owner/repo from package.json `repository.url`; empty when it names no GitHub repository. */
function packageRepo() {
  try {
    const url = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).repository?.url ?? "";
    return /github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1] ?? "";
  } catch {
    return "";
  }
}

const write = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const boolOption = (value, name) => {
  if (value !== undefined && value !== "true" && value !== "false") throw new UsageError(`${name} must be true or false`);
  return value === "true";
};

/** The GitHub REST client from the environment (GITHUB_TOKEN, GITHUB_REPOSITORY or package.json, GITHUB_API_URL). */
function githubFromEnv(env, what) {
  const token = String(env.GITHUB_TOKEN ?? "").trim();
  if (!token) throw new LoopError(`there are ${what} but GITHUB_TOKEN is not set`);
  const repo = String(env.GITHUB_REPOSITORY ?? "").trim() || packageRepo();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new LoopError("GITHUB_REPOSITORY must be owner/repo");
  const api = (String(env.GITHUB_API_URL ?? "").trim() || DEFAULT_API).replace(/\/+$/, "");
  return { repo, request: client(api, token) };
}

async function runFileIssues(argv, env) {
  const o = options(argv, { "--gate": "gate", "--out": "out", "--run-url": "runUrl", "--run-id": "runId", "--forced": "forced", "--ledger": "ledger", "--rehearsal": "rehearsal", "--writer": "writer" });
  if (!o.gate || !o.out) throw new UsageError("file-issues needs --gate <release-gate dir> and --out <issues.json>");
  const rehearsal = boolOption(o.rehearsal, "--rehearsal");
  if (o.forced !== undefined && !["none", "true", "false", ...TIER_IDS].includes(o.forced)) throw new UsageError("--forced must be the force_red input (none, gateway, ui, live) or true/false");
  const forced = o.forced === "true" ? true : TIER_IDS.includes(o.forced) ? o.forced : false;
  const runId = String(o.runId ?? env.GITHUB_RUN_ID ?? "").trim();
  if (!/^\d{1,20}$/.test(runId)) throw new UsageError("--run-id (or GITHUB_RUN_ID) must be a run id");
  const runUrl = flat(o.runUrl ?? "");
  if (!/^https?:\/\/\S+$/.test(runUrl)) throw new UsageError("--run-url must be the run's URL");
  mkdirSync(dirname(resolve(o.out)), { recursive: true });
  const findingsFile = join(dirname(resolve(o.out)), "findings.json");
  const input = readJson(join(o.gate, "gate-input.json"));
  const gate = readJson(join(o.gate, "gate.json"));
  if (!input || !gate) {
    // The gate did not run to the end. Nothing to file; the loop reads that from the missing findings.
    write(o.out, { runId, runUrl, rehearsal, items: [], infra: [{ tier: "unit", text: "no gate-input.json or gate.json: the gate did not decide" }] });
    console.log("release-loop: the gate wrote no gate-input.json or gate.json: nothing to file");
    return 0;
  }
  const findings = findingsOf(input, gate.verdict, { forced });
  write(findingsFile, findings);
  const summaryOut = (result) => {
    const summary = issuesSummary(result);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
    process.stdout.write(summary);
  };
  // The issue flow trusts an issue only inside its run's first attempt (scripts/issue-flow/transitions.mjs
  // regressionRunVerdict): a re-run attempt files nothing, and the loop stops on it. Dispatch a new run instead.
  const attempt = Number(String(env.GITHUB_RUN_ATTEMPT ?? "1").trim() || "1");
  if (!Number.isInteger(attempt) || attempt > 1) {
    const result = { runId, runUrl, rehearsal, items: [], infra: findings.infra, refused: `run attempt ${flat(env.GITHUB_RUN_ATTEMPT, 20)} of ${runUrl}: a re-run files no issues (the issue flow trusts only a run's first attempt); dispatch a new dry run instead` };
    write(o.out, result);
    summaryOut(result);
    return 0;
  }
  if (findings.findings.length === 0) {
    const result = { runId, runUrl, rehearsal, items: [], infra: findings.infra };
    write(o.out, result);
    summaryOut(result);
    return 0;
  }
  const { repo, request } = githubFromEnv(env, "findings to file");
  const { loadLedger, LEDGER_PATH } = await import("../test/regression/ledger.ts");
  const bugs = loadLedger(o.ledger ?? LEDGER_PATH);
  const result = await fileIssues({ findings, bugs, request, repo, runId, runUrl, rehearsal, writer: o.writer || WRITER });
  // Written in every case: on an API failure it holds the error and everything filed before it.
  write(o.out, result);
  summaryOut(result);
  if (result.error) {
    console.error(`release-loop: ${result.error}`);
    return 1;
  }
  return 0;
}

function runNext(argv) {
  const o = options(argv, { "--round": "rounds", "--main": "main", "--out": "out" }, ["rounds"]);
  if (!o.rounds || o.rounds.length === 0) throw new UsageError("next needs at least one --round <dir>");
  const rounds = o.rounds.map((dir) => readRound(dir));
  const result = nextStep(rounds, { mainSha: o.main ?? "", sameCode: (a, b) => gitSameCode(a, b) });
  if (o.out) {
    mkdirSync(dirname(resolve(o.out)), { recursive: true });
    write(o.out, result);
  }
  process.stdout.write(result.report);
  console.log(`\nrelease loop: ${result.action}`);
  return 0;
}

async function runMarkFlaky(argv, env) {
  const o = options(argv, { "--decision": "decision", "--rehearsal": "rehearsal" });
  if (!o.decision) throw new UsageError("mark-flaky needs --decision <decision.json>");
  const rehearsal = boolOption(o.rehearsal, "--rehearsal");
  const decision = readJson(o.decision);
  if (!decision || typeof decision !== "object") throw new UsageError(`${o.decision} is no decision of next`);
  const flakes = (Array.isArray(decision.flakes) ? decision.flakes : []).filter((f) => typeof f?.issue === "number");
  if (flakes.length === 0) {
    console.log("release-loop: no flake with an issue to mark");
    return 0;
  }
  const { repo, request } = githubFromEnv(env, "flakes to mark");
  const result = await markFlaky({ flakes, request, repo, rehearsal });
  for (const item of result.items) console.log(`release-loop: #${item.issue} ${item.existing ? "was marked as a flake already" : "marked as a flake"}`);
  if (result.error) {
    console.error(`release-loop: ${result.error}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "file-issues") process.exitCode = await runFileIssues(rest, process.env);
    else if (command === "next") process.exitCode = runNext(rest);
    else if (command === "mark-flaky") process.exitCode = await runMarkFlaky(rest, process.env);
    else throw new UsageError("usage: release-loop.mjs file-issues --gate <dir> --out <file> --run-url <url> [--run-id <id>] [--forced none|gateway|ui|live|true|false] [--ledger <file>] [--rehearsal true|false] [--writer <login>] | next --round <dir>... [--main <sha>] [--out <file>] | mark-flaky --decision <file> [--rehearsal true|false]");
  } catch (error) {
    console.error(`release-loop: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
