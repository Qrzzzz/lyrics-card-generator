import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";
import { prepareEditorLanguage } from "./editor-language-test-helpers.mjs";
import { closeElectronApplication } from "./electron-test-lifecycle.mjs";
import {
  ctx,
  rendererDialogs,
  reportDirectory,
  resolveRequests,
  root,
  searchRequests
} from "./desktop-settings/context.mjs";
import { readNativeDialogs, selectChoiceValue } from "./desktop-settings/helpers.mjs";
import { assertLyricsInputEditingSemantics } from "./desktop-settings/lyrics-input-scenarios.mjs";
import { assertPreviewWorkbenchPan } from "./desktop-settings/preview-and-examples-scenarios.mjs";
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

ctx.executablePath = process.env.LYRICS_CARD_TEST_EXECUTABLE?.trim()
  ? path.resolve(process.env.LYRICS_CARD_TEST_EXECUTABLE)
  : path.join(root, "release", "win-unpacked", "Lyrics Card Generator.exe");
ctx.userDataDirectory = await mkdtemp(path.join(tmpdir(), "lyrics-card-desktop-test-"));

// Visual metrics are diagnostic-only unless explicitly requested; behavioral
// assertions remain deterministic in the default regression run.
const scenarioArgument = process.argv.find((value) => value.startsWith("--scenario="));
const scenario = scenarioArgument?.slice("--scenario=".length);
if (scenario && !["search", "song-import", "examples", "fonts", "titlebar", "lyrics-input", "workbench"].includes(scenario)) {
  throw new Error("Unknown desktop scenario: " + scenario);
}
const settingsPart = process.argv.find((value) => value.startsWith("--settings-part="))?.slice(16);
if (settingsPart && (scenario || !["preferences", "workspace"].includes(settingsPart))) {
  throw new Error("Select one valid settings part or a scenario");
}
ctx.runVisualDiagnostics = process.argv.includes("--visual-diagnostics");

try {
  await mkdir(reportDirectory, { recursive: true });
  ctx.electronApp = await electron.launch({
    executablePath: ctx.executablePath,
    env: { ...process.env, LYRICS_CARD_TEST_USER_DATA: ctx.userDataDirectory },
    timeout: 60_000
  });
  await ctx.electronApp.evaluate(({ dialog }) => {
    globalThis.__lyricsCardNativeDialogTest = { defaultDecision: "dismiss", nextDecision: null, calls: [] };
    dialog.showMessageBox = async (_browserWindow, options) => {
      const state = globalThis.__lyricsCardNativeDialogTest;
      const pendingDecision = state.nextDecision;
      const matchesExpectedDialog = pendingDecision && (
        !pendingDecision.expectedMessage || pendingDecision.expectedMessage === options.message
      );
      const decision = matchesExpectedDialog ? pendingDecision.decision : state.defaultDecision;
      if (matchesExpectedDialog) state.nextDecision = null;
      state.calls.push({
        type: options.type,
        title: options.title,
        message: options.message,
        detail: options.detail,
        buttons: options.buttons,
        defaultId: options.defaultId,
        cancelId: options.cancelId,
        noLink: options.noLink,
        testDecision: decision,
        matchedExpectedDialog: Boolean(matchesExpectedDialog),
        pendingExpectedMessage: pendingDecision?.expectedMessage ?? null
      });
      return {
        response: decision === "accept" ? 0 : (options.cancelId ?? 0),
        checkboxChecked: false
      };
    };
  });
  ctx.page = await ctx.electronApp.firstWindow({ timeout: 60_000 });
  ctx.page.on("dialog", async (dialog) => {
    rendererDialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.dismiss();
  });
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

  await prepareEditorLanguage(ctx.page, "zh");
  assert.equal(
    await ctx.page.getByTestId("editor-surface").evaluate((node) => Boolean(node.closest("[inert]"))),
    false,
    "startup leaves the editor accessible"
  );
  if (scenario) {
    const scenarios = {
      workbench: async () => {
        await ctx.page.locator('button[data-step-id="export"]').click();
        await selectChoiceValue("webp", ctx.page.locator('[data-testid="export-settings-panel"][data-active="true"]'));
        await assertPreviewWorkbenchPan();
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
    await scenarios[scenario]();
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
  process.stderr.write(`[desktop-regression] ${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  if (ctx.electronApp) {
    const nativeDialogState = await ctx.electronApp.evaluate(() => globalThis.__lyricsCardNativeDialogTest).catch(() => null);
    process.stderr.write(`[desktop-regression-dialogs] ${JSON.stringify({ nativeDialogState, rendererDialogs })}\n`);
  }
  if (ctx.page) {
    await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-interaction-failure.png"), fullPage: false }).catch(() => {});
  }
  throw error;
} finally {
  await closeElectronApplication(ctx.electronApp, { label: "desktop-regression" });
  await rm(ctx.userDataDirectory, { recursive: true, force: true }).catch(() => {});
}
