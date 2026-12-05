import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";
import {
  activeCompleteExportButtonSelector,
  ctx,
  rendererDialogs,
  reportDirectory,
  resolveRequests,
  searchRequests,
  titlebarVisualMetrics
} from "./context.mjs";
import {
  assertExportHost,
  assertSettingsHistoryBarChrome,
  fillExact,
  measureExportCard,
  measureExportCardOrphans,
  prepareSettingsScreenshot,
  readNativeDialogs,
  selectChoiceValue,
  selectSettingsSection,
  setNativeDialogDecision,
  setWindowSize,
  waitForCompleteExportEnabled,
  waitForLayoutStable,
  waitForLyricsLineBudget,
  waitForStableSliderValue,
  waitForVisible
} from "./helpers.mjs";
import {
  assertSameSelection,
  getLyricsContext,
  measureLyricsInputChangeStructure,
  waitForSameSelection
} from "./lyrics-input-scenarios.mjs";
import {
  assertAcrylicVisuals,
  assertTitlebarScrollPerformance,
  assertTitlebarWindowInteractions
} from "./titlebar-and-fonts-scenarios.mjs";
import {
  assertBuiltInExamplesAutoWidth,
  assertDirectionalWorkbenchTransitions,
  assertExampleImportRemeasuresPreview,
  assertFocusedPresentation,
  assertPreviewFits,
  assertPreviewWorkbenchPan,
  assertUnifiedPreviewChrome
} from "./preview-and-examples-scenarios.mjs";
import {
  assertLyricsWorkbenchOperations,
  assertLyricsWorkspace
} from "./lyrics-workspace-scenarios.mjs";
import {
  assertLyricsWorkspaceContentPressure,
  assertLyricsWorkspaceNarrowBehavior,
  assertLyricsWorkspaceSplitInteractions
} from "./lyrics-workspace-layout-scenarios.mjs";

