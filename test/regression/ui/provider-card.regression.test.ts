import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitFor } from "../../live/harness.ts";
import {
  CURSOR_CONFIG_KEY,
  REGRESSION_TIMEOUT_MS,
  authStoreProfiles,
  configure,
  describeRegression,
  fakeCommand,
  finishRegression,
  freePort,
  gatewayCall,
  readFakeLog,
  runsOfflineCatalog,
  shortId,
  startRegressionGateway,
  type FakeCommand,
  type RegressionGateway,
  waitCatalog,
} from "../harness.ts";
import {
  GROUP_LABEL,
  METHOD_LABEL,
  chooseProvider,
  closeDialog,
  launchBrowser,
  modalText,
  openConnectDialog,
  pollUntil,
  listsKey,
  listsProvidersOnPage,
  readProviderCard,
  readProviderCardUntil,
  removeKeyButton,
  submitKey,
  withUiPage,
} from "./browser.ts";
import { decodePng, samePngPixels } from "./png.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
/** The packaged icon: what `/__openclaw__/plugin-icon/openclaw-all-cli` must serve (re-encoded by the host: same pixels). */
const ICON = readFileSync(join(ROOT, "assets", "icon.png"));
/** Its width in pixels: what the drawn icon's naturalWidth must be. */
const ICON_WIDTH = decodePng(ICON).width;
/** The host's route for an installed plugin's icon. */
const ICON_ROUTE = "/__openclaw__/plugin-icon/openclaw-all-cli";
/**
 * The setup page's icon for the API key choice: the raw GitHub URL of the packaged icon on the default branch (#45), built
 * from package.json's repository, so a manifest that loses its `icon` cannot also change what is expected.
 */
const MANIFEST_ICON = (() => {
  const repository = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { repository: { url: string } }).repository.url;
  const [, owner, repo] = /github\.com\/([^/]+)\/([^/.]+)/.exec(repository) ?? [];
  return `https://raw.githubusercontent.com/${owner}/${repo}/main/assets/icon.png`;
})();

