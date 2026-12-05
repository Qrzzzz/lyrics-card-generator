import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { _electron as electron } from "playwright";
import { expect } from "@playwright/test";
import { ctx, reportDirectory, titlebarVisualMetrics } from "./context.mjs";
import {
  selectChoiceValue,
  selectSettingsSection,
  setNativeDialogDecision,
  setWindowSize,
  waitForVisible
} from "./helpers.mjs";

export async function selectVisualTheme(mode, acrylicEnabled) {
  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await waitForVisible("settings-surface");
  await selectSettingsSection("appearance");
  const panel = ctx.page.locator('[data-settings-panel="appearance"]:not([hidden])');
  await selectChoiceValue(mode, panel);
  const acrylicToggle = panel.getByRole("switch").first();
  if ((await acrylicToggle.getAttribute("aria-checked") === "true") !== acrylicEnabled) {
    await acrylicToggle.click();
  }
  const expectedTheme = acrylicEnabled ? `${mode}-acrylic` : mode;
  await ctx.page.waitForFunction(
    (theme) => document.querySelector('.app-shell')?.getAttribute('data-ui-theme') === theme,
    expectedTheme
  );
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => {
    const surface = document.querySelector('[data-testid="settings-surface"][data-surface-state="closed"]');
    if (!(surface instanceof HTMLElement)) return false;
    const transform = new DOMMatrixReadOnly(getComputedStyle(surface).transform);
    return transform.m41 >= surface.getBoundingClientRect().width - 1;
  }, undefined, { timeout: 5_000 });
}

