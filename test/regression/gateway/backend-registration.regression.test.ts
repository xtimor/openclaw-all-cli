import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { OWN_MODEL_PROVIDER_FROM, namesOwnModelProvider } from "../../../src/core/backend.ts";
import { openclaw, replyLines, waitFor } from "../../live/harness.ts";
import {
  REGRESSION_TIMEOUT_MS,
  describeRegression,
  gatewayAgentTurn,
  gatewayLog,
  listingPids,
  refreshedCursorRows,
  runOutput,
  shortId,
  useRegressionGateway,
} from "../harness.ts";

/** The isolated OpenClaw's `dist` (scripts/regression.sh sets SPIKE_DIR). */
const hostDist = () => join(process.env.SPIKE_DIR ?? "", "openclaw", "node_modules", "openclaw", "dist");

/** The host's own warning text for a CLI backend without `modelProvider`; a host whose code lacks it has no such check. */
const MISSING_MODEL_PROVIDER = "is missing modelProvider; provider-to-runtime binding will be skipped";

/** Whether this OpenClaw has the missing-modelProvider check at all (2026.10.3 has none), read from its own code. */
function hostWarnsMissingModelProvider(): boolean {
  const dist = hostDist();
  return readdirSync(dist).some((entry) => /\.(m?js)$/.test(entry) && readFileSync(join(dist, entry), "utf8").includes(MISSING_MODEL_PROVIDER));
}

/** The plugin the tier installed into the isolated state from the packed .tgz (a `--tgz` run's own): what the Gateway loads. */
const installedPluginEntry = () => join(process.env.SPIKE_DIR ?? "", "state", "extensions", "openclaw-all-cli", "dist", "plugin.js");

type RegisteredBackend = { id?: string; modelProvider?: string };

/**
 * The CLI backend the installed plugin registers on this host: its packed `dist/plugin.js` (not `src/`), registered
 * against a minimal plugin API whose runtime version is this OpenClaw's. A `setup-only` load registers the backend and
 * nothing else (no sweep, no reap, no live pool). `modelProvider` depends on the host version only, not on the config.
 */
async function installedBackend(hostVersion: string): Promise<RegisteredBackend> {
  const { default: entry } = (await import(pathToFileURL(installedPluginEntry()).href)) as { default: { register: (api: unknown) => void } };
  const backends: RegisteredBackend[] = [];
  const quiet = () => {};
  entry.register({
    registrationMode: "setup-only",
    pluginConfig: {},
    config: {},
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    runtime: { version: hostVersion },
    registerCliBackend: (backend: RegisteredBackend) => backends.push(backend),
    registerProvider: quiet,
    registerService: quiet,
  });
  expect(backends.map((backend) => backend.id), `the installed plugin ${installedPluginEntry()} registers one cursor-cli backend`).toEqual(["cursor-cli"]);
  return backends[0]!;
}

/**
 * Whether this OpenClaw's model picker (the `openclaw configure` wizard's provider filter) shows `cursor-cli` with the
 * given backend registered: the host's own `createModelPickerVisibleProviderPredicate`, run against the isolated host's
 * code (test/fixtures/host-code.ts, the host-contract tests' loader, which reads OPENCLAW_ALL_CLI_HOST_DIST when it loads).
 */
async function pickerShowsCursorCli(backend: RegisteredBackend): Promise<boolean> {
  const before = process.env.OPENCLAW_ALL_CLI_HOST_DIST;
  process.env.OPENCLAW_ALL_CLI_HOST_DIST = hostDist();
  let hostExport: (typeof import("../../fixtures/host-code.ts"))["hostExport"];
  try {
    ({ hostExport } = await import("../../fixtures/host-code.ts"));
  } finally {
    if (before === undefined) delete process.env.OPENCLAW_ALL_CLI_HOST_DIST;
    else process.env.OPENCLAW_ALL_CLI_HOST_DIST = before;
  }
  const createPicker = await hostExport<() => (provider: string) => boolean>("createModelPickerVisibleProviderPredicate");
  const registry = (await hostExport<() => { cliBackends: unknown[] }>("requireActivePluginRegistry"))();
  const entry = { backend, pluginId: "openclaw-all-cli" };
  registry.cliBackends.push(entry);
  try {
    return createPicker()("cursor-cli");
  } finally {
    registry.cliBackends.splice(registry.cliBackends.indexOf(entry), 1);
  }
}

