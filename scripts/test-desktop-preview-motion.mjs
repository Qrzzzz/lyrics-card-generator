import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";
import { withDesktopSession } from "./desktop-e2e-fixture.mjs";

const version = JSON.parse(await readFile("package.json", "utf8")).version;

await withDesktopSession(
  {
    prefix: "lyrics-preview-motion-",
    label: "preview-motion",
    reportDir: `output/playwright/v${version}`,
    locale: "en"
  },
  async (session) => {
    const preference = () => session.page.evaluate(async () => (await window.lyricsCardDesktop.loadAppPreferences()).userSettings.previewMotionEnabled);
    await session.page.getByTestId("settings-button").click();
    await session.page.getByTestId("settings-tab-appearance").click();
    const toggle = session.page.getByTestId("preview-motion-toggle");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const sparkToggle = session.page.getByTestId("click-spark-toggle");
    await expect(sparkToggle).toHaveAttribute("aria-checked", "true");
    await sparkToggle.click();
    await toggle.click();
    await expect.poll(preference).toBe(false);
    await session.page.screenshot({ path: path.join(session.reportDirectory, "native-setting.png") });
    await session.page.getByTestId("settings-close-button").click();
    await session.relaunch("preview-motion-restart");
    assert.equal(await preference(), false);
    assert.equal(await session.page.evaluate(async () => (await window.lyricsCardDesktop.loadAppPreferences()).userSettings.sparkCursorEnabled), false);
    await session.page.locator('[data-step-id="layout"]').click();
    await expect(session.page.getByTestId("lyric-card-preview-pressure")).toHaveAttribute("data-pressure-enabled", "false");
    await session.page.screenshot({ path: path.join(session.reportDirectory, "native-restored.png") });
    console.log("Native preview motion preference saved to desktop storage and restored after process restart");
  }
);
