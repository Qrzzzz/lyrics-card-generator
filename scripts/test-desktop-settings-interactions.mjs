import assert from "node:assert/strict";
import path from "node:path";
import { closeElectronApplication, prepareEditorLanguage, withDesktopSession } from "./desktop-e2e-fixture.mjs";
import {
  ctx,
  rendererDialogs,
  reportDirectory,
  resolveRequests,
  searchRequests
} from "./desktop-settings/context.mjs";
import { readNativeDialogs, selectChoiceValue } from "./desktop-settings/helpers.mjs";
import { assertLyricsInputEditingSemantics } from "./desktop-settings/lyrics-input-scenarios.mjs";
import { assertPreviewWorkbenchNavigation } from "./desktop-settings/preview-and-examples-scenarios.mjs";
import {
  assertExamplesSurfaceBehavior,
  assertSongImportAsideBehavior,
  assertSongSearchBehavior,
  mockSearchResults
} from "./desktop-settings/song-import-scenarios.mjs";
import {
  assertFontPickerBehavior,
  assertTitlebarStylePreferences
} from "./desktop-settings/titlebar-and-fonts-scenarios.mjs";
import {
  assertSettingsPreferencesWorkflow,
  assertSettingsWorkspaceWorkflow,
  prepareWorkspacePreferencesFixture
} from "./desktop-settings/workflows.mjs";

const SCENARIO_HANDLERS = {
  workbench: async () => {
    await ctx.page.locator('button[data-step-id="export"]').click();
    await selectChoiceValue("webp", ctx.page.locator('[data-testid="export-settings-panel"][data-active="true"]'));
    await assertPreviewWorkbenchNavigation();
  },
  search: assertSongSearchBehavior,
  "song-import": assertSongImportAsideBehavior,
  examples: assertExamplesSurfaceBehavior,
  fonts: assertFontPickerBehavior,
  titlebar: assertTitlebarStylePreferences,
  "lyrics-input": async () => {
    await ctx.page.locator('button[data-step-id="lyrics"]').click();
    await ctx.page.getByTestId("lyrics-sidebar-tab-translation").click();
    const toggle = ctx.page.getByTestId("translation-toggle");
    if (await toggle.getAttribute("aria-checked") !== "true") await toggle.click();
    await assertLyricsInputEditingSemantics(
      ctx.page.getByTestId("lyrics-editor-original"),
      ctx.page.getByTestId("lyrics-editor-translation")
    );
  }
};

// Visual metrics are diagnostic-only unless explicitly requested; behavioral
// assertions remain deterministic in the default regression run.
const scenario = process.argv.find((value) => value.startsWith("--scenario="))?.slice("--scenario=".length);
if (scenario && !Object.hasOwn(SCENARIO_HANDLERS, scenario)) {
  throw new Error("Unknown desktop scenario: " + scenario);
}
const settingsPart = process.argv.find((value) => value.startsWith("--settings-part="))?.slice(16);
if (settingsPart && (scenario || !["preferences", "workspace"].includes(settingsPart))) {
  throw new Error("Select one valid settings part or a scenario");
}
ctx.runVisualDiagnostics = process.argv.includes("--visual-diagnostics");

await withDesktopSession(
  {
    prefix: "lyrics-card-desktop-test-",
    label: "desktop-regression",
    reportDir: "playwright-report/desktop",
    nativeDialogStub: true
  },
  async (session) => {
    ctx.electronApp = session.app;
    ctx.page = session.page;
    ctx.executablePath = session.executablePath;
    ctx.userDataDirectory = session.profile;

    ctx.page.on("console", (message) => {
      if (message.type() === "error") {
        process.stderr.write(`[renderer-console] ${message.text()}\n`);
      }
    });
    ctx.page.on("pageerror", (error) => process.stderr.write(`[renderer] ${error.stack || error.message}\n`));
    await ctx.page.route("**/api/search-song", async (route) => {
      const body = route.request().postDataJSON();
      searchRequests.push(body);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: mockSearchResults(body.keyword, body.limit ?? 8) })
      });
    });
    await ctx.page.route("**/api/resolve-searched-song", async (route) => {
      const body = route.request().postDataJSON();
      resolveRequests.push(body);
      const held = ctx.heldSongResolve;
      if (held) { held.requested = true; await held.response; }
      const index = Number(body.id) - 10_000;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            song: {
              title: `Resolved result ${index + 1}`,
              artist: `Mock Artist ${index + 1}`,
              album: `Mock Album ${index + 1}`,
              source: "netease",
              originalUrl: `https://music.163.com/song?id=${body.id}`
            },
            lyrics: "resolved line one\nresolved line two",
            lyricSource: "netease"
          }
        })
      });
    });
    await ctx.page.route("**/api/parse-song", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "desktop example enrichment fixture" })
      });
    });

    try {
      await prepareEditorLanguage(ctx.page, "zh");
      assert.equal(
        await ctx.page.getByTestId("editor-surface").evaluate((node) => Boolean(node.closest("[inert]"))),
        false,
        "startup leaves the editor accessible"
      );
      if (scenario) {
        await SCENARIO_HANDLERS[scenario]();
        console.log(JSON.stringify({ ok: true, scenario, isolatedUserData: true }));
      } else {
        if (settingsPart !== "workspace") await assertSettingsPreferencesWorkflow();
        if (settingsPart === "workspace") await prepareWorkspacePreferencesFixture();
        if (settingsPart !== "preferences") await assertSettingsWorkspaceWorkflow();
        else {
          console.log(JSON.stringify({ ok: true, settingsPart: "preferences", nativeDialogs: await readNativeDialogs(), isolatedUserData: true }));
        }
      }
    } catch (error) {
      rendererDialogs.push(...session.rendererDialogs);
      process.stderr.write(`[desktop-regression] ${error instanceof Error ? error.stack || error.message : String(error)}\n`);
      const nativeDialogState = await ctx.electronApp.evaluate(() => globalThis.__lyricsCardNativeDialogTest).catch(() => null);
      process.stderr.write(`[desktop-regression-dialogs] ${JSON.stringify({ nativeDialogState, rendererDialogs })}\n`);
      await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-interaction-failure.png"), fullPage: false }).catch(() => {});
      throw error;
    } finally {
      if (ctx.electronApp && ctx.electronApp !== session.app) {
        await closeElectronApplication(ctx.electronApp, { label: "desktop-regression" });
      }
    }
  }
);