export async function analyzeTitlebarVisualEffect(theme) {
  const effect = ctx.page.getByTestId("titlebar-gradual-blur");
  await effect.waitFor({ state: "visible" });
  const geometry = await ctx.page.evaluate(() => {
    const toRect = (element) => {
      if (!(element instanceof HTMLElement)) return null;
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height, left: rect.left, right: rect.right };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      titlebar: toRect(document.querySelector(".desktop-titlebar")),
      effect: toRect(document.querySelector('[data-testid="titlebar-gradual-blur"]')),
      rail: toRect(document.querySelector(".lyrics-stepper-rail")),
      content: toRect(document.querySelector(".lyrics-stepper-content"))
    };
  });
  assert.ok(geometry.titlebar && geometry.effect && geometry.rail && geometry.content, `${theme} exposes measurable titlebar and content geometry`);
  assert.ok(Math.abs(geometry.titlebar.bottom - 48) <= 0.5, `${theme} keeps the measured 48px titlebar edge`);
  assert.ok(geometry.rail.top > geometry.titlebar.bottom, `${theme} places the Stepper rail below the titlebar edge`);
  assert.ok(geometry.effect.bottom >= geometry.titlebar.bottom + 20, `${theme} keeps a short progressive fade below the titlebar`);
  assert.ok(geometry.effect.bottom <= geometry.titlebar.bottom + 24.5, `${theme} releases normal content within 24px below the titlebar`);

  const clip = {
    x: 0,
    y: 0,
    width: Math.floor(geometry.viewport.width),
    height: Math.min(Math.ceil(geometry.effect.bottom + 36), Math.floor(geometry.viewport.height))
  };
  const prefix = `titlebar-${theme}`;
  await effect.evaluate((element) => {
    element.style.visibility = "hidden";
  });
  await ctx.page.waitForTimeout(180);
  const offBuffer = await ctx.page.screenshot({
    path: path.join(reportDirectory, `${prefix}-effect-off.png`),
    clip
  });
  const originalBackdropFilter = await effect.evaluate((element) => {
    element.style.removeProperty("visibility");
    const original = {
      backdropFilter: element.style.getPropertyValue("backdrop-filter"),
      webkitBackdropFilter: element.style.getPropertyValue("-webkit-backdrop-filter")
    };
    element.style.setProperty("backdrop-filter", "none");
    element.style.setProperty("-webkit-backdrop-filter", "none");
    return original;
  });
  await ctx.page.waitForTimeout(180);
  const blurOffBuffer = await ctx.page.screenshot({
    path: path.join(reportDirectory, `${prefix}-blur-off.png`),
    clip
  });
  await effect.evaluate((element, original) => {
    element.style.setProperty("backdrop-filter", original.backdropFilter);
    element.style.setProperty("-webkit-backdrop-filter", original.webkitBackdropFilter);
  }, originalBackdropFilter);
  await ctx.page.waitForTimeout(180);
  const onBuffer = await ctx.page.screenshot({
    path: path.join(reportDirectory, `${prefix}-effect-on.png`),
    clip
  });
  await ctx.page.screenshot({ path: path.join(reportDirectory, `${prefix}-final.png`), fullPage: false });

  const images = {
    off: offBuffer.toString("base64"),
    blurOff: blurOffBuffer.toString("base64"),
    on: onBuffer.toString("base64")
  };
  const metrics = await ctx.page.evaluate(async ({ images: encoded, geometry: measured, clip: crop }) => {
    const loadImage = (base64) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not decode titlebar comparison screenshot"));
      image.src = `data:image/png;base64,${base64}`;
    });
    const [offImage, blurOffImage, onImage] = await Promise.all([
      loadImage(encoded.off),
      loadImage(encoded.blurOff),
      loadImage(encoded.on)
    ]);
    if (
      offImage.width !== onImage.width || offImage.height !== onImage.height ||
      blurOffImage.width !== onImage.width || blurOffImage.height !== onImage.height
    ) {
      throw new Error("Titlebar comparison screenshots have different dimensions");
    }
    const canvas = document.createElement("canvas");
    canvas.width = onImage.width;
    canvas.height = onImage.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas is unavailable for titlebar comparison");
    context.drawImage(offImage, 0, 0);
    const offPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(blurOffImage, 0, 0);
    const blurOffPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(onImage, 0, 0);
    const onPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const scaleX = canvas.width / crop.width;
    const scaleY = canvas.height / crop.height;
    const luma = (pixels, offset) => 0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2];
    const stripWidth = Math.max(2, Math.round(24 * scaleX));
    const rowLuma = (pixels, y) => {
      let total = 0;
      let count = 0;
      for (const [start, end] of [[0, stripWidth], [canvas.width - stripWidth, canvas.width]]) {
        for (let x = start; x < end; x += 1) {
          total += luma(pixels, (y * canvas.width + x) * 4);
          count += 1;
        }
      }
      return total / count;
    };
    const offRows = Array.from({ length: canvas.height }, (_, y) => rowLuma(offPixels, y));
    const onRows = Array.from({ length: canvas.height }, (_, y) => rowLuma(onPixels, y));
    const effectRows = onRows.map((value, y) => Math.abs(value - offRows[y]));
    const cssRow = (value) => Math.max(0, Math.min(canvas.height - 1, Math.round((value - crop.y) * scaleY)));
    const startY = cssRow(measured.titlebar.bottom - 4);
    const endY = cssRow(measured.effect.bottom);
    let rgbDifference = 0;
    let blurRgbDifference = 0;
    let rgbSamples = 0;
    for (let y = startY; y <= endY; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const offset = (y * canvas.width + x) * 4;
        rgbDifference += Math.abs(onPixels[offset] - offPixels[offset]);
        rgbDifference += Math.abs(onPixels[offset + 1] - offPixels[offset + 1]);
        rgbDifference += Math.abs(onPixels[offset + 2] - offPixels[offset + 2]);
        blurRgbDifference += Math.abs(onPixels[offset] - blurOffPixels[offset]);
        blurRgbDifference += Math.abs(onPixels[offset + 1] - blurOffPixels[offset + 1]);
        blurRgbDifference += Math.abs(onPixels[offset + 2] - blurOffPixels[offset + 2]);
        rgbSamples += 3;
      }
    }
    const adjacentSteps = [];
    for (let y = startY + 1; y <= endY; y += 1) adjacentSteps.push(Math.abs(effectRows[y] - effectRows[y - 1]));
    const boundaryCenter = cssRow(measured.titlebar.bottom);
    const boundaryGradients = [];
    for (let y = Math.max(1, boundaryCenter - Math.ceil(3 * scaleY)); y <= Math.min(canvas.height - 1, boundaryCenter + Math.ceil(3 * scaleY)); y += 1) {
      boundaryGradients.push(Math.abs(onRows[y] - onRows[y - 1]));
    }
    const terminalStart = Math.max(startY, endY - Math.ceil(8 * scaleY));
    const terminalRows = effectRows.slice(terminalStart, endY + 1);
    const sampleDifference = (cssY) => effectRows[cssRow(cssY)];
    return {
      image: { width: canvas.width, height: canvas.height, scaleX, scaleY },
      meanRgbDifference: rgbDifference / rgbSamples,
      blurMeanRgbDifference: blurRgbDifference / rgbSamples,
      peakRowDifference: Math.max(...effectRows.slice(startY, endY + 1)),
      transitionRowDifference: sampleDifference(
        Math.min(measured.effect.bottom - 10, measured.titlebar.bottom + 8)
      ),
      terminalRowDifference: terminalRows.reduce((sum, value) => sum + value, 0) / terminalRows.length,
      maxAdjacentEffectStep: Math.max(...adjacentSteps),
      maxBoundaryLumaGradient: Math.max(...boundaryGradients)
    };
  }, { images, geometry, clip });

  const comparisonDataUrl = await ctx.page.evaluate(async ({ images: encoded }) => {
    const loadImage = (base64) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = `data:image/png;base64,${base64}`;
    });
    const [offImage, onImage] = await Promise.all([loadImage(encoded.off), loadImage(encoded.on)]);
    const labelHeight = 36;
    const canvas = document.createElement("canvas");
    canvas.width = offImage.width + onImage.width;
    canvas.height = Math.max(offImage.height, onImage.height) + labelHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable for titlebar comparison board");
    context.fillStyle = "#111827";
    context.fillRect(0, 0, canvas.width, labelHeight);
    context.fillStyle = "#ffffff";
    context.font = "600 20px sans-serif";
    context.fillText("EFFECT OFF", 16, 25);
    context.fillText("EFFECT ON", offImage.width + 16, 25);
    context.drawImage(offImage, 0, labelHeight);
    context.drawImage(onImage, offImage.width, labelHeight);
    return canvas.toDataURL("image/png");
  }, { images });
  await writeFile(
    path.join(reportDirectory, `${prefix}-comparison.png`),
    Buffer.from(comparisonDataUrl.replace(/^data:image\/png;base64,/, ""), "base64")
  );

  if (theme.endsWith("-acrylic")) {
    assert.ok(
      metrics.meanRgbDifference >= 0.4,
      `${theme} short enabled effect differs measurably from disabled: ${JSON.stringify(metrics)}`
    );
    assert.ok(
      metrics.blurMeanRgbDifference >= 0.05,
      `${theme} wrapper backdrop-filter measurably changes pixels beyond the unchanged veil: ${JSON.stringify(metrics)}`
    );
    const minimumTransitionRowDifference = 0.15 * Math.min(2, metrics.image.scaleY);
    assert.ok(
      metrics.transitionRowDifference >= minimumTransitionRowDifference,
      `${theme} effect remains measurable inside the short edge transition at ${metrics.image.scaleY}x: ${JSON.stringify(metrics)}`
    );
  }
  assert.ok(
    metrics.terminalRowDifference <= Math.max(1.2, metrics.peakRowDifference * 0.32),
    `${theme} effect decays near its lower edge instead of ending as a hard band: ${JSON.stringify(metrics)}`
  );
  assert.ok(
    metrics.maxAdjacentEffectStep <= Math.max(4.5, metrics.peakRowDifference * 0.38),
    `${theme} effect contribution has no single-row luminance jump: ${JSON.stringify(metrics)}`
  );
  assert.ok(metrics.maxBoundaryLumaGradient <= 7, `${theme} titlebar edge has no visible one-line luminance seam: ${JSON.stringify(metrics)}`);
  titlebarVisualMetrics.push({ theme, geometry, metrics });
}

