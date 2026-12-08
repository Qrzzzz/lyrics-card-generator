import assert from "node:assert/strict";
import path from "node:path";
import { documentLanguageForLocale, resolvePreferredLocale } from "../lib/locale-language.ts";
import { prepareEditorLanguage, withDesktopSession } from "./desktop-e2e-fixture.mjs";

await withDesktopSession(
  {
    prefix: "lyrics-card-language-startup-",
    label: "desktop-language",
    reportDir: "output/playwright/desktop-language",
    waitPreferences: true
  },
  async (session) => {
    const { app, page, reportDirectory, rendererErrors } = session;
    const nativeLanguages = await app.evaluate(({ app: nativeApp }) => nativeApp.getPreferredSystemLanguages());
    const expectedLocale = resolvePreferredLocale(nativeLanguages);
    const bridgedLanguages = await page.evaluate(() => window.lyricsCardDesktop.getPreferredSystemLanguages());
    assert.deepEqual(bridgedLanguages, nativeLanguages, "the sandboxed renderer receives the actual OS language preference list");
    assert.equal(await page.locator("html").getAttribute("lang"), documentLanguageForLocale(expectedLocale));
    const savedStartup = await page.evaluate(() => window.lyricsCardDesktop.loadAppPreferences());
    assert.equal(savedStartup.locale, expectedLocale, "first startup persists the detected language without a prompt");
    await page.waitForFunction(() => !document.querySelector('[data-testid="editor-surface"]')?.inert);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    await page.screenshot({ path: path.join(reportDirectory, "first-start.png") });

    // Exercise all six choices through Settings after the first-launch entry point is removed.
    for (const locale of ["zh", "zh-TW", "en", "fr", "ja", "es"]) {
      await prepareEditorLanguage(page, locale);
      assert.equal((await page.evaluate(() => window.lyricsCardDesktop.loadAppPreferences())).locale, locale);
    }
    const manualLocale = expectedLocale === "es" ? "ja" : "es";
    await prepareEditorLanguage(page, manualLocale);
    const restarted = await session.relaunch("desktop-language-before-restart");
    assert.equal(await restarted.page.locator("html").getAttribute("lang"), documentLanguageForLocale(manualLocale), "manual selection survives a complete application restart");
    assert.equal((await restarted.page.evaluate(() => window.lyricsCardDesktop.loadAppPreferences())).locale, manualLocale);
    assert.deepEqual(rendererErrors, [], "startup and language changes produce no renderer exceptions");
    await restarted.page.screenshot({ path: path.join(reportDirectory, "saved-language-restart.png") });
    const result = { ok: true, nativeLanguages, expectedLocale, manualLocale, languageChoices: 6, rendererErrors };
    await session.writeReportJson("result.json", result);
    console.log(JSON.stringify(result, null, 2));
  }
);
