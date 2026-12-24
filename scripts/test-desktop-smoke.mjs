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
  // Leave the restored-draft message visible throughout navigation and export.
  const notice = page.locator('[data-notification-id^="restored-"]');
  await expect(notice).toBeVisible();
  const noticeActions = notice.getByRole("button");
  await expect(noticeActions).toHaveCount(2);
  for (const action of await noticeActions.all()) {
    await expect(action).toHaveCSS("border-width", "0px");
    await expect(action).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  const layoutStep = page.locator('button[data-step-id="layout"]');
  await layoutStep.click();
  await expect(layoutStep).toHaveAttribute("aria-current", "step");
  const rail = page.locator(".stepper-grid");
  await expect(rail.getByRole("button")).toHaveCount(6);
  await expect(layoutStep.locator(".step-current")).toHaveCSS("opacity", "1");
  await expect(rail.locator(".step-glint")).not.toHaveCount(0);
  await expect.poll(() => rail.locator(".step-glint").evaluateAll((lights) =>
    lights.every((light) => getComputedStyle(light).opacity === "0")
  )).toBe(true);
  const workspace = page.getByTestId("preview-workbench-viewport");
  await expect(workspace).toBeVisible();
  const reflection = workspace.locator(".workspace-reflection");
  const settings = workspace.getByTestId("preview-workbench-settings-transition");
  const preview = workspace.locator('[data-workbench-panel="preview"]');
  // The numeral fills slightly before the companion pane finishes moving.
  await expect(preview).toHaveCSS("transform", "none");
  await expect(reflection).toHaveCSS("opacity", "0");
  await preview.evaluate((node) => node.setAttribute("data-motion-probe", "stable"));
  const before = await preview.boundingBox();
  for (const [id, direction] of [["font", "forward"], ["layout", "backward"]]) {
    await rail.locator(`[data-step-id="${id}"]`).click();
    const active = settings.locator(`[data-settings-step-id="${id}"]`);
    await expect(active).toHaveAttribute("data-step-direction", direction);
    await expect(settings.locator("[data-settings-step-id]")).toHaveCount(1);
    await expect(active).toHaveCSS("mask-image", "none");
    await expect(active).toHaveCSS("transform", "none");
    await expect(reflection).toHaveCSS("opacity", "0");
    await expect(preview).toHaveAttribute("data-motion-probe", "stable");
    const after = await preview.boundingBox();
    assert.ok(before && after && Math.abs(before.x - after.x) < 1 && Math.abs(before.width - after.width) < 1);
  }
  await expect.poll(async () => {
    const [message, panel] = await Promise.all([notice.boundingBox(), workspace.boundingBox()]);
    return message && panel && message.y + message.height <= panel.y;
  }).toBe(true);
  const file = path.join(profile, "card.png");
  await app.evaluate(({ BrowserWindow }, target) => {
    BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(target);
      item.once("done", (_event, state) => { globalThis.downloadState = state; });
    });
  }, file);
  await page.locator('button[data-step-id="export"]').click();
  await expect(rail.locator('[data-step-id="export"] .step-current')).toHaveCSS("opacity", "1");
  await expect(layoutStep.locator(".step-current")).toHaveCSS("opacity", "0");
  await expect(reflection).toHaveCSS("opacity", "0");
  await expect(preview).toHaveAttribute("data-motion-probe", "stable");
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
