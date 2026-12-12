import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";
import { prepareEditorLanguage, selectChoiceValue, withDesktopSession } from "./desktop-e2e-fixture.mjs";

// This opt-in acceptance observes real Windows changes. It never changes the OS
// theme, nativeTheme.themeSource or Chromium media preferences to fake a pass.
if (!process.argv.includes("--interactive")) throw Error("Run with --interactive and switch Windows Colors when prompted");

const samples = [];

async function instrumentMaterial(app, page) {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const apply = win.setBackgroundMaterial.bind(win);
    globalThis.__systemAppearanceMaterials = [];
    win.setBackgroundMaterial = (value) => { globalThis.__systemAppearanceMaterials.push(value); return apply(value); };
  });
  await page.emulateMedia({ colorScheme: null, forcedColors: null });
  await prepareEditorLanguage(page, "en");
}

await withDesktopSession(
  {
    prefix: "lyrics-system-appearance-",
    label: "system-appearance",
    reportDir: "output/playwright/v6.8.3/native-system-appearance"
  },
  async (session) => {
    await instrumentMaterial(session.app, session.page);
    const native = () => session.app.evaluate(({ nativeTheme, BrowserWindow }) => ({
      dark: nativeTheme.shouldUseDarkColors, source: nativeTheme.themeSource,
      highContrast: nativeTheme.shouldUseHighContrastColors,
      material: globalThis.__systemAppearanceMaterials.at(-1) ?? null,
      background: BrowserWindow.getAllWindows()[0].getBackgroundColor()
    }));
    const sample = async (label, dark, acrylic) => {
      const main = await native();
      assert.equal(main.source, "system");
      assert.equal(main.dark, dark);
      assert.equal(main.material, acrylic ? "acrylic" : "none");
      await expect(session.page.locator(".app-shell")).toHaveAttribute("data-ui-theme", `${dark ? "dark" : "light"}${acrylic ? "-acrylic" : ""}`);
      const renderer = await session.page.evaluate(() => ({ dark: matchMedia("(prefers-color-scheme: dark)").matches, forcedColors: matchMedia("(forced-colors: active)").matches, theme: document.body.dataset.uiTheme }));
      assert.equal(renderer.dark, dark);
      const saved = await session.page.evaluate(() => window.lyricsCardDesktop.loadAppPreferences());
      assert.equal(saved.userSettings.uiThemeMode, "system");
      assert.equal(saved.userSettings.uiAcrylicEnabled, acrylic);
      samples.push({ label, native: main, renderer });
      await session.page.screenshot({ path: path.join(session.reportDirectory, `${label}.png`) });
      await session.writeReportJson("acceptance.json", { complete: false, samples });
    };
    const awaitOs = async (label, dark, acrylic) => {
      console.log(`AWAIT_OS ${label}: set Windows Colors to ${dark ? "dark" : "light"}`);
      await expect.poll(async () => (await native()).dark, { timeout: 300_000, intervals: [500] }).toBe(dark);
      await sample(label, dark, acrylic);
    };
    const appearance = async () => {
      await session.page.getByTestId("settings-button").click();
      await session.page.getByTestId("settings-tab-appearance").click();
    };

    assert.equal((await native()).dark, true, "Start from the original Windows dark setting so final restoration is explicit");
    await appearance();
    await selectChoiceValue(session.page, "system");
    await session.page.getByTestId("settings-close-button").click();
    await session.page.locator('[data-step-id="export"]').click();
    await expect(session.page.getByTestId("complete-export-button")).toBeEnabled();
    const card = session.page.locator('[data-export-card-host] [data-export-card="true"]').first();
    const before = await card.evaluate((node) => node.outerHTML);
    await sample("initial-dark", true, false);
    await session.page.locator('[data-step-id="lyrics"]').click();
    await session.page.getByTestId("lyrics-command-search").click();
    await session.page.getByTestId("lyrics-tool-query").fill("settings");
    const lightToken = () => session.page.getByTestId("lyrics-tool-palette").evaluate((node) => getComputedStyle(node).getPropertyValue("--app-text-primary"));
    const darkToken = await lightToken();
    await awaitOs("system-light", false, false);
    await expect.poll(lightToken).not.toBe(darkToken);
    await expect(session.page.getByTestId("lyrics-tool-query")).toHaveValue("settings");
    await awaitOs("system-dark", true, false);
    await expect.poll(lightToken).toBe(darkToken);
    await session.page.keyboard.press("Escape");
    await expect(session.page.getByTestId("lyrics-tool-palette")).toHaveCount(0);
    assert.equal(await card.evaluate((node) => node.outerHTML), before, "real system changes preserve the complete card markup");
    await appearance();
    await session.page.getByRole("switch", { name: /^Acrylic effect/ }).click();
    await session.page.getByTestId("settings-close-button").click();
    await sample("acrylic-dark", true, true);
    await awaitOs("acrylic-light", false, true);
    await awaitOs("restored-os-dark", true, true);
    await session.relaunch("system-appearance-restart");
    await instrumentMaterial(session.app, session.page);
    await sample("restart-system-dark", true, true);
    await session.writeReportJson("acceptance.json", { complete: true, osThemeRestored: "dark", samples, checks: ["native-theme-source-system", "real-os-dark-light-dark", "open-portal-live-tokens", "export-card-unchanged", "acrylic-variants", "durable-restart"] });
    console.log("Native system appearance acceptance passed; OS restored to dark");
  }
);