export async function assertTitlebarWindowInteractions(style = "traffic-lights") {
  await setWindowSize(1000, 700);
  const titlebar = ctx.page.locator(".desktop-titlebar");
  const effect = ctx.page.getByTestId("titlebar-gradual-blur");
  const buttons = [
    ctx.page.locator(style === "windows" ? ".desktop-titlebar__button--close" : ".traffic-light--close"),
    ctx.page.locator(style === "windows" ? ".desktop-titlebar__button--minimize" : ".traffic-light--minimize"),
    ctx.page.locator(style === "windows" ? ".desktop-titlebar__button--maximize" : ".traffic-light--maximize")
  ];
  const stacking = await ctx.page.evaluate(() => {
    const bar = document.querySelector(".desktop-titlebar");
    const visualEffect = document.querySelector('[data-testid="titlebar-gradual-blur"]');
    const brand = document.querySelector(".desktop-titlebar__brand");
    if (!(bar instanceof HTMLElement) || !(visualEffect instanceof HTMLElement) || !(brand instanceof HTMLElement)) return null;
    return {
      dragRegion: getComputedStyle(bar).getPropertyValue("-webkit-app-region"),
      effectPointerEvents: getComputedStyle(visualEffect).pointerEvents,
      effectZIndex: Number(getComputedStyle(visualEffect).zIndex),
      brandZIndex: Number(getComputedStyle(brand).zIndex)
    };
  });
  assert.deepEqual(
    stacking,
    { dragRegion: "drag", effectPointerEvents: "none", effectZIndex: 0, brandZIndex: 2 },
    "titlebar effect stays below sharp brand content and does not intercept the drag region"
  );
  for (const button of buttons) {
    await button.click({ trial: true });
    assert.equal(
      await button.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
          && getComputedStyle(node).getPropertyValue("-webkit-app-region") === "no-drag";
      }),
      true,
      `${style} window buttons remain clickable outside the drag region`
    );
  }

  await buttons[2].click();
  await ctx.page.waitForFunction(() => document.body.dataset.windowMaximized === "true");
  assert.equal(
    await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()),
    true,
    `${style} maximize button maximizes the native window`
  );
  await buttons[2].click();
  await ctx.page.waitForFunction(() => document.body.dataset.windowMaximized === "false");
  assert.equal(
    await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()),
    false,
    `${style} restore button returns the native window to windowed mode`
  );

  await buttons[1].click();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())) break;
    await ctx.page.waitForTimeout(50);
  }
  assert.equal(
    await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()),
    true,
    `${style} minimize button minimizes the native window`
  );
  await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.restore();
    window.show();
    window.focus();
  });
  await ctx.page.waitForFunction(() => document.visibilityState === "visible");

  await setWindowSize(1000, 700);
  assert.equal(
    await ctx.page.evaluate(() => {
      const hit = document.elementFromPoint(500, 24);
      return Boolean(hit?.closest(".desktop-titlebar") && !hit.closest("button"));
    }),
    true,
    "an empty titlebar point reaches the native drag region instead of an effect or control"
  );
  await titlebar.waitFor({ state: "visible" });
  await effect.waitFor({ state: "visible" });
}