export async function assertSettingsPreferencesWorkflow() {
await assertTitlebarWindowInteractions();

  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await waitForVisible("settings-surface");
  assert.equal(await ctx.page.getByTestId("settings-history-bar").count(), 0, "a root settings category hides empty local history chrome");
  assert.equal(await ctx.page.getByTestId("ai-settings-not-loaded").count(), 1, "AI data is still unloaded when settings first opens on General");

  await selectSettingsSection("ai");
  await waitForVisible("ai-open-library");
  assert.equal(await ctx.page.getByTestId("settings-history-bar").count(), 1, "the AI root keeps real cross-category back history");
  assert.equal(await ctx.page.getByTestId("ai-settings-not-loaded").count(), 0, "the first AI visit initializes its retained workspace");
  assert.deepEqual(
    (await ctx.page.locator(".settings-history-bar__link").allTextContents()).map((label) => label.trim()),
    ["AI 工作区"],
    "the AI root breadcrumb omits the redundant AI category label"
  );
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-ai-root-audit.png"), fullPage: false });
  await (await waitForVisible("ai-open-library")).click();
  await (await waitForVisible("preset-card-lyrical")).click();
  const nestedAIBreadcrumbs = (await ctx.page.locator(".settings-history-bar__link").allTextContents()).map((label) => label.trim());
  assert.equal(nestedAIBreadcrumbs[0], "AI 工作区", "AI child history starts from the meaningful workspace root");
  assert.equal(nestedAIBreadcrumbs.includes("AI"), false, "AI child history does not restore the redundant category crumb");
  assert.ok(nestedAIBreadcrumbs.length >= 3, "AI child history retains the workspace, library, and preset levels");
  await assertSettingsHistoryBarChrome();
  const presetTitle = await waitForVisible("preset-title-input");
  const presetPrompt = await waitForVisible("preset-prompt-input");
  const initialTitle = await presetTitle.inputValue();
  const initialPrompt = await presetPrompt.inputValue();
  await presetTitle.fill("Desktop single reset regression");
  await presetPrompt.fill("Desktop single reset prompt regression");
  await ctx.page.getByTestId("preset-reset").click();
  assert.equal(await presetTitle.inputValue(), initialTitle, "single reset restores the preset title");
  assert.equal(await presetPrompt.inputValue(), initialPrompt, "single reset restores the preset prompt");

  await presetTitle.fill("Desktop reset-all regression");
  await ctx.page.getByTestId("settings-history-back").click();
  const resetAll = await waitForVisible("prompt-reset-all");
  assert.equal(await resetAll.isEnabled(), true, "reset-all becomes available after a preset edit");
  await resetAll.click();
  assert.equal(await resetAll.isDisabled(), true, "reset-all becomes disabled after restoring initial content");

  for (const section of ["general", "appearance", "export", "ai", "about"]) {
    await selectSettingsSection(section);
    const heading = ctx.page.getByTestId(`settings-ctx.page-heading-${section}`);
    await heading.waitFor({ state: "visible" });
    assert.ok((await heading.textContent())?.trim(), `${section} settings home includes a concise heading and description`);
    assert.equal(await heading.locator("h2").count(), 1, `${section} ctx.page heading uses the h2 level below the settings h1`);
  }

  await selectSettingsSection("appearance");
  const appearancePanel = ctx.page.locator('[data-settings-panel="appearance"]:not([hidden])');
  const appearanceRadioNames = await appearancePanel.getByRole("combobox").evaluateAll((groups) => (
    groups.map((group) => document.getElementById(group.getAttribute("aria-labelledby"))?.textContent?.trim() ?? group.getAttribute("aria-label")?.trim() ?? "")
  ));
  assert.ok(appearanceRadioNames.length >= 2 && appearanceRadioNames.every(Boolean), `theme and accent radiogroups have accessible names: ${JSON.stringify(appearanceRadioNames)}`);
  await selectChoiceValue("preset", appearancePanel);
  const accentSwatches = appearancePanel.locator('[data-color-swatches]');
  assert.equal(await accentSwatches.locator('[tabindex="0"]').count(), 1, "swatches have one tab stop");
  const firstAccent = accentSwatches.getByRole("radio").first();
  await firstAccent.click();
  await firstAccent.press("ArrowRight");
  assert.equal(await accentSwatches.getByRole("radio").nth(1).getAttribute("aria-checked"), "true", "arrow keys select an accent");
  assert.equal(await accentSwatches.getByRole("radio").nth(1).evaluate((node) => node === document.activeElement), true, "selection moves focus");
  await accentSwatches.getByRole("radio").nth(1).press("End");
  assert.equal(await accentSwatches.getByRole("radio").last().getAttribute("aria-checked"), "true", "End selects the last accent");
  await selectChoiceValue("custom", appearancePanel);
  const customAccent = ctx.page.getByTestId("custom-accent-input");
  const customAccentId = await customAccent.getAttribute("id");
  assert.ok(customAccentId, "custom accent receives a real input ID");
  assert.equal(await appearancePanel.locator(`label[for="${customAccentId}"]`).count(), 1, "custom accent has a real associated label");
  await customAccent.fill("  123abc  ");
  await customAccent.blur();
  assert.equal(await customAccent.inputValue(), "#123ABC", "accent HEX accepts whitespace and omitted hash");
  await customAccent.fill("not-a-color");
  assert.equal(await appearancePanel.locator('input[type="color"]').inputValue(), "#123abc", "invalid input preserves the actual color preview");
  assert.equal(await customAccent.getAttribute("aria-invalid"), "true", "invalid custom accents remain visible and invalid");
  const accentErrorId = await customAccent.getAttribute("aria-describedby");
  assert.ok(
    accentErrorId && await appearancePanel.evaluate((_panel, id) => {
      const error = document.getElementById(id);
      return Boolean(error && error.getClientRects().length > 0 && error.textContent?.trim());
    }, accentErrorId),
    "custom accent exposes its validation error through aria-describedby"
  );
  await customAccent.fill("#336699");
  assert.equal(await customAccent.getAttribute("aria-invalid"), "false", "valid custom accents clear the error state");

  const uiFontFamily = ctx.page.getByTestId("ui-font-family-input");
  await uiFontFamily.fill("Segoe UI; color:red");
  assert.equal(await uiFontFamily.getAttribute("aria-invalid"), "true", "unsafe font-family input is rejected accessibly");
  await ctx.page.getByTestId("restore-system-font").click();
  assert.equal(await uiFontFamily.inputValue(), "", "system-font restoration clears the raw CSS font-family value");
  assert.equal(await uiFontFamily.getAttribute("aria-invalid"), "false", "system-font restoration returns to a valid state");
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-appearance-audit.png"), fullPage: false });

  const settingsContentScroll = ctx.page.locator(".settings-wing__content-scroll");
  // Responsive columns can fit appearance on one screen. Constrain the test
  // viewport explicitly so this checks scroll restoration, not content length.
  const previousScrollMaxHeight = await settingsContentScroll.evaluate((element) => {
    const previous = element.style.maxHeight;
    element.style.maxHeight = "200px";
    return previous;
  });
  await settingsContentScroll.evaluate((element) => {
    element.scrollTop = Math.min(320, Math.max(1, element.scrollHeight - element.clientHeight));
  });
  assert.ok(await settingsContentScroll.evaluate((element) => element.scrollTop) > 0, "appearance can establish a non-zero settings scroll position");
  await selectSettingsSection("about");
  await ctx.page.waitForFunction(() => document.querySelector(".settings-wing__content-scroll")?.scrollTop === 0);
  assert.equal(await settingsContentScroll.evaluate((element) => element.scrollTop), 0, "a newly selected settings destination starts at its heading instead of inheriting another ctx.page's scroll");
  await settingsContentScroll.evaluate((element, previous) => {
    element.style.maxHeight = previous;
  }, previousScrollMaxHeight);
  const offlineLicenseLinks = ctx.page.getByTestId("offline-license-links").locator("a");
  assert.deepEqual(await offlineLicenseLinks.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), [
    "/licenses/LICENSE-Lyrics-Card-Generator.txt",
    "/licenses/THIRD-PARTY-NOTICES.txt",
    "/fonts/LICENSE-SourceHanSans.txt",
    "/fonts/LICENSE-SourceHanSerif.txt",
    "/licenses/LICENSE-SaltUI.txt"
  ], "desktop About exposes every bundled app and font license entry");
  const packagedLicenseTexts = await ctx.page.evaluate(async () => await Promise.all([
    fetch("/licenses/LICENSE-Lyrics-Card-Generator.txt").then(async (response) => response.ok ? await response.text() : `HTTP ${response.status}`),
    fetch("/licenses/THIRD-PARTY-NOTICES.txt").then(async (response) => response.ok ? await response.text() : `HTTP ${response.status}`),
    fetch("/fonts/LICENSE-SourceHanSans.txt").then(async (response) => response.ok ? await response.text() : `HTTP ${response.status}`),
    fetch("/fonts/LICENSE-SourceHanSerif.txt").then(async (response) => response.ok ? await response.text() : `HTTP ${response.status}`),
    fetch("/licenses/LICENSE-SaltUI.txt").then(async (response) => response.ok ? await response.text() : `HTTP ${response.status}`)
  ]));
  assert.match(packagedLicenseTexts[0], /Source Available License/, "packaged desktop serves the app license offline");
  assert.match(packagedLicenseTexts[1], /Source Han Sans SC Heavy[\s\S]*Source Han Serif SC Heavy/, "packaged desktop serves third-party notices offline");
  assert.ok(packagedLicenseTexts.slice(2, 4).every((text) => /SIL OPEN FONT LICENSE/i.test(text)), "packaged desktop serves both Source Han license texts offline");
  assert.match(packagedLicenseTexts[4], /Apache License[\s\S]*Version 2\.0/, "packaged desktop serves the SaltUI license offline");
  assert.equal(await ctx.page.getByTestId("salt-ui-acknowledgement").getAttribute("href"), "https://github.com/Moriafly/SaltUI", "About credits SaltUI and links its upstream project");
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-about-licenses-audit.png"), fullPage: false });
  await offlineLicenseLinks.last().scrollIntoViewIfNeeded();
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-about-license-entries-audit.png"), fullPage: false });

  await selectSettingsSection("ai");
  await (await waitForVisible("ai-open-api")).click();
  await ctx.page.getByTestId("ai-base-url-input").fill("http://attacker.example/v1");
  await ctx.page.getByTestId("ai-model-input").fill("desktop-regression-model");
  await ctx.page.getByTestId("ai-api-key-input").fill("sk-desktop-regression");
  await ctx.page.getByTestId("test-ai-connection").click();
  const connectionFailure = ctx.page.getByTestId("ai-connection-test-panel").getByRole("alert");
  await connectionFailure.waitFor({ state: "visible" });
  assert.match(await connectionFailure.textContent(), /HTTPS/, "desktop connection test rejects an unsafe remote HTTP endpoint");
  assert.doesNotMatch(await connectionFailure.textContent(), /sk-desktop-regression/, "connection errors never display the API key");
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-ai-unsafe-connection-audit.png"), fullPage: false });
  await ctx.page.getByTestId("ai-base-url-input").fill("https://example.invalid/v1");
  await ctx.page.getByTestId("clear-api-key").click();
  await waitForVisible("settings-confirm-overlay");
  const cancelConfirmation = ctx.page.getByTestId("settings-confirm-cancel");
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-confirm-cancel");
  assert.equal(await cancelConfirmation.evaluate((node) => document.activeElement === node), true, "confirm dialog focuses the safe action");
  await cancelConfirmation.press("Shift+Tab");
  assert.equal(await ctx.page.getByTestId("confirm-clear-api-key").evaluate((node) => document.activeElement === node), true, "confirm dialog traps reverse Tab");
  await ctx.page.getByTestId("confirm-clear-api-key").click();
  const apiKeyInput = ctx.page.getByTestId("ai-api-key-input");
  await apiKeyInput.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => {
    const input = document.querySelector('[data-testid="ai-api-key-input"]');
    return input instanceof HTMLInputElement && !input.disabled;
  }, undefined, { timeout: 15_000 });
  assert.equal(await apiKeyInput.inputValue(), "", "API key clear completes before the prompt-library scenario begins");
  await ctx.page.getByTestId("settings-history-back").click();
  await waitForVisible("ai-open-library");
  await (await waitForVisible("ai-open-defaults")).click();
  await ctx.page.getByTestId("ai-temperature-input").fill("0.4");
  await ctx.page.getByTestId("ai-default-style-select").selectOption("lyrical");
  await ctx.page.getByTestId("settings-history-back").click();
  await waitForVisible("ai-open-defaults");
  await ctx.page.getByTestId("settings-history-forward").click();
  await waitForVisible("ai-temperature-input");
  await ctx.page.getByTestId("settings-history-back").click();
  await waitForVisible("ai-open-library");

  await selectSettingsSection("ai");
  await (await waitForVisible("ai-open-library")).click();
  assert.match(await ctx.page.locator('[data-settings-panel="ai"]:not([hidden])').textContent(), /6 个默认预设：1 个受保护、5 个可编辑/, "prompt statistics explain protected and editable defaults");
  assert.match(await ctx.page.locator('[data-settings-panel="ai"]:not([hidden])').textContent(), /2 个自定义名额：已使用 0 个/, "prompt statistics report custom usage separately");
  await ctx.page.getByTestId("preset-create").click();
  await ctx.page.getByTestId("preset-title-input").fill("Desktop custom preset");
  await ctx.page.getByTestId("preset-prompt-input").fill("Translate the lyrics for the packaged desktop regression test.");
  await ctx.page.getByTestId("preset-save").click();
  await waitForVisible("preset-delete");
  await ctx.page.getByTestId("preset-delete").click();
  await waitForVisible("settings-confirm-overlay");
  await ctx.page.getByTestId("confirm-delete-preset").click();
  await waitForVisible("preset-create");
  assert.deepEqual(rendererDialogs, [], `settings interactions must not open renderer dialogs: ${JSON.stringify(rendererDialogs)}`);

  await selectSettingsSection("export");
  const settingsExportPanel = ctx.page.locator('[data-settings-panel="export"]:not([hidden])');
  assert.equal(await ctx.page.getByTestId("new-card-defaults-group").isVisible(), true, "new-card footer defaults have their own visible group");
  assert.equal(await ctx.page.getByTestId("file-export-defaults-group").isVisible(), true, "file export defaults have their own visible group");
  const defaultFormatTrigger = settingsExportPanel.locator('.choice-dropdown[data-choice-values="png webp jpg"]').getByRole("combobox");
  assert.equal(await defaultFormatTrigger.getAttribute("data-choice-value"), "png", "PNG remains the initial default export format");
  await defaultFormatTrigger.scrollIntoViewIfNeeded();
  await waitForLayoutStable(defaultFormatTrigger);
  await defaultFormatTrigger.click();
  const defaultMenu = ctx.page.locator('[role="listbox"][data-choice-menu="png webp jpg"]');
  await expect(defaultMenu.getByRole("option")).toHaveText(["PNG", "WebP", "JPG"]);
  await defaultMenu.getByRole("option").first().press("Escape");
  await defaultMenu.waitFor({state: "hidden"});
  await selectChoiceValue("webp", settingsExportPanel);
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-settings-panel="export"]:not([hidden]) .choice-dropdown[data-choice-values="png webp jpg"] [role="combobox"]')?.getAttribute('data-choice-value') === 'webp'
  ));
  await ctx.page.getByTestId("default-generated-watermark-toggle").click();
  assert.equal(await ctx.page.getByTestId("default-generated-watermark-toggle").getAttribute("aria-checked"), "true", "new-card watermark default can be changed independently");
  await settingsContentScroll.evaluate((element) => { element.scrollTop = 0; });
  await prepareSettingsScreenshot();
  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-card-export-audit.png"), fullPage: false });

  await selectSettingsSection("general");
  await ctx.page.getByTestId("import-history-limit").selectOption("none");
  await expect.poll(() => ctx.page.evaluate(async () => (await window.lyricsCardDesktop?.loadAppPreferences())?.userSettings.importHistoryLimit),
    { timeout: 30_000 }).toBe("none");

  await selectSettingsSection("ai");
  await (await waitForVisible("ai-open-api")).click();
  await ctx.page.getByTestId("ai-api-key-input").fill("sk-reset-scope-regression");
  await expect.poll(() => ctx.page.evaluate(async () => Boolean((await window.lyricsCardDesktop?.loadAISettings())?.hasApiKey)),
    { timeout: 30_000 }).toBe(true);
  await expect.poll(() => ctx.page.evaluate(() => window.lyricsCardDesktop?.loadAISettings()), { timeout: 30_000 }).toMatchObject({ hasApiKey: true });
  assert.equal((await ctx.page.evaluate(() => window.lyricsCardDesktop?.loadAISettings()))?.hasApiKey, true, "the replacement API key is durably stable before preference reset");

  await selectSettingsSection("general");
  await setNativeDialogDecision("accept", "恢复应用偏好默认值？");
  await ctx.page.getByTestId("restore-app-preferences").click();
  await expect.poll(() => ctx.page.evaluate(async () => {
    const preferences = await window.lyricsCardDesktop?.loadAppPreferences();
    return preferences?.userSettings.defaultExportFormat === "png"
      && preferences.userSettings.defaultShowGeneratedWatermark === false
      && preferences.userSettings.uiFontFamily === ""
      && preferences.userSettings.importHistoryLimit === "none";
  }), { timeout: 30_000 }).toBe(true);
  assert.equal((await ctx.page.evaluate(() => window.lyricsCardDesktop?.loadAISettings()))?.hasApiKey, true, "restoring app preferences never clears the AI API key");

  await selectSettingsSection("export");
  assert.equal(await settingsExportPanel.locator('.choice-dropdown[data-choice-values="png webp jpg"]').getByRole("combobox").getAttribute("data-choice-value"), "png", "restoring app preferences resets the file format default");
  assert.equal(await ctx.page.getByTestId("default-generated-watermark-toggle").getAttribute("aria-checked"), "false", "restoring app preferences resets new-card footer defaults");
  await selectChoiceValue("webp", settingsExportPanel);
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-settings-panel="export"]:not([hidden]) .choice-dropdown[data-choice-values="png webp jpg"] [role="combobox"]')?.getAttribute('data-choice-value') === 'webp'
  ));

  await selectSettingsSection("ai");
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-button");
  assert.equal(
    await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').evaluate((node) => document.activeElement === node),
    true,
    "closing settings restores focus to the step-one settings button"
  );
  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="open"]').waitFor({ state: "visible" });
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-button");
}

