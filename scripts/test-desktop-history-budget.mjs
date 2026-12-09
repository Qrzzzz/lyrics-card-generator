import assert from "node:assert/strict";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";
import budgets from "../shared/resource-budgets.json" with { type: "json" };
import preferencesModule from "../dist-electron/electron/user-preferences.js";
import { withDesktopSession } from "./desktop-e2e-fixture.mjs";

const CASES = [
  { locale: "en", retryLabel: "Try again" },
  { locale: "zh", retryLabel: "重试" }
];

for (const { locale, retryLabel } of CASES) {
  let filePath = "";
  const backup = JSON.stringify({ schemaVersion: 2, records: [] });
  await withDesktopSession(
    {
      prefix: "lyrics-history-budget-",
      label: "history-budget",
      reportDir: "output/playwright/history-budget",
      exitOnClose: true,
      beforeLaunch: async ({ profile }) => {
        filePath = path.join(profile, "app-data/import-history.json");
        await mkdir(path.dirname(filePath), { recursive: true });
        const handle = await open(filePath, "w");
        try { await handle.truncate(budgets.history.documentBytes + 1); } finally { await handle.close(); }
        await writeFile(`${filePath}.bak`, backup);
        await writeFile(
          path.join(profile, "app-preferences.json"),
          JSON.stringify(preferencesModule.normalizeStoredPreferences({ locale, userSettings: { firstLaunchLanguageSelected: true } }))
        );
      }
    },
    async ({ app, page, reportDirectory, rendererErrors }) => {
      await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-save-state", "error", { timeout: 30_000 });
      const notice = page.getByTestId("app-notification").filter({ hasText: "64 MiB" });
      await expect(notice).toBeVisible();
      await expect(notice).toContainText("app-data/import-history.json");
      await expect(notice.getByRole("button", { name: retryLabel, exact: true })).toBeVisible();
      await expect.poll(() => notice.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
      })).toBe(true);
      await page.screenshot({ path: path.join(reportDirectory, `${locale}.png`), fullPage: true });
      assert.equal((await stat(filePath)).size, budgets.history.documentBytes + 1, "oversized native profile remains untouched");
      assert.equal(await readFile(`${filePath}.bak`, "utf8"), backup);
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
      assert.deepEqual(rendererErrors, []);
      console.log(`Native history budget notice passed: ${locale}, bounded startup, preserved primary/backup, one window.`);
    }
  );
}