export async function assertTitlebarStylePreferences() {
  const titlebar = ctx.page.locator(".desktop-titlebar");
  await expect(titlebar).toHaveAttribute("data-titlebar-style", "traffic-lights");
  await assertTitlebarWindowInteractions();

  async function openAppearance() {
    await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
    await waitForVisible("settings-surface");
    await selectSettingsSection("appearance");
  }

  async function selectStyle(style) {
    await selectChoiceValue(style, ctx.page.getByTestId("settings-surface"));
    await expect(titlebar).toHaveAttribute("data-titlebar-style", style);
    await ctx.page.waitForFunction((expected) => {
      const stored = JSON.parse(localStorage.getItem("lyric-card-generator-app-preferences-v2") || "null");
      return stored?.userSettings.uiTitlebarStyle === expected;
    }, style);
    await expect.poll(async () => {
      const stored = await ctx.page.evaluate(() => window.lyricsCardDesktop.loadAppPreferences());
      return stored?.userSettings.uiTitlebarStyle;
    }).toBe(style);
  }

  await openAppearance();
  await selectStyle("windows");
  await ctx.page.getByRole("combobox", { name: "顶栏样式", exact: true }).scrollIntoViewIfNeeded();
  await ctx.page.getByTestId("settings-surface").screenshot({ path: path.join(reportDirectory, "titlebar-style-settings.png") });
  await expect(ctx.page.locator(".traffic-light")).toHaveCount(0);
  await expect(ctx.page.locator(".desktop-titlebar__button")).toHaveCount(3);
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.reload({ waitUntil: "domcontentloaded" });
  await expect(ctx.page.locator('.app-shell[data-preferences-loaded="true"]')).toBeVisible();
  await expect(titlebar).toHaveAttribute("data-titlebar-style", "windows");
  await assertTitlebarWindowInteractions("windows");

  await ctx.page.locator(".desktop-titlebar__button--minimize").focus();
  await ctx.page.keyboard.press("Tab");
  await expect(ctx.page.locator(".desktop-titlebar__button--maximize")).toBeFocused();
  await ctx.page.keyboard.press("Enter");
  await ctx.page.waitForFunction(() => document.body.dataset.windowMaximized === "true");
  await expect(ctx.page.locator(".desktop-titlebar__button--maximize")).toHaveAttribute("aria-label", "窗口化");
  await expect(ctx.page.locator(".desktop-titlebar__button--maximize .lucide-copy")).toBeVisible();
  await ctx.page.keyboard.press("Enter");
  await ctx.page.waitForFunction(() => document.body.dataset.windowMaximized === "false");

  await openAppearance();
  for (const theme of ["light", "dark"]) {
    await selectChoiceValue(theme, ctx.page.getByTestId("settings-surface"));
    await ctx.page.getByTestId("settings-close-button").click();
    await setWindowSize(1000, 700);
    const geometry = await titlebar.evaluate((bar) => {
      const brand = bar.querySelector(".desktop-titlebar__brand").getBoundingClientRect();
      const controls = [...bar.querySelectorAll(".desktop-titlebar__button")].map((button) => button.getBoundingClientRect());
      const autosave = bar.querySelector(".desktop-titlebar__autosave")?.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      return {
        order: brand.right <= controls[0].left + 0.5 && controls[0].right <= controls[1].left + 0.5 && controls[1].right <= controls[2].left + 0.5,
        rightAligned: Math.abs(controls[2].right - barRect.right) < 1,
        saveClear: !autosave || autosave.width === 0 || (autosave.left >= brand.right && autosave.right <= controls[0].left)
      };
    });
    assert.deepEqual(geometry, { order: true, rightAligned: true, saveClear: true }, JSON.stringify(await titlebar.evaluate((bar) =>
      [...bar.querySelectorAll(".desktop-titlebar__brand, .desktop-titlebar__button")].map((node) => ({
        className: node.className, left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right,
        transform: getComputedStyle(node).transform
      }))
    )));
    await titlebar.screenshot({ path: path.join(reportDirectory, `titlebar-windows-${theme}.png`) });
    await openAppearance();
  }
  await selectStyle("traffic-lights");
  await expect(ctx.page.locator(".desktop-titlebar__button")).toHaveCount(0);
  await expect(ctx.page.locator(".traffic-light")).toHaveCount(3);
  await titlebar.screenshot({ path: path.join(reportDirectory, "titlebar-traffic-lights.png") });
  await selectStyle("windows");
  await selectSettingsSection("general");
  await setNativeDialogDecision("accept");
  await ctx.page.getByTestId("restore-app-preferences").click();
  await expect(titlebar).toHaveAttribute("data-titlebar-style", "traffic-lights");
  await selectSettingsSection("appearance");
  await selectStyle("windows");
  await ctx.page.getByTestId("settings-close-button").click();

  // Close through the visible control and reopen the same profile to exercise
  // the save-before-close handshake and persistence beyond a renderer reload.
  await ctx.page.evaluate(() => window.lyricsCardDesktop.onWindowCloseRequested(() => {
    localStorage.setItem("titlebar-test-close-requests", String(Number(localStorage.getItem("titlebar-test-close-requests") || 0) + 1));
  }));
  await Promise.all([
    ctx.electronApp.waitForEvent("close", { timeout: 15_000 }),
    ctx.page.locator(".desktop-titlebar__button--close").click()
  ]);
  ctx.electronApp = await electron.launch({
    executablePath: ctx.executablePath,
    env: { ...process.env, LYRICS_CARD_TEST_USER_DATA: ctx.userDataDirectory },
    timeout: 60_000
  });
  ctx.page = await ctx.electronApp.firstWindow({ timeout: 60_000 });
  await expect(ctx.page.locator('.app-shell[data-preferences-loaded="true"]')).toBeVisible({ timeout: 60_000 });
  await expect(ctx.page.locator(".desktop-titlebar")).toHaveAttribute("data-titlebar-style", "windows");
  assert.equal(await ctx.page.evaluate(() => localStorage.getItem("titlebar-test-close-requests")), "1", "Windows close requests exactly one renderer flush before exiting");
  assert.equal(await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, "switching styles does not create extra windows");
}