// Control UI checks of the provider's icon, name, and card (epic-regression-gate ticket 4.6): what the owner sees in the
// browser. One Gateway for the file (the Gateway tier's harness: packed plugin, fresh state, `--auth none`),
// fake-cursor-agent as the CLI, logged in, cursor-cli as the model, so the plugin loads at the Gateway start (the owner's
// setup, and the condition of bug #106 on OpenClaw 2026.10.3). Every key is a dummy. The browser reaches only the Gateway.
// Run with `scripts/regression.sh ui [--openclaw <version>]`.
describeRegression("Control UI: the cursor-cli provider's icon, name, and card", () => {
  let root: string | undefined;
  let base: FakeCommand | undefined;
  const fakes: FakeCommand[] = [];
  let catalogRuns = false;
  let gateway: RegressionGateway | undefined;
  let stopGateway: (() => Promise<void>) | undefined;
  let browser: Browser | undefined;

  const shim = (name: string, env: Record<string, string> = {}) => {
    const fake = fakeCommand(root!, name, { FAKE_CURSOR_STORE: join(root!, "store"), ...env });
    fakes.push(fake);
    return fake;
  };
  const version = () => process.env.OPENCLAW_VERSION ?? "(unknown)";

  beforeAll(async () => {
    catalogRuns = runsOfflineCatalog();
    root = mkdtempSync(join(tmpdir(), "oac-regression-ui-card-"));
    mkdirSync(join(root, "store"));
    base = shim("cursor-agent");
    configure({ [CURSOR_CONFIG_KEY]: { command: base.command }, "agents.defaults.model.primary": "cursor-cli/auto" });
    gateway = await startRegressionGateway(await freePort(), { logFile: join(root, "gateway.log"), requireCatalog: catalogRuns, onStarted: (stop) => (stopGateway = stop) });
    browser = await launchBrowser();
  }, REGRESSION_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        // The config and the auth store outlive this file: no key, profile, or shim of a case stays.
        if (gateway) {
          try {
            gatewayCall(gateway.port, "models.authLogout", { provider: "cursor-cli" });
          } finally {
            configure({ [CURSOR_CONFIG_KEY]: { command: base!.command } });
          }
        }
      } finally {
        await finishRegression({ stop: stopGateway, fakes, root });
      }
    }
  }, 120_000);

  const ui = <T>(name: string, check: Parameters<typeof withUiPage<T>>[3]) => withUiPage(browser!, gateway!.port, name, check);
  /**
   * Waits until the Gateway's `models.list` lists the shim's models again after `change`, a `config set` of the plugin's
   * config, and fails the test when it does not within 60 s. Every version: the change replaces the plugin in the Gateway,
   * and on 2026.10.x the catalog runs again, while from 2026.11 its catalog stays pending (no cursor-cli model) for a few
   * seconds (issue #152).
   */
  const waitCatalogSettled = async (change: string) => {
    const reading = await waitCatalog(gateway!.port, (ids) => ids.length > 1);
    expect(reading.cursor.length, `the Gateway's catalog never listed the shim's models again after ${change}: models.list ${JSON.stringify(reading)}`).toBeGreaterThan(1);
  };
  /** Points cursor-cli at the file's logged-in shim again (no key) and waits until the Gateway lists its models again. */
  const restoreBase = async () => {
    configure({ [CURSOR_CONFIG_KEY]: { command: base!.command } });
    await waitCatalogSettled("pointing cursor-cli at the logged-in shim again");
  };

  // #35: OpenClaw drew no plugin icon (the package shipped none); #45: the model setup page showed none for the API key
  // choice. The package ships `assets/icon.png`, which the host serves at /__openclaw__/plugin-icon/<id> and the Plugins
  // page draws; the manifest gives the choice an `icon` URL the setup page asks for. The provider card, the chat's model
  // picker, and the Connect provider dialog draw a letter avatar for every provider without bundled brand art (upstream
  // openclaw/openclaw#186945), so they are not checked for it.
  it(
    "#35/#45: the Plugins page draws the packaged icon, and the model setup page asks for the manifest icon of the API key choice",
    async () => {
      await ui("35-45-icon", async (ui) => {
        // The page's own request for the icon route (status and type; its body is not read: CI's Chromium hands the page's
        // fetch-to-blob body to Playwright empty).
        const response = ui.page.waitForResponse((answer) => new URL(answer.url()).pathname === ICON_ROUTE, { timeout: 30_000 }).catch(() => undefined);
        await ui.page.goto(ui.url("/settings/plugins"), { waitUntil: "load" });
        const row = ui.page.locator("[data-plugin-id]").filter({ has: ui.page.getByText("OpenClaw All CLI", { exact: true }) }).first();
        await row.waitFor({ timeout: 30_000 }).catch(() => {});
        await row.scrollIntoViewIfNeeded().catch(() => {});
        const served = await response;
        const icon = row.locator("img").first();
        const width = await pollUntil(() => icon.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth).catch(() => 0), (value) => value > 0, 30_000);
        const src = (await icon.getAttribute("src", { timeout: 2_000 }).catch(() => null)) ?? "";
        // The bytes the drawn image's src holds (a blob: URL the page made from the response, or the route itself), read in
        // the page as bytes; decoding happens in Node (png.ts), not in the browser.
        const drawn = width > 0 ? await icon.evaluate(async (img) => Array.from(new Uint8Array(await (await fetch((img as unknown as { src: string }).src)).arrayBuffer()))).then(Buffer.from, () => undefined) : undefined;
        // The route fetched again on its own, from the Gateway (not through the page).
        const fetched = await ui.page.request.get(ui.url(ICON_ROUTE), { timeout: 30_000 }).then(
          async (answer) => ({ status: answer.status(), type: answer.headers()["content-type"] ?? "", body: await answer.body() }),
          (error: unknown) => ({ status: 0, type: String(error).split("\n")[0]!, body: undefined as Buffer | undefined }),
        );
        const sha = (bytes: Buffer | undefined) => (bytes ? `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)} (${bytes.length} bytes)` : "none");
        const drawnPixels = drawn && fetched.body ? samePngPixels(drawn, fetched.body) : { same: false, sizes: ["no bytes"] };
        const packagedPixels = fetched.body ? samePngPixels(fetched.body, ICON) : { same: false, sizes: ["no bytes"] };
        const evidence = await ui.evidence(
          row,
          `page's icon response: ${served ? `${served.status()} ${served.headers()["content-type"] ?? ""} ${served.url()}` : `none for ${ICON_ROUTE} within 30 s`}; ` +
            `fetched again: ${fetched.status} ${fetched.type} ${sha(fetched.body)}; drawn ${sha(drawn)}; packaged ${sha(ICON)}; ` +
            `img src ${JSON.stringify(src.slice(0, 120))}, naturalWidth ${width}; decoded drawn vs fetched ${drawnPixels.sizes.join(" vs ")}, fetched vs packaged ${packagedPixels.sizes.join(" vs ")}`,
        );
        expect(await row.count(), `the Plugins page lists no "OpenClaw All CLI" row\n${evidence}`).toBe(1);
        expect(width, `the "OpenClaw All CLI" row draws no icon image\n${evidence}`).toBeGreaterThan(0);
        expect(width, `the drawn icon is not as wide as the packaged one\n${evidence}`).toBe(ICON_WIDTH);
        expect(src, `the row's icon is not drawn from the plugin icon route\n${evidence}`).toMatch(new RegExp(`^blob:|${ICON_ROUTE}$`));
        expect(served && [served.status(), (served.headers()["content-type"] ?? "").split(";")[0]], `the page did not get ${ICON_ROUTE} as a PNG\n${evidence}`).toEqual([200, "image/png"]);
        expect([fetched.status, fetched.type.split(";")[0]], `the Gateway did not serve ${ICON_ROUTE} as a PNG when fetched again\n${evidence}`).toEqual([200, "image/png"]);
        expect(drawnPixels.same, `the drawn icon is not the icon the Gateway serves\n${evidence}`).toBe(true);
        // The host re-encodes the icon (other bytes, same pixels), so the pixels are compared, decoded in Node.
        expect(packagedPixels.same, `the served icon is not the packaged assets/icon.png\n${evidence}`).toBe(true);

        // The model setup page (a first run's "Set up a model"): its provider picker asks the Gateway's catalog-icon proxy for
        // each choice's `icon`; the request is recorded and aborted, never loaded (it would reach raw.githubusercontent.com).
        await ui.page.goto(ui.url("/settings/model-setup?firstRun=1"), { waitUntil: "load" });
        const picker = ui.page.getByRole("button", { name: /^Provider and access method/ }).first();
        const pickerDrawn = await picker.waitFor({ timeout: 30_000 }).then(
          () => true,
          () => false,
        );
        if (!pickerDrawn && listsProvidersOnPage()) {
          // Issue #159: from 2026.12 the setup route redirects to the Models page (`"model-setup": "model-providers"` in
          // control-ui-boot-shared-*.js), and 2026.12.6 no longer draws the first-run "Provider and access method" picker
          // there once a model is configured (this file's Gateway runs cursor-cli/auto). The page itself asks the
          // catalog-icon proxy for the API key choice's manifest icon (2026.12.6: on load, with the cursor-cli provider
          // card), so that request is what #45 needs here; the picker check below still runs wherever the host draws it.
          const landed = ui.page.url();
          await pollUntil(async () => ui.catalogIcons.includes(MANIFEST_ICON), Boolean, 15_000);
          const modelsEvidence = await ui.evidence(
            undefined,
            `no "Provider and access method" picker within 30 s; landed on ${landed}; catalog icons the page asked for: ${JSON.stringify(ui.catalogIcons)}`,
          );
          expect(new URL(landed).pathname, `the setup page went neither to its picker nor to the Models page\n${modelsEvidence}`).toMatch(/\/model-providers$/);
          expect(await ui.page.getByText(GROUP_LABEL, { exact: true }).count(), `the Models page does not list ${GROUP_LABEL}\n${modelsEvidence}`).toBeGreaterThan(0);
          expect(ui.catalogIcons, `the Models page never asked for the API key choice's manifest icon ${MANIFEST_ICON}\n${modelsEvidence}`).toContain(MANIFEST_ICON);
          return;
        }
        await picker.click();
        const choice = ui.page.getByRole("menuitemradio", { name: new RegExp(`^${GROUP_LABEL.replace(/[/]/g, "\\/")}, ${METHOD_LABEL.replace(/[()]/g, "\\$&")}`) }).first();
        await choice.waitFor({ timeout: 30_000 }).catch(() => {});
        await pollUntil(async () => ui.catalogIcons.includes(MANIFEST_ICON), Boolean, 15_000);
        const setupEvidence = await ui.evidence(choice, `catalog icons the setup page asked for: ${JSON.stringify(ui.catalogIcons)}`);
        expect(await choice.count(), `the setup page's provider picker has no ${GROUP_LABEL} API key choice\n${setupEvidence}`).toBe(1);
        expect(ui.catalogIcons, `the setup page never asked for the API key choice's manifest icon ${MANIFEST_ICON}\n${setupEvidence}`).toContain(MANIFEST_ICON);
      });
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #36: the provider read "Cursor-CLI", the name of another plugin; it reads "OAC / Cursor-CLI" (manifest `groupLabel`).
  // Before 2026.12 the provider card's own title is the host's rendering of the ID ("Cursor Cli"), not a label the plugin
  // gives. The list checked is the provider list of Connect provider: the dialog before 2026.12, the Models page's "Add a
  // provider" list from 2026.12 (`listsProvidersOnPage` in browser.ts).
  it(
    "#36: the Connect provider dialog names the provider OAC / Cursor-CLI, never a bare Cursor CLI",
    async () => {
      await ui("36-name", async (ui) => {
        const listed = await openConnectDialog(ui);
        const evidence = await ui.evidence(undefined, `Connect provider list:\n${listed}`);
        const lines = listed.split("\n").map((line) => line.trim());
        expect(lines.filter((line) => /^cursor[ -]?cli$/i.test(line)), `the Connect provider list names the provider under a bare name\n${evidence}`).toEqual([]);
        expect(lines, `the Connect provider list does not list ${GROUP_LABEL}\n${evidence}`).toContain(GROUP_LABEL);
        // Choosing it opens the plugin's own method.
        await chooseProvider(ui);
        const methods = await pollUntil(() => modalText(ui), (text) => text.includes(METHOD_LABEL), 30_000);
        expect(methods, await ui.evidence(undefined, `dialog after choosing ${GROUP_LABEL}:\n${methods}`)).toContain(METHOD_LABEL);
        await closeDialog(ui);
      });
    },
    REGRESSION_TIMEOUT_MS,
  );

  // #39: the card read "Not configured" although the provider worked. A key saved with the API key method is an auth profile
  // the card lists, with Remove key. On OpenClaw 2026.10.3 this stays red until bug #106 is fixed: a Gateway that loaded the
  // plugin at start (cursor-cli as the model, the owner's setup) does not show the saved profile in `models.authStatus`.
  it(
    "#39: a key saved through Connect provider in the browser shows on the provider card with Remove key, not Not configured",
    async () => {
      try {
        await ui("39-card", async (ui) => {
          await openConnectDialog(ui);
          const outcome = await submitKey(ui, `regression-dummy-key-${shortId()}`);
          const dialogEvidence = await ui.evidence(undefined, `dialog:\n${outcome}`);
          expect(outcome, `the key was not accepted\n${dialogEvidence}`).toMatch(/accepted the key/);
          await closeDialog(ui);
          // The card reads the Gateway's auth status after the dialog: give its snapshot a moment (30 s) to catch up.
          const card = await readProviderCardUntil(ui, listsKey);
          const stored = authStoreProfiles(gateway!.port);
          const evidence = await ui.evidence(
            card.present ? card.card : undefined,
            `auth store (models.probe): ${JSON.stringify(stored.ids)}` +
              (catalogRuns
                ? `\nOn OpenClaw ${version()} this is bug #106: a Gateway that loaded the plugin at start (cursor-cli is the model) does not show a profile saved later in models.authStatus, so the card keeps reading Not configured although the auth store has the profile.`
                : ""),
          );
          expect(stored.ids, `the saved key is not in the auth store\n${evidence}`).toEqual(["cursor-cli:default"]);
          expect(card.present, `the Models page draws no cursor-cli card 30 s after the save (#106 on 2026.10.3)\n${evidence}`).toBe(true);
          expect(card.text, `the card still reads Not configured 30 s after the save (#106 on 2026.10.3)\n${evidence}`).not.toContain("Not configured");
          expect(await removeKeyButton(card.card).count(), `the card offers no Remove key for the saved key (#106 on 2026.10.3)\n${evidence}`).toBeGreaterThan(0);
        });
      } finally {
        gatewayCall(gateway!.port, "models.authLogout", { provider: "cursor-cli" });
      }
    },
    REGRESSION_TIMEOUT_MS,
  );
  // #98: the provider reported authenticated with an invalid CURSOR_API_KEY. The key the owner types is checked with
  // `cursor-agent about` before it is saved; a key in the plugin config is checked by the login probe (2026.10.x catalog).
  it(
    "#98: a key cursor-agent refuses is reported invalid in Connect provider and not saved, and the card does not show the provider as signed in",
    async () => {
      const refused = shim("cursor-agent-refused", { FAKE_CURSOR_ABOUT: "invalid" });
      configure({ [CURSOR_CONFIG_KEY]: { command: refused.command } });
      try {
        // The config change replaces the plugin in the Gateway, and its catalog stays pending (no cursor-cli model) until
        // it lists the shim's models again: on OpenClaw 2026.12.1 about 4-7 s after `config set` returned (issue #152).
        // A page opened before that, after #39's logout, counts no provider as connected and draws its provider list as
        // "Connect a provider"; the models then come in and the page draws the list anew as "Add a provider", folded (see
        // `showWholeProviderList` in browser.ts). Every version waits, so the page opens on the settled list.
        await waitCatalogSettled("pointing cursor-cli at the refusing shim");
        await ui("98-refused-key", async (ui) => {
          const before = await readProviderCard(ui);
          const logFrom = readFakeLog(refused.log).length;
          await openConnectDialog(ui);
          const outcome = await submitKey(ui, `regression-dummy-refused-${shortId()}`);
          const checked = readFakeLog(refused.log).slice(logFrom).filter((line) => line.method === "about" && line.keyed === true);
          const evidence = await ui.evidence(undefined, `dialog:\n${outcome}\nkeyed about runs: ${checked.length}`);
          expect(outcome, `the dialog does not say the refused key is invalid and unsaved\n${evidence}`).toMatch(/says the key is invalid\. It was not saved/);
          expect(outcome, evidence).not.toMatch(/accepted the key/);
          expect(checked.length, `the key was never checked with cursor-agent about\n${evidence}`).toBeGreaterThan(0);
          await closeDialog(ui);

          const after = await readProviderCard(ui);
          const cardEvidence = await ui.evidence(after.present ? after.card : undefined, `card before the dialog: ${JSON.stringify(before.text)}`);
          if (after.present) {
            expect(await removeKeyButton(after.card).count(), `the card offers to remove a key that was refused\n${cardEvidence}`).toBe(0);
          }
          if (catalogRuns) expect(after.text, `the card does not read Not configured\n${cardEvidence}`).toContain("Not configured");
          const stored = authStoreProfiles(gateway!.port);
          expect(stored.ids, `the refused key is in the auth store (models.probe ${stored.text})\n${cardEvidence}`).toEqual([]);
        });

        // The same refused key in the plugin config: the login probe checks it with `about` and counts no login, so the card
        // lists no cursor-cli model (2026.10.x; 2026.11.x runs no provider catalog offline, so its card shows no models anyway).
        if (catalogRuns) {
          const probeFrom = readFakeLog(refused.log).length;
          configure({ [CURSOR_CONFIG_KEY]: { command: refused.command, env: { CURSOR_API_KEY: `regression-dummy-refused-${shortId()}` } } });
          // The catalog runs again for the changed config and probes the key with `about` first.
          const probed = await waitFor(() => readFakeLog(refused.log).slice(probeFrom).some((line) => line.method === "about" && line.keyed === true), 60_000, 500);
          const rows = await waitCatalog(gateway!.port, (ids) => ids.length === 0, 60_000);
          await ui("98-refused-config-key", async (ui) => {
            // Read once the card's credential line has rendered (or the list has rendered without the card), so the model
            // count below is the one the card settled on.
            const credentialLine = /Credentials|Not configured/;
            const card = await readProviderCard(ui, (text) => credentialLine.test(text));
            const evidence = await ui.evidence(
              card.present ? card.card : undefined,
              `keyed about runs since the config change: ${readFakeLog(refused.log).slice(probeFrom).filter((line) => line.method === "about" && line.keyed === true).length}\nmodels.list cursor-cli rows: ${JSON.stringify(rows)}`,
            );
            expect(rows.error, `models.list failed\n${evidence}`).toBeUndefined();
            expect(rows.cursor, `models.list still lists cursor-cli models on a key cursor-agent refused\n${evidence}`).toEqual([]);
            // With no cursor-cli model the page may draw no card at all: then the list itself has rendered, empty.
            if (!card.present) {
              expect(card.text, `the Models page shows neither a cursor-cli card nor its empty provider list\n${evidence}`).toMatch(/No model providers configured/);
              expect(probed, `the login probe never checked the config key with cursor-agent about\n${evidence}`).toBe(true);
              return;
            }
            expect(card.text, `the card's credential line never rendered\n${evidence}`).toMatch(credentialLine);
            expect(card.text, `the card lists cursor-cli models on a key cursor-agent refused\n${evidence}`).not.toMatch(/\b[1-9]\d* models?\b/);
            // The empty listing comes from the login probe's check of the key, not from a catalog that never ran.
            expect(probed, `the login probe never checked the config key with cursor-agent about\n${evidence}`).toBe(true);
          });
        }
      } finally {
        try {
          gatewayCall(gateway!.port, "models.authLogout", { provider: "cursor-cli" });
        } finally {
          await restoreBase();
        }
      }
    },
    REGRESSION_TIMEOUT_MS,
  );

});