// Gateway scenario for the past backend-registration bug (epic-regression-gate ticket 3): what a Gateway start with
// the packed plugin registers. Run with `scripts/regression.sh gateway [--openclaw <version>]`.
describeRegression("Gateway scenarios: the cursor-cli backend registration", () => {
  const file = useRegressionGateway("backend", { store: false, logFile: true });

  // #14: the Gateway logged `cli backend already registered: cursor-cli (...)` as an error of this plugin (the older
  // cursor-cli plugin held the ID). The fix documented the clash and pinned one registration.
  it(
    "#14: a Gateway start registers the cursor-cli backend once, with no `already registered` error",
    async () => {
      // First a turn on the backend through this Gateway, so the log read below is one in which the plugin loaded
      // and the Gateway ran its cursor-cli backend (an absence in any other log would prove nothing).
      const id = shortId();
      const turn = await gatewayAgentTurn(file.gateway.port, `regression-backend-${id}`, `say:backend${id}`);
      const turnOutput = runOutput(turn);
      expect(turn.status, turnOutput).toBe(0);
      expect(replyLines(turn.stdout), turnOutput).toEqual([`backend${id}`]);
      const started = (text: string) => text.split("\n").filter((line) => line.includes("cli live session start"));
      await waitFor(() => started(gatewayLog(file.gateway)).length > 0, 10_000, 250);
      const log = gatewayLog(file.gateway);
      const pluginLines = log.split("\n").filter((line) => line.includes("[plugins]") || /already registered/i.test(line));
      const logEvidence = `Gateway log, plugin lines:\n${pluginLines.join("\n") || "(none)"}\n--- cli live session lines:\n${started(log).join("\n") || "(none)"}`;
      expect(started(log), `the Gateway log shows no cursor-cli session for the turn\n${logEvidence}`).not.toEqual([]);
      expect(log, logEvidence).not.toMatch(/already registered/i);

      const inspected = openclaw(["plugins", "inspect", "openclaw-all-cli", "--runtime", "--json"], { timeoutMs: 120_000 });
      const output = `exit ${inspected.status}\n--- stdout\n${inspected.stdout.slice(0, 6_000)}\n--- stderr\n${inspected.stderr.slice(0, 2_000)}`;
      expect(inspected.status, output).toBe(0);
      const report = JSON.parse(inspected.stdout.slice(inspected.stdout.indexOf("{"))) as {
        plugin?: { cliBackendIds?: string[] };
        capabilities?: Array<{ kind?: string; ids?: string[] }>;
        diagnostics?: Array<{ level?: string; message?: string }>;
      };
      const evidence = `${logEvidence}\n--- plugins inspect: cliBackendIds ${JSON.stringify(report.plugin?.cliBackendIds)}, capabilities ${JSON.stringify(report.capabilities)}, diagnostics ${JSON.stringify(report.diagnostics)}`;
      expect(report.plugin?.cliBackendIds, evidence).toEqual(["cursor-cli"]);
      const backends = (report.capabilities ?? []).filter((capability) => capability.kind === "cli-backend").flatMap((capability) => capability.ids ?? []);
      expect(backends, evidence).toEqual(["cursor-cli"]);
      expect((report.diagnostics ?? []).filter((diagnostic) => /already registered/i.test(diagnostic.message ?? "")), evidence).toEqual([]);
      expect((report.diagnostics ?? []).filter((diagnostic) => diagnostic.level === "error"), evidence).toEqual([]);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #123-#128 (release dry run 46680316375, OpenClaw 2026.11.13): `models.list` listed no cursor-cli model and the plugin's
  // listing never ran. OpenClaw 2026.11 (`resolvePluginDiscoveryProvidersRuntime`, seen on 2026.11.10 and 2026.11.13)
  // replaces the provider-catalog entry's provider with the plugin's runtime `registerProvider` once the plugin is loaded,
  // and drops a provider without a catalog hook; the runtime provider had none. 2026.10.x returns the entry's provider.
  // Offline too: the remote catalog (catalog.openclaw.ai) plays no part. Every version must list the fake's models.
  it(
    "#123: the Gateway's models.list lists the CLI's own models as available cursor-cli rows, with no remote model catalog",
    async () => {
      const wanted = ["auto", "fake-fast", "fake-slow", "twin", "twin-high"];
      // A refreshed listing: OpenClaw 2026.11 serves the catalog an earlier Gateway on the same state listed until its
      // provider catalogs run again, so a plain read could show another Gateway's rows.
      const rows = await refreshedCursorRows(file.gateway.port, (ids) => wanted.every((id) => ids.includes(id)), 90_000);
      const lines = file.fakeLines();
      const evidence = `OpenClaw ${process.env.OPENCLAW_VERSION}: cursor-cli rows ${JSON.stringify(rows)}\n--- fake: ${JSON.stringify(lines.map((line) => `${line.pid} ${String(line.method ?? line.event)}`))}`;
      expect(rows.map((row) => row.id).sort(), evidence).toEqual(wanted);
      expect(rows.every((row) => row.available === true), evidence).toBe(true);
      // Only the plugin's listing of the fake knows these IDs (`fake-fast`, `twin-high`): this file's fake ran a listing.
      expect(listingPids(lines).size, evidence).toBeGreaterThan(0);
    },
    REGRESSION_TIMEOUT_MS,
  );

  // Bug 37 (#110; #51, openclaw/openclaw#172969): OpenClaw warns `cli backend "cursor-cli" is missing modelProvider;
  // provider-to-runtime binding will be skipped` for a CLI backend that names no canonical model provider: from 2026.10.9
  // on in `plugins inspect --runtime` (and `plugins doctor`), on 2026.11 also in the Gateway log. 2026.10.3 never warns.
  // The backend names its own provider (`cursor-cli/<model>`) on OpenClaw 2026.11.5 and later, where the host keeps that
  // self binding out of its runtime alias list (before, it hid the models from the model picker: test/host-contract.test.ts).
  // On 2026.11.11 the old build is red here; on 2026.10.3 the scenario is green before and after.
  // #118 (owner decision, 2026-12-01): below OWN_MODEL_PROVIDER_FROM the plugin keeps the field out and the warning stays
  // (2026.10.9 to 2026.11.4, the 2026.10.34 extended-stable among them): there the scenario pins the warning instead of
  // the absence it pins from that version on. On every version, the backend the installed (packed) plugin registers for
  // this host must keep the cursor-cli models in the host's model picker.
  it(
    "bug 37: the installed plugin's backend keeps cursor-cli in the model picker; from OWN_MODEL_PROVIDER_FROM on, the Gateway and plugins inspect --runtime show no missing-modelProvider warning, below it the warning stays (#118); a chat's second turn stays in its chat",
    async () => {
      // A turn first, so the log read below is one in which the Gateway loaded and ran the backend.
      const id = shortId();
      const key = `regression-model-provider-${id}`;
      const from = file.fakeLines().length;
      const turn = await gatewayAgentTurn(file.gateway.port, key, `say:provider${id}`);
      const turnOutput = runOutput(turn);
      expect(turn.status, turnOutput).toBe(0);
      expect(replyLines(turn.stdout), turnOutput).toEqual([`provider${id}`]);
      // The field also gives the host a provider-to-runtime binding: the chat's next turn must still go to the same
      // Cursor chat (a reused process or a resume of it, never a new chat).
      const again = await gatewayAgentTurn(file.gateway.port, key, `say:again${id}`);
      const againOutput = runOutput(again);
      expect(again.status, againOutput).toBe(0);
      expect(replyLines(again.stdout), againOutput).toEqual([`again${id}`]);
      const requests = file.fakeLines().slice(from);
      const promptedIn = (text: string) =>
        requests
          .filter((line) => line.method === "session/prompt" && JSON.stringify(line.params).includes(text))
          .map((line) => (line.params as { sessionId?: string }).sessionId);
      const chats = { first: promptedIn(`say:provider${id}`), second: promptedIn(`say:again${id}`) };
      const chatEvidence = `${JSON.stringify(chats)}\n--- fake: ${JSON.stringify(requests.map((line) => `${line.pid} ${String(line.method ?? line.event)}`))}`;
      expect(chats.first, chatEvidence).toHaveLength(1);
      expect(chats.second, chatEvidence).toEqual(chats.first);
      // One new chat for the session. The Gateway's model listings (a throwaway session each, in its temp dir; OpenClaw
      // 2026.11 runs them on its own schedule) are not chats.
      const listings = listingPids(requests);
      const chatNews = requests.filter((line) => line.method === "session/new" && !(line.pid !== undefined && listings.has(line.pid)));
      expect(chatNews, chatEvidence).toHaveLength(1);

      const inspected = openclaw(["plugins", "inspect", "openclaw-all-cli", "--runtime", "--json"], { timeoutMs: 120_000 });
      const inspectOutput = `exit ${inspected.status}\n--- stdout\n${inspected.stdout.slice(0, 6_000)}\n--- stderr\n${inspected.stderr.slice(0, 2_000)}`;
      // The check below reads this output, so it must be a real report.
      expect(inspected.status, inspectOutput).toBe(0);
      const report = JSON.parse(inspected.stdout.slice(inspected.stdout.indexOf("{"))) as {
        plugin?: { cliBackendIds?: string[] };
        diagnostics?: Array<{ level?: string; message?: string }>;
      };
      expect(report.plugin?.cliBackendIds, inspectOutput).toEqual(["cursor-cli"]);
      const log = `${gatewayLog(file.gateway)}\n--- plugins inspect\n${inspected.stdout}\n${inspected.stderr}`;
      const warnings = log.split("\n").filter((line) => /missing modelProvider/.test(line));
      const diagnostics = (report.diagnostics ?? []).filter((diagnostic) => /modelProvider/.test(diagnostic.message ?? ""));
      const version = process.env.OPENCLAW_VERSION ?? "";
      // On every version: the backend the installed plugin registers for this host keeps the cursor-cli models in the
      // host's model picker (bug 37), so a wrong OWN_MODEL_PROVIDER_FROM in the packed build goes red here.
      const backend = await installedBackend(version);
      const backendEvidence = `OpenClaw ${version}, OWN_MODEL_PROVIDER_FROM ${OWN_MODEL_PROVIDER_FROM}, installed backend's modelProvider ${JSON.stringify(backend.modelProvider)}`;
      expect(await pickerShowsCursorCli(backend), `${backendEvidence}: the model picker hides cursor-cli`).toBe(true);
      // The packed build makes the same choice as this checkout's OWN_MODEL_PROVIDER_FROM (the warning checks below rely on it).
      expect(backend.modelProvider, backendEvidence).toBe(namesOwnModelProvider(version) ? "cursor-cli" : undefined);
      if (namesOwnModelProvider(version)) {
        // OWN_MODEL_PROVIDER_FROM and later: the backend names its own provider, so no warning anywhere.
        expect(warnings, warnings.join("\n")).toEqual([]);
        expect(diagnostics, inspectOutput).toEqual([]);
        return;
      }
      // Below OWN_MODEL_PROVIDER_FROM (#118, owner decision): the field stays out, and a host with the check warns about
      // exactly this backend (the Gateway's own proof that the backend it loaded carries no modelProvider).
      const below = `OpenClaw ${version}, below OWN_MODEL_PROVIDER_FROM ${OWN_MODEL_PROVIDER_FROM}`;
      if (hostWarnsMissingModelProvider()) {
        const messages = diagnostics.map((diagnostic) => diagnostic.message ?? "");
        expect(messages.length, `${below}: plugins inspect --runtime does not report the missing modelProvider\n${inspectOutput}`).toBeGreaterThan(0);
        expect(messages.every((message) => message.startsWith(`cli backend "cursor-cli" ${MISSING_MODEL_PROVIDER}`)), inspectOutput).toBe(true);
        // Every warning line (the Gateway log's, and the report's JSON with its escaped quotes) names this backend.
        expect(warnings.every((line) => /cli backend \\?"cursor-cli\\?" is missing modelProvider/.test(line)), warnings.join("\n")).toBe(true);
      } else {
        // A host without the check (2026.10.3) warns about nothing.
        expect(warnings, `${below}, no check in the host's code\n${warnings.join("\n")}`).toEqual([]);
        expect(diagnostics, inspectOutput).toEqual([]);
      }
    },
    REGRESSION_TIMEOUT_MS,
  );
});
