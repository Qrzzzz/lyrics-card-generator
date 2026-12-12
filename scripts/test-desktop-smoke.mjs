import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import sharp from "sharp";
import { prepareEditorLanguage } from "./editor-language-test-helpers.mjs";
import { closeElectronApplication } from "./electron-test-lifecycle.mjs";

const profile = await mkdtemp(path.join(tmpdir(), "lyrics-card-smoke-"));
const lyrics = "\n  First line\n\n尾行🙂\n";
const translation = "第一行\nLast line\n";
let app;

async function launch() {
  app = await electron.launch({
    executablePath: path.resolve("release/win-unpacked/Lyrics Card Generator.exe"),
    env: { ...process.env, LYRICS_CARD_TEST_USER_DATA: profile },
    timeout: 60_000
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  await prepareEditorLanguage(page, "en");
  return page;
}

async function importSong(page) {
  // Keep provider availability out of the packaged editor check.
  await page.route("**/api/search-song", async (route) => {
    const keyword = route.request().postDataJSON().keyword;
    await route.fulfill({ json: { ok: true, data: [{ source: "netease", id: "81234", title: keyword, artist: "Autosave Artist",
      artists: ["Autosave Artist"], album: "Test Album", durationMs: 120000, pageUrl: "https://music.163.com/song?id=81234" }] } });
  });
  await page.route("**/api/resolve-searched-song", (route) => route.fulfill({ json: { ok: true, data: {
    song: { source: "netease", title: "Autosave Song", artist: "Autosave Artist", album: "Test Album", originalUrl: "https://music.163.com/song?id=81234" },
    lyrics: "Original first line\nOriginal second line", lyricSource: "netease" } } }));
  await page.getByTestId("song-search-primary").getByRole("combobox").fill("Autosave Song");
  await page.getByTestId("song-search-listbox").getByRole("option").first().click();
  await page.getByTestId("stepper-next-button").click();
  await expect(page.getByTestId("lyrics-editor-original")).toHaveValue("Original first line\nOriginal second line");
}

async function exportCard(page) {
  // The persistent draft recovery notice can cover export controls on smaller screens.
  await page.addLocatorHandler(page.locator('[data-notification-id^="restored-"]'), async notice => {
    await notice.getByRole("button", { name: "Dismiss notification" }).click();
  });
  const file = path.join(profile, "card.png");
  await app.evaluate(({ BrowserWindow }, target) => {
    BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(target);
      item.once("done", (_event, state) => { globalThis.downloadState = state; });
    });
  }, file);
  await page.locator('button[data-step-id="export"]').click();
  const panel = page.getByTestId("export-settings-panel");
  await panel.getByTestId("complete-export-button").click();
  await expect.poll(() => app.evaluate(() => globalThis.downloadState), { timeout: 45_000 }).toBe("completed");
  const bytes = await readFile(file);
  assert.equal((await sharp(bytes).metadata()).format, "png");
  const { channels } = await sharp(bytes).stats();
  assert.ok(channels.slice(0, 3).some(channel => channel.min !== channel.max), "export must not be blank");
}

try {
  const page = await launch();
  const security = await app.evaluate(({ BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { sandbox: prefs.sandbox, isolated: prefs.contextIsolation, node: prefs.nodeIntegration };
  });
  assert.deepEqual(security, { sandbox: true, isolated: true, node: false });

  await importSong(page);
  await page.getByTestId("lyrics-editor-original").fill(lyrics);
  await page.getByTestId("lyrics-sidebar-tab-translation").click();
  await page.getByRole("switch", { name: "Enable Translation", exact: true }).click();
  await page.getByTestId("lyrics-editor-translation").fill(translation);

  // A normal close must flush edits even if background saving is still pending.
  await Promise.all([
    app.waitForEvent("close", { timeout: 30_000 }),
    page.evaluate(() => window.lyricsCardDesktop.closeWindow())
  ]);
  app = undefined;
  const restored = await launch();
  await expect(restored.getByTestId("lyrics-editor-original")).toHaveValue(lyrics);
  await expect(restored.getByTestId("lyrics-editor-translation")).toHaveValue(translation);
  await exportCard(restored);
  console.log("Packaged import, draft recovery and image export passed");
} finally {
  await closeElectronApplication(app);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