export async function assertSettingsWorkspaceWorkflow() {
  // This workflow needs a song source for its fetch-panel assertions. Establish
  // that fixture directly instead of inheriting the isolated search test's state.
  await ctx.page.locator('button[data-step-id="link"]').click();
  await ctx.page.getByRole("combobox", { name: "歌曲搜索" }).fill("workspace fixture");
  await ctx.page.getByTestId("song-search-listbox").getByRole("option").first().click();
  await ctx.page.getByTestId("song-info-summary").getByText("Resolved result 1", { exact: true }).waitFor({ state: "visible" });
  const minimumWindowSize = await ctx.electronApp.evaluate(({ BrowserWindow }) => (
    BrowserWindow.getAllWindows()[0].getMinimumSize()
  ));
  assert.deepEqual(minimumWindowSize, [520, 480], "desktop window permits compact and half-screen layouts");

  const focusedSizes = [
    { width: 1000, height: 700 },
    { width: 1023, height: 700 },
    { width: 1024, height: 700 },
    { width: 1280, height: 900 },
    { width: 1440, height: 900 }
  ];
  const lyricsWorkspaceSizes = [
    { width: 1000, height: 700 },
    { width: 1280, height: 900 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 }
  ];
  for (const size of focusedSizes) {
    await assertFocusedPresentation(size.width, size.height);
  }
  await ctx.page.screenshot({ path: path.join(reportDirectory, "step-one-unified.png"), fullPage: false });

  await setWindowSize(1000, 700);
  await assertUnifiedPreviewChrome("layout");
  for (const size of [
    { width: 1023, height: 700 },
    { width: 1024, height: 700 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 }
  ]) {
    await setWindowSize(size.width, size.height);
    await assertUnifiedPreviewChrome("layout");
  }
  await setWindowSize(1280, 900);
  for (const stepId of ["layout", "font", "visual", "export"]) {
    await assertUnifiedPreviewChrome(stepId);
  }
  await assertDirectionalWorkbenchTransitions();
  await assertPreviewWorkbenchPan();

  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await waitForVisible("settings-surface");
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-button");
  assert.equal(
    await ctx.page.locator('[data-testid="editor-surface"] [data-stepper-header-actions="true"] [data-testid="settings-button"]').evaluate((node) => document.activeElement === node),
    true,
    "closing settings restores focus to the unified Stepper settings button"
  );

  await setWindowSize(1000, 700);
  const lyricsTabLabels = {
    en: ["Cleanup", "Bilingual", "Review"],
    fr: ["Nettoyer", "Bilingue", "Vérifier"],
    ja: ["整理", "対訳", "確認"],
    es: ["Limpiar", "Bilingüe", "Revisar"],
    "zh-TW": ["整理", "雙語", "檢查"],
    zh: ["整理", "双语", "检查"]
  };
  for (const locale of ["en", "fr", "ja", "es", "zh-TW", "zh"]) {
    await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
    await waitForVisible("settings-surface");
    await selectSettingsSection("general");
    await ctx.page.locator(`[data-testid="language-option"][data-locale="${locale}"]`).click();
    await ctx.page.getByTestId("settings-close-button").click();
    await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
    await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "settings-button");
    await ctx.page.locator('button[data-step-id="link"]').click();
    await assertFocusedPresentation(1000, 700);
    await assertUnifiedPreviewChrome("layout");
    await ctx.page.locator('button[data-step-id="lyrics"]').click();
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "visible" });
    const localizedTabs = await ctx.page.locator('[role="tab"][data-testid^="lyrics-sidebar-tab-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? node.textContent));
    assert.deepEqual(
      localizedTabs.map((label) => label.trim()),
      lyricsTabLabels[locale],
      `${locale} localizes both visible lyrics sidebar tabs`
    );
    await ctx.page.getByTestId("lyrics-sidebar-tab-review").waitFor({ state: "visible" });
    await ctx.page.getByTestId("lyrics-command-fetch").waitFor({ state: "visible" });
  }

  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await ctx.page.getByTestId("lyrics-workspace").waitFor({ state: "visible" });
  const originalLyrics = ctx.page.getByRole("textbox", { name: "原文", exact: true });
  await ctx.page.getByTestId("lyrics-sidebar-tab-translation").click();
  const translationToggle = ctx.page.getByTestId("translation-toggle");
  await translationToggle.click();
  const translationLyrics = ctx.page.getByRole("textbox", { name: "译文", exact: true });
  await translationLyrics.waitFor({ state: "visible" });
  const originalEighteen = Array.from(
    { length: 18 },
    (_, index) => `original ${String(index + 1).padStart(2, "0")} cadence`
  ).join("\n");
  const translationEighteen = Array.from(
    { length: 18 },
    (_, index) => `translation ${String(index + 1).padStart(2, "0")} context`
  ).join("\n");
  await originalLyrics.fill(originalEighteen);
  await translationLyrics.fill(translationEighteen);
  await assertLyricsWorkbenchOperations(
    originalLyrics,
    translationLyrics,
    originalEighteen,
    translationEighteen
  );
  const performanceEightyOriginal = Array.from(
    { length: 80 },
    (_, index) => `performance line ${String(index + 1).padStart(2, "0")} original cadence`
  ).join("\n");
  const performanceEightyTranslation = Array.from(
    { length: 80 },
    (_, index) => `performance line ${String(index + 1).padStart(2, "0")} translated cadence`
  ).join("\n");
  await fillExact(originalLyrics, performanceEightyOriginal);
  await fillExact(translationLyrics, performanceEightyTranslation);
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
  const lyricsInputPerformance = await measureLyricsInputChangeStructure(originalLyrics);
  assert.equal(lyricsInputPerformance.editorCount, 2, "the 80-line input metric runs with both lyric columns mounted");
  assert.equal(lyricsInputPerformance.mirrorCount, 2, "each visible lyric column has one isolated measurement mirror");
  assert.ok(lyricsInputPerformance.heightParity, "the 80-line fixture exposes resize parity metrics");
  assert.equal(
    lyricsInputPerformance.heightParity.mirrorCommonHeight,
    lyricsInputPerformance.heightParity.referenceCommonHeight,
    "isolated mirrors match the former height:auto scrollHeight reference pixel-for-pixel"
  );
  assert.ok(
    lyricsInputPerformance.heightParity.liveStyleHeights.every((height) => (
      Math.abs(height - lyricsInputPerformance.heightParity.referenceCommonHeight) <= 0.5
    )),
    `both live columns use the reference common height: ${JSON.stringify(lyricsInputPerformance.heightParity)}`
  );
  for (const [metric, maximum] of Object.entries({
    sharedScrollRectReads: 1,
    editorRectReads: 1,
    editorScrollHeightReads: 2,
    mirrorScrollHeightReads: 2,
    liveEditorHeightWrites: 2
  })) {
    assert.ok(lyricsInputPerformance.synchronous[metric] <= maximum,
      `${metric} stays within its synchronous work budget: ${JSON.stringify(lyricsInputPerformance.synchronous)}`);
  }
  assert.ok(
    lyricsInputPerformance.settled.sharedScrollRectReads <= 3 &&
      lyricsInputPerformance.settled.editorRectReads <= 3 &&
      lyricsInputPerformance.settled.editorScrollHeightReads <= 5 &&
      lyricsInputPerformance.settled.mirrorScrollHeightReads <= 2 &&
      lyricsInputPerformance.settled.liveEditorHeightWrites <= 2,
    `the settled 80-line change stays within the structural read/write budget: ${JSON.stringify(lyricsInputPerformance.settled)}`
  );
  assert.equal(lyricsInputPerformance.behavior.valueApplied, true, "the instrumented 80-line change reaches controlled state");
  assert.equal(lyricsInputPerformance.behavior.settled.focused, true, "the instrumented change preserves editor focus");
  assert.deepEqual(
    {
      start: lyricsInputPerformance.behavior.settled.selectionStart,
      end: lyricsInputPerformance.behavior.settled.selectionEnd,
      line: lyricsInputPerformance.behavior.settled.lineIndex
    },
    {
      start: lyricsInputPerformance.behavior.beforeDispatch.selectionStart,
      end: lyricsInputPerformance.behavior.beforeDispatch.selectionEnd,
      line: lyricsInputPerformance.behavior.beforeDispatch.lineIndex
    },
    "the instrumented change preserves the post-input caret and logical line"
  );
  assert.ok(
    Math.abs(
      lyricsInputPerformance.behavior.settled.anchorOffset -
      lyricsInputPerformance.behavior.beforeDispatch.anchorOffset
    ) <= 0.5,
    `the instrumented height change preserves its visual anchor: ${JSON.stringify(lyricsInputPerformance.behavior)}`
  );
  assert.equal(
    await ctx.page.locator('[data-lyrics-editor-measure="true"][aria-hidden="true"][tabindex="-1"]').count(),
    2,
    "measurement mirrors stay outside the accessibility and keyboard interaction tree"
  );
  await fillExact(originalLyrics, originalEighteen);
  await fillExact(translationLyrics, translationEighteen);
  for (const size of lyricsWorkspaceSizes) {
    await assertLyricsWorkspace(size.width, size.height);
  }
  await assertLyricsWorkspaceSplitInteractions();
  await assertLyricsWorkspaceContentPressure(originalLyrics, translationLyrics, translationToggle);
  const homeOffsetAfterContentPressure = await ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const homeRect = home?.getBoundingClientRect();
    return viewportRect && homeRect ? homeRect.left - viewportRect.left : null;
  });
  assert.ok(
    homeOffsetAfterContentPressure !== null && Math.abs(homeOffsetAfterContentPressure) <= 1,
    `content-pressure resizing leaves the active Translation home ctx.page anchored: ${homeOffsetAfterContentPressure}`
  );
  await assertLyricsWorkspaceNarrowBehavior(originalLyrics, translationLyrics);
  const homeOffsetAfterNarrowDrawer = await ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const homeRect = home?.getBoundingClientRect();
    return viewportRect && homeRect ? homeRect.left - viewportRect.left : null;
  });
  assert.ok(
    homeOffsetAfterNarrowDrawer !== null && Math.abs(homeOffsetAfterNarrowDrawer) <= 1,
    `closing the narrow drawer leaves the active Translation home ctx.page anchored: ${homeOffsetAfterNarrowDrawer}`
  );
  await fillExact(originalLyrics, originalEighteen);
  await fillExact(translationLyrics, translationEighteen);
  if (ctx.runVisualDiagnostics) await assertTitlebarScrollPerformance();

  await setWindowSize(1000, 700);
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
  const workspace = ctx.page.getByTestId("lyrics-workspace");
  assert.equal(await ctx.page.getByRole("button", { name: "标准", exact: true }).count(), 0, "standard viewport control is removed");
  assert.equal(await ctx.page.getByRole("button", { name: "扩展", exact: true }).count(), 0, "expanded viewport control is removed");
  assert.equal(await ctx.page.getByRole("button", { name: "沉浸", exact: true }).count(), 0, "immersive viewport control is removed");
  assert.equal(await ctx.page.getByTestId("lyrics-viewport-resize-handle").count(), 0, "lyrics resize handle is removed");
  assert.equal(await workspace.getAttribute("data-lyrics-viewport-mode"), "immersive", "lyrics workspace always uses the maximum-height presentation");
  const compactHeight = await workspace.evaluate((element) => element.getBoundingClientRect().height);

  const translationSelectionStart = translationEighteen.indexOf("translation 11") + 2;
  const translationSelectionEnd = translationSelectionStart + 14;
  await translationLyrics.evaluate((node, selection) => {
    node.focus();
    node.setSelectionRange(selection.start, selection.end);
    node.dispatchEvent(new Event("select", { bubbles: true }));
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Shift" }));
    const scroll = node.closest('[data-testid="lyrics-shared-scroll"]');
    if (scroll instanceof HTMLElement) {
      scroll.scrollTop = Math.min(
        scroll.scrollHeight - scroll.clientHeight,
        Math.max(1, Math.round((scroll.scrollHeight - scroll.clientHeight) * 0.58))
      );
    }
  }, { start: translationSelectionStart, end: translationSelectionEnd });
  const contextBeforeWindowResize = await getLyricsContext(translationLyrics);
  assert.equal(contextBeforeWindowResize.focused, true, "translation editor owns focus before viewport resizing");
  assert.ok(contextBeforeWindowResize.scrollTop > 0, "viewport regression starts from a non-zero scroll position");

  await setWindowSize(1280, 900);
  await waitForLayoutStable(workspace);
  const expandedWindowHeight = await workspace.evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(expandedWindowHeight > compactHeight, `maximum workspace height follows available window space: ${JSON.stringify({ compactHeight, expandedWindowHeight })}`);
  const afterWindowResize = await waitForSameSelection(translationLyrics, contextBeforeWindowResize);
  assertSameSelection(contextBeforeWindowResize, afterWindowResize, "window height change");
  assert.equal(afterWindowResize.focused, true, "window size changes preserve translation focus");
  await setWindowSize(1000, 700);
  await waitForLayoutStable(workspace);

  await translationLyrics.evaluate((node, selection) => {
    node.focus();
    node.setSelectionRange(selection.start, selection.end);
    node.dispatchEvent(new Event("select", { bubbles: true }));
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Shift" }));
    const scroll = node.closest('[data-testid="lyrics-shared-scroll"]');
    if (scroll instanceof HTMLElement) scroll.scrollTop = Math.min(155.4286, scroll.scrollHeight - scroll.clientHeight);
  }, { start: translationSelectionStart, end: translationSelectionEnd });
  const beforeTranslationToggle = await getLyricsContext(translationLyrics);
  const translationToggleHitTest = await ctx.page.evaluate(() => {
    const toggle = document.querySelector('[data-testid="translation-toggle"]');
    const editor = document.querySelector('#lyrics-workspace-editor');
    const sidebar = document.querySelector('[data-testid="lyrics-sidebar"]');
    const split = document.querySelector('[data-testid="lyrics-workspace-split"]');
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const toRect = (node) => {
      const rect = node?.getBoundingClientRect();
      return rect
        ? {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height
          }
        : null;
    };
    const toggleRect = toggle?.getBoundingClientRect();
    const hit = toggleRect
      ? document.elementFromPoint(
          toggleRect.left + toggleRect.width / 2,
          toggleRect.top + toggleRect.height / 2
        )
      : null;

    return {
      toggleCount: document.querySelectorAll('[data-testid="translation-toggle"]').length,
      toggle: toRect(toggle),
      editor: toRect(editor),
      sidebar: toRect(sidebar),
      split: toRect(split),
      viewport: toRect(viewport),
      home: toRect(home),
      hitTestId: hit?.getAttribute("data-testid"),
      hitTag: hit?.tagName,
      hitInsideToggle: Boolean(toggle && hit && toggle.contains(hit)),
      sideBySide: split?.getAttribute("data-side-by-side"),
      mobileSidebarOpen: split?.getAttribute("data-mobile-sidebar-open"),
      translationPage: viewport?.getAttribute("data-translation-ctx.page"),
      homeTransform: home ? getComputedStyle(home).transform : null,
      homePointerEvents: home ? getComputedStyle(home).pointerEvents : null
    };
  });
  assert.equal(
    translationToggleHitTest.hitInsideToggle,
    true,
    `the restored desktop translation toggle remains above the editor hit target: ${JSON.stringify(translationToggleHitTest)}`
  );
  await translationToggle.click();
  await translationLyrics.waitFor({ state: "detached" });
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
  const hiddenTranslationState = await getLyricsContext(originalLyrics);
  assert.ok(hiddenTranslationState.scrollTop > 0, `hiding active translation keeps mapped original context: ${JSON.stringify(hiddenTranslationState)}`);
  assert.equal(await translationToggle.evaluate((node) => document.activeElement === node), true, "closing translation leaves focus on the switch");
  await translationToggle.click();
  await translationLyrics.waitFor({ state: "visible" });
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
  const afterTranslationToggle = await getLyricsContext(translationLyrics);
  assertSameSelection(beforeTranslationToggle, afterTranslationToggle, "translation close and reopen");
  assert.ok(afterTranslationToggle.scrollTop > 0, `reopening translation does not reset shared scroll: ${JSON.stringify(afterTranslationToggle)}`);
  assert.equal(afterTranslationToggle.activeTestId, "translation-toggle", "reopening translation does not steal focus from the switch");

  // Start the export-limit scenario from an explicit fixture instead of
  // inheriting content from the preceding viewport interaction sequence.
  await fillExact(originalLyrics, originalEighteen);
  await fillExact(translationLyrics, translationEighteen);
  assert.equal(await originalLyrics.inputValue(), originalEighteen, "export fixture restores exactly 18 original lines");
  assert.equal(await translationLyrics.inputValue(), translationEighteen, "export fixture restores exactly 18 translated lines");
  const autoHeightLineBudget = await waitForLyricsLineBudget("18 + 18 = 36 / 36");
  assert.match(autoHeightLineBudget, /18.*18.*36 \/ 36/s);
  await ctx.page.locator('button[data-step-id="layout"]').click();
  const autoWidthToggle = ctx.page.getByRole("switch", { name: "自动宽度", exact: true });
  const autoWidthSlider = ctx.page.getByRole("slider", { name: "宽度", exact: true });
  assert.equal(await autoWidthToggle.getAttribute("aria-checked"), "true", "desktop defaults portrait auto width to enabled");
  assert.equal(await autoWidthSlider.isDisabled(), true, "automatic width disables manual width input");
  const settledAutoWidth = await waitForStableSliderValue(autoWidthSlider);
  assert.ok(settledAutoWidth >= 720 && settledAutoWidth <= 1440, `desktop auto width selects a valid measured candidate: ${settledAutoWidth}`);
  await ctx.page.locator('button[data-step-id="export"]').click();
  await waitForCompleteExportEnabled();
  assert.equal(await ctx.page.getByTestId("complete-export-button").isEnabled(), true, "36 logical lines remain exportable in auto-height mode");
  const autoHeightCard = await measureExportCard();
  assert.ok(autoHeightCard && autoHeightCard.height > 3200 && autoHeightCard.height <= 6400, `auto-height export uses the real measured card height: ${JSON.stringify(autoHeightCard)}`);
  assert.equal(autoHeightCard.hasOverflow, false, `auto-height export contains the real DOM within tolerance: ${JSON.stringify(autoHeightCard)}`);
  const autoWidthWrapMetrics = await measureExportCardOrphans();
  assert.ok(autoWidthWrapMetrics && autoWidthWrapMetrics.measuredLines === 36, `auto-width metrics cover original and translated lines: ${JSON.stringify(autoWidthWrapMetrics)}`);
  assert.equal(autoWidthWrapMetrics.severeOrphans, 0, `auto width leaves no severe body or translation orphan: ${JSON.stringify(autoWidthWrapMetrics)}`);

  const fontOverrideHandle = await ctx.page.waitForFunction((buttonSelector) => {
    const button = document.querySelector(buttonSelector);
    if (!(button instanceof HTMLButtonElement) || button.disabled) return false;

    const toastAudit = [];
    const recordToast = () => {
      for (const toast of document.querySelectorAll('[data-testid="output-failure"]')) {
        const text = toast.textContent?.trim();
        if (text && !toastAudit.includes(text)) toastAudit.push(text);
      }
    };
    const toastObserver = new MutationObserver(recordToast);
    toastObserver.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    });
    window.__desktopExportToastAudit = toastAudit;
    window.__desktopExportToastObserver = toastObserver;
    recordToast();

    try {
      Object.defineProperty(document.fonts, "status", { configurable: true, get: () => "loading" });
      const status = document.fonts.status;
      button.click();
      return { supported: status === "loading", status, buttonDisabled: button.disabled };
    } catch {
      delete document.fonts.status;
      toastObserver.disconnect();
      delete window.__desktopExportToastAudit;
      delete window.__desktopExportToastObserver;
      return { supported: false, status: document.fonts.status, buttonDisabled: button.disabled };
    }
  }, activeCompleteExportButtonSelector, { timeout: 15_000 });
  const fontOverride = await fontOverrideHandle.jsonValue();
  await fontOverrideHandle.dispose();
  assert.deepEqual(
    fontOverride,
    { supported: true, status: "loading", buttonDisabled: false },
    "test shell can simulate fonts-loading readiness on the real enabled React control"
  );
  try {
    await ctx.page.waitForFunction(
      () => window.__desktopExportToastAudit?.some((text) => /字体.*加载|加载.*字体/.test(text)),
      undefined,
      { timeout: 10_000 }
    );
    const exportToastAudit = await ctx.page.evaluate(() => window.__desktopExportToastAudit ?? []);
    assert.ok(
      exportToastAudit.some((text) => /字体.*加载|加载.*字体/.test(text)),
      `live export defense rejects fonts that are not ready: ${JSON.stringify(exportToastAudit)}`
    );
  } finally {
    await ctx.page.evaluate(() => {
      delete document.fonts.status;
      window.__desktopExportToastObserver?.disconnect();
      delete window.__desktopExportToastAudit;
      delete window.__desktopExportToastObserver;
    });
  }

  const liveMeasurementGuardHandle = await ctx.page.waitForFunction((buttonSelector) => {
    const root = document.querySelector('[data-export-card-host] [data-export-card]');
    const button = document.querySelector(buttonSelector);
    if (!(root instanceof HTMLElement) || !(button instanceof HTMLButtonElement) || button.disabled) return false;
    const previousWidth = root.style.width;
    root.style.width = "1px";
    try {
      button.click();
      return { clicked: true, measuredWidth: root.getBoundingClientRect().width };
    } finally {
      root.style.width = previousWidth;
    }
  }, activeCompleteExportButtonSelector, { timeout: 15_000 });
  const liveMeasurementGuard = await liveMeasurementGuardHandle.jsonValue();
  await liveMeasurementGuardHandle.dispose();
  assert.deepEqual(liveMeasurementGuard, { clicked: true, measuredWidth: 1 }, "live measurement guard uses the active enabled export control");
  await ctx.page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="output-failure"]')).some((toast) => (
    /计算|高度|稍候/.test(toast.textContent ?? "")
  )));

  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await fillExact(originalLyrics, `${originalEighteen}\nline 19`);
  const exceededLineBudget = await waitForLyricsLineBudget("37 / 36");
  assert.match(exceededLineBudget, /37 \/ 36/);
  await ctx.page.locator('button[data-step-id="export"]').click();
  assert.equal(await ctx.page.getByTestId("complete-export-button").isDisabled(), true, "37 logical lines disable final export");

  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await originalLyrics.fill("line one\nline two");
  await translationLyrics.fill("translation one\ntranslation two");
  await ctx.page.locator('button[data-step-id="layout"]').click();
  await ctx.page.getByTestId("lyric-card-preview").waitFor({ state: "visible" });
  const positionalCompletion = await ctx.page.locator('button[data-step-id]').evaluateAll((steps) =>
    steps.map((step) => ({ id: step.getAttribute("data-step-id"), complete: step.getAttribute("data-complete") }))
  );
  assert.deepEqual(
    positionalCompletion,
    [
      { id: "link", complete: null },
      { id: "lyrics", complete: null },
      { id: "layout", complete: null },
      { id: "font", complete: null },
      { id: "visual", complete: null },
      { id: "export", complete: null }
    ],
    "stepper never reports navigation as completed validation"
  );
  await assertExportHost("step three");

  for (const size of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 }
  ]) {
    await assertPreviewFits(size.width, size.height, false);
    await assertPreviewFits(size.width, size.height, true);
  }
  await assertExampleImportRemeasuresPreview();
  const builtInExampleAutoWidths = await assertBuiltInExamplesAutoWidth();

  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await fillExact(originalLyrics, originalEighteen);
  await fillExact(translationLyrics, translationEighteen);
  assert.equal(await originalLyrics.inputValue(), originalEighteen, "fixed-ratio fixture restores exactly 18 original lines");
  assert.equal(await translationLyrics.inputValue(), translationEighteen, "fixed-ratio fixture restores exactly 18 translated lines");
  const fixedRatioLineBudget = await waitForLyricsLineBudget("18 + 18 = 36 / 36");
  assert.match(fixedRatioLineBudget, /18.*18.*36 \/ 36/s);
  await ctx.page.locator('button[data-step-id="layout"]').click();
  await selectChoiceValue("1:1");
  await ctx.page.waitForFunction(() => document.querySelector('[data-export-card-host] [data-export-card]')?.getBoundingClientRect().height === 1080);
  const squareCard = await measureExportCard();
  assert.equal(squareCard?.hasOverflow, true, `1:1 fixed ratio exposes real overflow: ${JSON.stringify(squareCard)}`);
  await ctx.page.locator('button[data-step-id="export"]').click();
  assert.equal(await ctx.page.getByTestId("complete-export-button").isDisabled(), true, "1:1 overflow disables export");
  const squareAlert = ctx.page.getByRole("alert").filter({ hasText: "当前版式无法容纳全部歌词" });
  await squareAlert.waitFor({ state: "visible" });
  assert.match(await squareAlert.innerText(), /无法容纳|自动高度|调整排版/, "1:1 overflow shows an explicit alert");

  await ctx.page.locator('button[data-step-id="layout"]').click();
  const landscapeMode = ctx.page.locator('[role="radiogroup"][aria-label="布局模式"] [data-segment-value="landscape"]');
  await landscapeMode.click();
  await ctx.page.waitForFunction(() => document.querySelector('button[data-step-id="lyrics"]')?.getAttribute("aria-current") === "step");
  assert.equal(
    await ctx.page.locator('[data-segment-value="landscape"][aria-checked="true"]').count(),
    0,
    "36 logical lines cannot switch into landscape"
  );
  assert.equal(await originalLyrics.evaluate((node) => document.activeElement === node), true, "blocked landscape switch restores lyric focus");
  const landscapeLimitAlert = ctx.page.getByTestId("landscape-line-limit-alert");
  await landscapeLimitAlert.waitFor({ state: "visible" });
  assert.match(await landscapeLimitAlert.innerText(), /横版最多支持 12 个非空逻辑行.*当前为 36 行/s);
  assert.equal(
    await ctx.page.getByTestId("app-toast").filter({ hasText: /横版最多/ }).count(),
    0,
    "the actionable landscape limit stays in the lyrics UI instead of the transient toast stack"
  );

  const originalSix = originalEighteen.split("\n").slice(0, 6).join("\n");
  const translationSix = translationEighteen.split("\n").slice(0, 6).join("\n");
  await fillExact(originalLyrics, originalSix);
  await fillExact(translationLyrics, translationSix);
  await waitForLyricsLineBudget("6 + 6 = 12 / 36");
  await landscapeLimitAlert.waitFor({ state: "detached" });
  await ctx.page.locator('button[data-step-id="layout"]').click();
  await landscapeMode.click();
  await ctx.page.waitForFunction(() => document.querySelector('[data-segment-value="landscape"]')?.getAttribute("aria-checked") === "true");
  assert.equal(
    await ctx.page.getByRole('combobox', {name: '尺寸模式', exact: true}).count(),
    0,
    "free landscape exposes no obsolete ratio presets"
  );
  await ctx.page.locator('[data-export-card-host] [data-export-card][data-landscape-plan="ready"]').waitFor({ state: "attached" });
  const landscapeCard = await measureExportCard();
  assert.ok(landscapeCard?.width > landscapeCard?.height, `free landscape composes a horizontal canvas: ${JSON.stringify(landscapeCard)}`);
  assert.equal(landscapeCard?.hasOverflow, false, `content-measured landscape remains overflow-free: ${JSON.stringify(landscapeCard)}`);
  await ctx.page.locator('button[data-step-id="export"]').click();
  assert.equal(await ctx.page.getByTestId("complete-export-button").isDisabled(), false, "12-line free landscape can export");

  await assertAcrylicVisuals();

  await ctx.page.screenshot({ path: path.join(reportDirectory, "settings-interaction.png"), fullPage: false });
  const nativeDialogs = await readNativeDialogs();
  assert.ok(nativeDialogs.length >= 1, "document replacement and translation use Electron native dialogs");
  assert.ok(
    nativeDialogs.every((entry) => entry.type === "warning" && entry.defaultId === 1 && entry.cancelId === 1 && entry.noLink === true),
    `native confirmations retain warning icons and safe defaults: ${JSON.stringify(nativeDialogs)}`
  );
  process.stdout.write(`${JSON.stringify({
    ok: true,
    nativeDialogs,
    rendererDialogs,
    searchMock: { searches: searchRequests.length, resolves: resolveRequests.length },
    focusedViewports: focusedSizes.map(({ width, height }) => `${width}x${height}`),
    lyricsWorkspaceViewports: lyricsWorkspaceSizes.map(({ width, height }) => `${width}x${height}`),
    previewViewports: ["1366x768", "1440x900", "1920x1080"],
    visualDiagnostics: ctx.runVisualDiagnostics,
    titlebarVisualMetrics,
    titlebarPerformanceComparison: ctx.titlebarPerformanceComparison,
    lyricsInputPerformance,
    exportCards: {
      autoHeight: autoHeightCard,
      autoWidth: { width: settledAutoWidth, wrapMetrics: autoWidthWrapMetrics },
      builtInExampleAutoWidths,
      square: squareCard,
      landscape: landscapeCard
    }
  }, null, 2)}\n`);

}

