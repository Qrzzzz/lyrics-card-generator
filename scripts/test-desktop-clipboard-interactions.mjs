import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";
import { installClipboardToastAudit } from "./desktop-notification-audit.mjs";
import {
  REPO_ROOT,
  selectChoiceValue,
  setDesktopWindowContentSize,
  withDesktopSession
} from "./desktop-e2e-fixture.mjs";

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

await withDesktopSession(
  {
    prefix: "lyrics-card-clipboard-test-",
    label: "desktop-clipboard",
    locale: "zh",
    captureConsoleErrors: true
  },
  async ({ app: electronApp, page, rendererErrors }) => {
    try {
      await setDesktopWindowContentSize(electronApp, page, 1280, 900);

      const songImport = page.getByTestId("song-import-aside");
      await songImport.getByTestId("song-info-toggle").click();
      const songEditor = songImport.getByTestId("song-info-editor");
      await songEditor.waitFor({ state: "visible" });
      await songEditor.locator('input[type="file"]').setInputFiles({
        name: "clipboard-local-cover.png",
        mimeType: "image/png",
        buffer: tinyPng
      });
      const saveSong = songEditor.getByTestId("song-info-save");
      await saveSong.waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const save = document.querySelector('[data-testid="song-info-save"]');
        return save instanceof HTMLButtonElement && !save.disabled;
      });
      await saveSong.click();
      await songImport.getByTestId("song-info-summary").waitFor({ state: "visible" });

      await page.locator('button[data-step-id="export"]').click();
      const exportPanel = page.locator('[data-testid="export-settings-panel"][data-active="true"]');
      await exportPanel.waitFor({ state: "visible", timeout: 15_000 });
      await selectChoiceValue(page, "webp", exportPanel);
      await selectChoiceValue(page, "high", exportPanel);

      const copyImageButton = exportPanel.getByTestId("copy-image-button");
      await page.waitForFunction(() => {
        const button = document.querySelector('[data-testid="export-settings-panel"][data-active="true"] [data-testid="copy-image-button"]');
        return button instanceof HTMLButtonElement && !button.disabled;
      }, undefined, { timeout: 15_000 });
      assert.match(await copyImageButton.textContent() ?? "", /复制图片/, "copy action has a visible localized label");

      const card = page.locator('[data-export-card-host] [data-export-card="true"]').first();
      const cardSize = await card.evaluate((element) => ({ width: element.offsetWidth, height: element.offsetHeight }));
      const coverSource = await card.locator('[data-card-album-cover="true"] img').getAttribute("src");
      assert.match(coverSource ?? "", /^blob:/, "desktop regression exercises an uploaded local blob cover");

      await electronApp.evaluate(({ clipboard }) => clipboard.clear());
      await page.evaluate(installClipboardToastAudit);
      await copyImageButton.click();
      await expect.poll(() => electronApp.evaluate(({ clipboard }) => {
        const image = clipboard.readImage();
        return { empty: image.isEmpty(), size: image.getSize() };
      }), { timeout: 30_000, message: "copy writes the selected raster to the native clipboard" }).toEqual({
        empty: false,
        size: { width: cardSize.width * 2, height: cardSize.height * 2 }
      });
      await expect.poll(() => page.evaluate(() => window.__clipboardToastHistory.includes("图片已复制到剪贴板")),
        { timeout: 15_000, message: "copy reports success after the native write" }).toBe(true);

      const clipboardImage = await electronApp.evaluate(({ clipboard }) => {
        const image = clipboard.readImage();
        return { empty: image.isEmpty(), size: image.getSize() };
      });
      assert.equal(clipboardImage.empty, false, "copy writes a native image instead of clipboard text");
      assert.deepEqual(
        clipboardImage.size,
        { width: cardSize.width * 2, height: cardSize.height * 2 },
        "copy uses PNG at the selected high-quality pixel ratio"
      );
      assert.equal(
        await exportPanel.locator('.choice-dropdown[data-choice-values="png webp jpg"]').getByRole("combobox").getAttribute("data-choice-value"),
        "webp",
        "copy keeps the selected download format unchanged"
      );
      assert.deepEqual(rendererErrors, [], `copy flow has no renderer errors: ${JSON.stringify(rendererErrors)}`);

      process.stdout.write(
        `[desktop-clipboard] copied ${clipboardImage.size.width}x${clipboardImage.size.height} PNG from a local cover; WebP download selection preserved.\n`
      );
    } catch (error) {
      console.error("clipboard-diagnostic", {
        native: await electronApp.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), empty: clipboard.readImage().isEmpty() })).catch(() => null),
        toasts: await page.evaluate(() => window.__clipboardToastHistory).catch(() => null)
      });
      const evidence = path.join(REPO_ROOT, "output/playwright", `desktop-clipboard-${Date.now()}`);
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, "failure.png") }).catch(() => {});
      await writeFile(path.join(evidence, "observation.json"), JSON.stringify({
        scenario: "native-clipboard-with-local-cover", expected: { nativeImage: true, successNotice: true },
        actual: await electronApp.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), empty: clipboard.readImage().isEmpty() })).catch(() => null),
        notices: await page.evaluate(() => window.__clipboardToastEvents || []).catch(() => [])
      }, null, 2));
      throw error;
    }
  }
);