export async function assertTitlebarScrollPerformance() {
  await setWindowSize(1000, 700);
  const effect = ctx.page.getByTestId("titlebar-gradual-blur");
  const runPass = async (enabled) => {
    await effect.evaluate((element, shouldEnable) => {
      if (shouldEnable) element.style.removeProperty("visibility");
      else element.style.visibility = "hidden";
    }, enabled);
    await ctx.page.waitForTimeout(120);
    return ctx.page.evaluate(async () => {
      const scroller = document.querySelector('[data-testid="lyrics-shared-scroll"]');
      if (!(scroller instanceof HTMLElement)) throw new Error("Lyrics scroller is unavailable for performance comparison");
      const maximum = scroller.scrollHeight - scroller.clientHeight;
      if (maximum <= 0) throw new Error("Lyrics scroller does not have enough overflow for performance comparison");
      const intervals = [];
      await new Promise((resolve) => {
        let frame = 0;
        let previous = performance.now();
        const tick = (now) => {
          if (frame > 0) intervals.push(now - previous);
          previous = now;
          scroller.scrollTop = maximum * (0.5 + 0.45 * Math.sin(frame / 8));
          frame += 1;
          if (frame <= 96) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      scroller.scrollTop = 0;
      const sorted = [...intervals].sort((a, b) => a - b);
      return {
        frames: intervals.length,
        meanMs: intervals.reduce((sum, value) => sum + value, 0) / intervals.length,
        p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
        over34Ms: intervals.filter((value) => value > 34).length
      };
    });
  };
  const disabled = await runPass(false);
  const enabled = await runPass(true);
  assert.equal(enabled.frames, disabled.frames, "scroll comparison samples the same number of frames");
  assert.ok(enabled.p95Ms <= Math.max(50, disabled.p95Ms * 2.5 + 8), `titlebar blur keeps reasonable p95 scroll pacing: ${JSON.stringify({ disabled, enabled })}`);
  assert.ok(enabled.meanMs <= Math.max(30, disabled.meanMs * 2 + 6), `titlebar blur keeps reasonable mean scroll pacing: ${JSON.stringify({ disabled, enabled })}`);
  assert.ok(enabled.over34Ms <= disabled.over34Ms + 12, `titlebar effect does not add sustained long frames: ${JSON.stringify({ disabled, enabled })}`);
  ctx.titlebarPerformanceComparison = { disabled, enabled };
}

export async function assertAcrylicVisuals() {
  await setWindowSize(1440, 900);
  await ctx.page.locator('button[data-step-id="link"]').click();
  await selectVisualTheme("light", true);

  const lightTokens = await ctx.page.evaluate(() => {
    const shell = document.querySelector('.app-shell');
    const primary = document.querySelector('[data-testid="song-search-primary"]');
    const panel = primary?.querySelector('.glass-panel');
    const input = primary?.querySelector('.field-shell');
    const button = document.querySelector('[data-testid="song-info-toggle"]');
    const subtle = primary?.querySelector('.app-text-subtle');
    if (!(shell instanceof HTMLElement) || !(panel instanceof HTMLElement) ||
        !(input instanceof HTMLElement) || !(button instanceof HTMLElement) ||
        !(subtle instanceof HTMLElement)) return null;
    const shellStyle = getComputedStyle(shell);
    return {
      theme: shell.dataset.uiTheme,
      muted: shellStyle.getPropertyValue('--app-muted').trim(),
      subtle: shellStyle.getPropertyValue('--app-subtle').trim(),
      panelBackground: getComputedStyle(panel).backgroundColor,
      inputBackground: getComputedStyle(input).backgroundColor,
      inputBorder: getComputedStyle(input).borderTopColor,
      buttonBackground: getComputedStyle(button).backgroundColor,
      subtleColor: getComputedStyle(subtle).color
    };
  });
  assert.deepEqual(
    lightTokens && { theme: lightTokens.theme, muted: lightTokens.muted, subtle: lightTokens.subtle },
    { theme: "light-acrylic", muted: "51 65 85", subtle: "71 85 105" },
    "light acrylic exposes opaque muted and subtle text tokens"
  );
  assert.match(lightTokens?.panelBackground ?? "", /rgba\(255, 255, 255, 0\.48\)/, "light acrylic panels keep a 48% white surface");
  assert.match(lightTokens?.inputBackground ?? "", /rgba\(255, 255, 255, 0\.88\)/, "light acrylic inputs keep a 88% white surface");
  assert.match(lightTokens?.buttonBackground ?? "", /rgba\(241, 245, 249, 0\.86\)/, "light acrylic buttons keep a 86% neutral surface");
  assert.equal(lightTokens?.subtleColor, "rgb(71, 85, 105)", "light acrylic subtle copy is fully opaque");
  await ctx.page.screenshot({ path: path.join(reportDirectory, "light-acrylic-step-one.png"), fullPage: false });
  if (ctx.runVisualDiagnostics) await analyzeTitlebarVisualEffect("light-acrylic");

  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await selectSettingsSection("ai");
  await ctx.page.getByTestId("ai-open-library").click();
  const preset = ctx.page.getByTestId("preset-card-lyrical");
  await preset.hover();
  await expect(preset.locator(".settings-preset-card__action")).toHaveCSS("color", "rgb(15, 23, 42)");
  const createPreset = ctx.page.getByTestId("preset-create");
  await createPreset.hover();
  await expect(createPreset).toHaveCSS("color", "rgb(15, 23, 42)");
  await createPreset.focus();
  await ctx.page.keyboard.press("Shift+Tab");
  await ctx.page.keyboard.press("Tab");
  await expect(createPreset).toHaveCSS("outline-style", "solid");
  await ctx.page.getByTestId("settings-close-button").click();

  await selectVisualTheme("dark", true);
  const darkTokens = await ctx.page.evaluate(() => {
    const shell = document.querySelector('.app-shell');
    if (!(shell instanceof HTMLElement)) return null;
    const style = getComputedStyle(shell);
    return {
      theme: shell.dataset.uiTheme,
      foreground: style.getPropertyValue('--app-fg').trim(),
      panel: style.getPropertyValue('--panel-bg').trim()
    };
  });
  assert.deepEqual(
    darkTokens,
    { theme: "dark-acrylic", foreground: "255 255 255", panel: "15 23 42/0.34" },
    "dark acrylic keeps its existing foreground and transparent panel tokens"
  );
  await ctx.page.screenshot({ path: path.join(reportDirectory, "dark-acrylic-step-one.png"), fullPage: false });
  if (ctx.runVisualDiagnostics) await analyzeTitlebarVisualEffect("dark-acrylic");

  await selectVisualTheme("light", false);
  assert.equal(
    await ctx.page.locator(".app-shell").getAttribute("data-ui-theme"),
    "light",
    "ordinary light theme remains selectable without Acrylic"
  );
  if (ctx.runVisualDiagnostics) await analyzeTitlebarVisualEffect("light");

  await selectVisualTheme("dark", false);
  assert.equal(
    await ctx.page.locator(".app-shell").getAttribute("data-ui-theme"),
    "dark",
    "ordinary dark theme remains selectable without Acrylic"
  );
  if (ctx.runVisualDiagnostics) await analyzeTitlebarVisualEffect("dark");
}

export async function assertFontPickerBehavior() {
  await ctx.page.locator('button[data-step-id="font"]').click();
  await ctx.page.getByTestId("font-scheme-panel").waitFor({ state: "visible" });

  const presetFontFamilies = await ctx.page.locator('[data-testid^="apply-font-preset-"]').evaluateAll((buttons) => (
    buttons.map((button) => ({
      testId: button.getAttribute("data-testid"),
      fontFamily: getComputedStyle(button.querySelector("p")).fontFamily
    }))
  ));
  assert.match(
    presetFontFamilies.find((item) => item.testId === "apply-font-preset-source-han-sans")?.fontFamily ?? "",
    /Source Han Sans SC.*sans-serif/i,
    "the Source Han Sans card renders its sample in its own font stack"
  );
  assert.match(
    presetFontFamilies.find((item) => item.testId === "apply-font-preset-source-han-serif")?.fontFamily ?? "",
    /Source Han Serif SC.*serif/i,
    "the Source Han Serif card renders its sample in its own font stack"
  );

  const overview = ctx.page.getByTestId("font-scheme-overview");
  const customTrigger = ctx.page.getByTestId("edit-custom-font-scheme");
  const picker = ctx.page.getByTestId("font-picker-scheme");
  const cjkRole = ctx.page.getByTestId("font-picker-category-cjk");
  const latinRole = ctx.page.getByTestId("font-picker-category-latin");
  const historicalPreview = ctx.page.getByTestId("font-scheme-preview-panel");
  const realPreview = ctx.page.locator('[data-testid="lyric-card-preview"] article[data-export-card="true"]');
  assert.equal(await overview.count(), 1, "the font ctx.page starts in its compact overview");
  assert.equal(await customTrigger.count(), 1, "custom font editing has one overview entry point");
  assert.equal(await cjkRole.count(), 0, "role selection is not duplicated outside the editor subview");
  assert.equal(await latinRole.count(), 0, "the Latin role selector is also absent from the overview");
  assert.equal(await picker.count(), 0, "the inline workbench stays collapsed before custom editing starts");
  assert.equal(await historicalPreview.count(), 0, "the historical sample card is absent outside custom editing");
  assert.equal(await ctx.page.getByTestId("apply-font-preset-source-han-sans").getAttribute("aria-pressed"), "true", "the fresh font ctx.page marks the saved preset in place");
  const presetSelectionColors = await ctx.page.getByTestId("apply-font-preset-source-han-sans").evaluate((node) => {
    const style = getComputedStyle(node);
    return { border: style.borderTopColor, background: style.backgroundColor };
  });

  await customTrigger.click();
  await picker.waitFor({ state: "visible" });
  await overview.waitFor({ state: "detached" });
  await historicalPreview.waitFor({ state: "visible" });
  await realPreview.waitFor({ state: "detached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "font-picker-search");
  assert.equal(await cjkRole.count(), 1, "the editor subview exposes one CJK role selector");
  assert.equal(await latinRole.count(), 1, "the editor subview exposes one Latin role selector");
  const windowsDuringEdit = await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  assert.equal(windowsDuringEdit, 1, "font editing remains inside the main application window");
  assert.equal(await historicalPreview.count(), 1, "the font specimen replaces the real lyric card in the right pane");
  assert.equal(await ctx.page.getByTestId("font-preview-palette").count(), 0, "the specimen no longer repeats the fixed four-color legend");
  assert.doesNotMatch(
    await historicalPreview.textContent() ?? "",
    /真实歌词卡片相同的背景算法|same background algorithm/i,
    "the removed background-algorithm explanation stays out of the specimen"
  );
  const applyButton = ctx.page.getByTestId("save-custom-font-scheme");
  assert.equal(await applyButton.isEnabled(), false, "an unchanged font draft cannot be applied");
  assert.match(await applyButton.textContent() ?? "", /应用字体方案|Apply Font Scheme/i, "the disabled apply button keeps a visible label");
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-stepper-presentation="preview-workbench"]')?.getAttribute("data-navigation-guard-active") === "true"
  ));
  await ctx.page.locator('button[data-step-id="visual"]').click();
  await ctx.page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="app-toast"]')).some((toast) => (
    /应用或取消自定义字体方案/.test(toast.textContent ?? "")
  )));
  assert.equal(await ctx.page.locator('[aria-current="step"]').getAttribute("data-step-id"), "font", "an unresolved font draft blocks step navigation");
  assert.match(
    await ctx.page.getByTestId("app-toast").filter({ hasText: /应用或取消自定义字体方案/ }).textContent() ?? "",
    /应用或取消自定义字体方案/,
    "blocked navigation explains how to resolve the custom font draft"
  );
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "cancel-custom-font-scheme");

  const firstCjkOption = picker.locator('[data-font-family="Microsoft YaHei"]').first();
  await firstCjkOption.hover();
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="font-lyric-preview"] p')?.getAttribute("style")?.includes("Microsoft YaHei")
  ));
  assert.equal(await picker.getAttribute("data-dirty"), "false", "hover preview does not mutate the font draft");
  await firstCjkOption.click();
  assert.equal(await ctx.page.getByTestId("save-custom-font-scheme").isEnabled(), true, "changing either role enables atomic apply");
  assert.equal(
    await firstCjkOption.locator('[data-font-selection-indicator="true"]').getAttribute("data-selected"),
    "true",
    "the selected font uses an explicit checked indicator"
  );
  assert.match(
    await ctx.page.getByTestId("font-lyric-preview").locator("p").first().evaluate((node) => node.style.fontFamily),
    /Microsoft YaHei/,
    "the restored sample card follows the CJK draft"
  );
  await ctx.page.getByTestId("cancel-custom-font-scheme").click();
  await picker.waitFor({ state: "detached" });
  await overview.waitFor({ state: "visible" });
  await realPreview.waitFor({ state: "visible" });
  await historicalPreview.waitFor({ state: "detached" });
  assert.equal(await historicalPreview.count(), 0, "cancelling custom editing hides the historical sample card");
  assert.doesNotMatch(await customTrigger.textContent() ?? "", /Microsoft YaHei/, "cancelling discards the entire two-font draft");
  assert.equal(await customTrigger.evaluate((node) => document.activeElement === node), true, "cancelling restores focus to the single custom-scheme entry");

  await customTrigger.click();
  await picker.waitFor({ state: "visible" });
  await picker.locator('[data-font-family="Microsoft YaHei"]').first().click();
  await latinRole.click();
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "font-picker-search");
  await picker.locator('[data-font-family="Arial"]').first().click();
  assert.match(await cjkRole.textContent() ?? "", /Microsoft YaHei/, "the sole CJK role selector reflects its draft selection");
  assert.match(await latinRole.textContent() ?? "", /Arial/, "the sole Latin role selector reflects its draft selection");
  assert.equal(await picker.getAttribute("data-dirty"), "true", "selected draft fonts remain explicitly unapplied");
  assert.match(await ctx.page.getByTestId("font-scheme-draft-status").textContent() ?? "", /尚未应用|not yet applied/i, "the editor distinguishes its draft from the applied scheme");
  assert.equal(await realPreview.count(), 0, "the real lyric card stays offstage while the draft specimen is active");
  assert.match(
    await ctx.page.getByTestId("font-lyric-preview").locator("p").nth(1).evaluate((node) => node.style.fontFamily),
    /Arial/,
    "the restored sample card follows the Latin draft"
  );
  await picker.screenshot({ path: path.join(reportDirectory, "inline-font-picker-panel.png") });
  await historicalPreview.screenshot({ path: path.join(reportDirectory, "font-scheme-sample-card.png") });
  await ctx.page.screenshot({ path: path.join(reportDirectory, "inline-font-picker-with-sample-card.png"), fullPage: false });
  await ctx.page.getByTestId("save-custom-font-scheme").click();
  await picker.waitFor({ state: "detached" });
  await overview.waitFor({ state: "visible" });
  await realPreview.waitFor({ state: "visible" });
  await historicalPreview.waitFor({ state: "detached" });
  assert.match(await customTrigger.textContent() ?? "", /Microsoft YaHei/, "applying commits the selected CJK font");
  assert.match(await customTrigger.textContent() ?? "", /Arial/, "the same apply action commits the selected Latin font");
  const customSelectionColors = await customTrigger.evaluate((node) => {
    const style = getComputedStyle(node);
    return { border: style.borderTopColor, background: style.backgroundColor };
  });
  assert.deepEqual(customSelectionColors, presetSelectionColors, "the custom scheme uses the same fixed selection colors as the presets");
  const appliedPreviewFamily = await realPreview.evaluate((card) => getComputedStyle(card).fontFamily);
  assert.match(appliedPreviewFamily, /Microsoft YaHei/, "the committed pair reaches the real lyric-card preview");
  assert.match(appliedPreviewFamily, /Arial/, "the real lyric-card preview receives the Latin family too");
  assert.equal(await historicalPreview.count(), 0, "applying custom fonts hides the editing-only sample card");
  assert.equal(await customTrigger.evaluate((node) => document.activeElement === node), true, "apply restores focus to the single custom-scheme entry");

  await ctx.page.locator('button[data-step-id="link"]').click();
  await ctx.page.locator('button[data-step-id="font"]').click();
  await ctx.page.getByTestId("font-scheme-panel").waitFor({ state: "visible" });
  assert.match(await ctx.page.getByTestId("edit-custom-font-scheme").textContent() ?? "", /Microsoft YaHei/, "reopening the font ctx.page preserves the saved CJK selection");
  assert.match(await ctx.page.getByTestId("edit-custom-font-scheme").textContent() ?? "", /Arial/, "reopening the font ctx.page preserves the saved Latin selection");

  await ctx.page.getByTestId("apply-font-preset-mona-sans").click();
  await ctx.page.waitForFunction(() => {
    const card = document.querySelector('[data-testid="lyric-card-preview"] article[data-export-card="true"]');
    return card && getComputedStyle(card).fontFamily.startsWith('"Mona Sans"');
  });
  await ctx.page.locator('button[data-step-id="link"]').click();
  await ctx.page.locator('button[data-step-id="font"]').click();
  assert.equal(await ctx.page.getByTestId("apply-font-preset-mona-sans").getAttribute("aria-pressed"), "true", "Mona Sans remains selected when reopening the font ctx.page");
  assert.equal(await ctx.page.evaluate(async () => {
    await document.fonts.ready;
    return Array.from(document.fonts).some((face) => face.family === "Mona Sans" && face.status === "loaded");
  }), true, "the packaged Mona Sans face is loaded");

  await ctx.page.getByTestId("apply-font-preset-source-han-sans").click();
  await ctx.page.waitForFunction(() => {
    const preset = document.querySelector('[data-testid="apply-font-preset-source-han-sans"]');
    const custom = document.querySelector('[data-testid="edit-custom-font-scheme"]')?.textContent ?? "";
    return preset?.getAttribute("aria-pressed") === "true" && !custom.includes("Microsoft YaHei") && !custom.includes("Arial");
  });

  await ctx.page.locator('button[data-step-id="link"]').click();
}