export async function prepareWorkspacePreferencesFixture() {
  // Recreate the saved-defaults seam with real UI interactions. The full legacy
  // command still executes both workflows continuously in the same process.
  await ctx.page.getByTestId("settings-button").click();
  await selectSettingsSection("export");
  await selectChoiceValue("webp", ctx.page.locator('[data-settings-panel="export"]:not([hidden])'));
  await selectSettingsSection("general");
  await ctx.page.getByTestId("import-history-limit").selectOption("none");
  await expect.poll(() => ctx.page.evaluate(async () => (await window.lyricsCardDesktop.loadAppPreferences()).userSettings.defaultExportFormat)).toBe("webp");
  await selectSettingsSection("ai");
  await (await waitForVisible("ai-open-api")).click();
  // The workspace AI entry requires the endpoint and model established by the
  // preference workflow; a key alone redirects to Settings instead of the deck.
  await ctx.page.getByTestId("ai-base-url-input").fill("https://example.invalid/v1");
  await ctx.page.getByTestId("ai-model-input").fill("desktop-regression-model");
  await expect.poll(() => ctx.page.evaluate(() => window.lyricsCardDesktop.loadAISettings())).toMatchObject({
    baseUrl: "https://example.invalid/v1", model: "desktop-regression-model"
  });
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({state:"attached"});
  await expect(ctx.page.getByTestId("settings-button")).toBeFocused();
}
