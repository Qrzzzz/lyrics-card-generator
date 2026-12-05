import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import {
  activeCompleteExportButtonSelector,
  ctx,
  exportOverflowTolerance
} from "./context.mjs";

export async function setNativeDialogDecision(decision, expectedMessage) {
  await ctx.electronApp.evaluate((_electron, nextDecision) => {
    globalThis.__lyricsCardNativeDialogTest.nextDecision = nextDecision;
  }, { decision, expectedMessage });
}

export async function readNativeDialogs() {
  return ctx.electronApp.evaluate(() => globalThis.__lyricsCardNativeDialogTest.calls);
}

// This suite deliberately reuses one packaged application so navigation,
// persistence, focus, and layout transitions are exercised as a continuous flow.
export async function waitForVisible(testId) {
  const locator = ctx.page.getByTestId(testId);
  await locator.waitFor({ state: "visible", timeout: 15_000 });
  return locator;
}

export async function selectSettingsSection(section) {
  await ctx.page.getByTestId(`settings-tab-${section}`).click();
  await ctx.page.locator(`[data-settings-panel="${section}"]:not([hidden])`).waitFor({ state: "visible" });
}

export async function setAppReducedMotion(enabled) {
  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await waitForVisible("settings-surface");
  await selectSettingsSection("general");
  const toggle = ctx.page.getByTestId("reduce-motion-toggle");
  if (await toggle.getAttribute("aria-checked") !== String(enabled)) {
    await toggle.click();
  }
  await ctx.page.waitForFunction(
    (expected) => document.body.getAttribute("data-reduce-motion") === String(expected),
    enabled
  );
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
}

export async function setWindowSize(width, height) {
  await ctx.electronApp.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setContentSize(size.width, size.height, false);
  }, { width, height });
  await ctx.page.waitForFunction(
    (size) => Math.abs(window.innerWidth - size.width) <= 2 && Math.abs(window.innerHeight - size.height) <= 2,
    { width, height },
    { timeout: 10_000 }
  );
  await waitForLayoutStable(ctx.page.getByTestId("editor-surface"));
}

export async function assertSettingsHistoryBarChrome() {
  const back = ctx.page.getByTestId("settings-history-back");
  const forward = ctx.page.getByTestId("settings-history-forward");
  await ctx.page.locator(".settings-history-bar__link").first().focus();
  await ctx.page.keyboard.press("Shift+Tab");

  const chrome = await ctx.page.getByTestId("settings-history-bar").evaluate((bar) => {
    const buttons = bar.querySelector(".settings-history-bar__buttons");
    const path = bar.querySelector(".settings-history-bar__path");
    const backButton = bar.querySelector('[data-testid="settings-history-back"]');
    const forwardButton = bar.querySelector('[data-testid="settings-history-forward"]');
    if (!(buttons instanceof HTMLElement) || !(path instanceof HTMLElement) ||
        !(backButton instanceof HTMLButtonElement) || !(forwardButton instanceof HTMLButtonElement)) {
      return null;
    }

    const buttonsStyle = getComputedStyle(buttons);
    const pathStyle = getComputedStyle(path);
    const backStyle = getComputedStyle(backButton);
    const forwardStyle = getComputedStyle(forwardButton);
    const backRect = backButton.getBoundingClientRect();
    const forwardRect = forwardButton.getBoundingClientRect();
    const pathRect = path.getBoundingClientRect();
    return {
      groupBorderWidths: [
        buttonsStyle.borderTopWidth,
        buttonsStyle.borderRightWidth,
        buttonsStyle.borderBottomWidth,
        buttonsStyle.borderLeftWidth
      ],
      groupBackground: buttonsStyle.backgroundColor,
      groupGap: Number.parseFloat(buttonsStyle.columnGap),
      renderedButtonGap: forwardRect.left - backRect.right,
      backSize: { width: backRect.width, height: backRect.height },
      forwardSize: { width: forwardRect.width, height: forwardRect.height },
      buttonBorderWidths: [Number.parseFloat(backStyle.borderTopWidth), Number.parseFloat(forwardStyle.borderTopWidth)],
      buttonBorderStyles: [backStyle.borderTopStyle, forwardStyle.borderTopStyle],
      pathHeight: pathRect.height,
      pathMinHeight: Number.parseFloat(pathStyle.minHeight),
      pathBorderWidth: Number.parseFloat(pathStyle.borderTopWidth),
      pathBorderStyle: pathStyle.borderTopStyle,
      pathFlexGrow: Number.parseFloat(pathStyle.flexGrow),
      backLabel: backButton.getAttribute("aria-label"),
      forwardLabel: forwardButton.getAttribute("aria-label"),
      focused: document.activeElement === backButton,
      focusVisible: backButton.matches(":focus-visible"),
      focusOutlineWidth: Number.parseFloat(backStyle.outlineWidth),
      focusOutlineStyle: backStyle.outlineStyle
    };
  });

  assert.ok(chrome, "settings history chrome is mounted");
  assert.deepEqual(chrome.groupBorderWidths, ["0px", "0px", "0px", "0px"], "history buttons have no outer group border");
  assert.equal(chrome.groupBackground, "rgba(0, 0, 0, 0)", "history buttons have no outer group fill");
  assert.ok(Math.abs(chrome.groupGap - 8) <= 0.25, `history button CSS gap is 8px: ${chrome.groupGap}`);
  assert.ok(Math.abs(chrome.renderedButtonGap - 8) <= 0.5, `history buttons render 8px apart: ${chrome.renderedButtonGap}`);
  assert.deepEqual(chrome.backSize, { width: 36, height: 36 }, "back button keeps its clickable area");
  assert.deepEqual(chrome.forwardSize, { width: 36, height: 36 }, "forward button keeps its clickable area");
  assert.ok(chrome.buttonBorderWidths.every((width) => width > 0.5), `history buttons retain independent border widths: ${chrome.buttonBorderWidths}`);
  assert.deepEqual(chrome.buttonBorderStyles, ["solid", "solid"], "history buttons retain independent solid borders");
  assert.ok(Math.abs(chrome.pathHeight - 40) <= 0.5, `breadcrumb path renders at 40px: ${chrome.pathHeight}`);
  assert.ok(Math.abs(chrome.pathMinHeight - 40) <= 0.25, `breadcrumb path minimum height is 40px: ${chrome.pathMinHeight}`);
  assert.ok(chrome.pathBorderWidth > 0.5, `breadcrumb path retains its own border width: ${chrome.pathBorderWidth}`);
  assert.equal(chrome.pathBorderStyle, "solid", "breadcrumb path retains its own solid border");
  assert.equal(chrome.pathFlexGrow, 1, "breadcrumb path keeps the remaining horizontal space");
  assert.ok(chrome.backLabel && chrome.forwardLabel, "history buttons keep accessible names");
  assert.equal(chrome.focused, true, "back button accepts focus");
  assert.equal(chrome.focusVisible, true, "keyboard focus remains visibly exposed");
  assert.ok(
    chrome.focusOutlineWidth > 1 && chrome.focusOutlineStyle !== "none",
    `back button keeps a visible focus ring: ${chrome.focusOutlineWidth}px ${chrome.focusOutlineStyle}`
  );
}

export async function waitForLayoutStable(locator, timeout = 5_000) {
  await locator.waitFor({ state: "visible", timeout });
  await ctx.page.waitForFunction(
    (selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const signature = `${rect.x.toFixed(2)}:${rect.y.toFixed(2)}:${rect.width.toFixed(2)}:${rect.height.toFixed(2)}`;
      const previous = element.getAttribute("data-test-layout-signature");
      const stableSamples = previous === signature
        ? Number(element.getAttribute("data-test-layout-stable-samples") ?? "0") + 1
        : 0;
      element.setAttribute("data-test-layout-signature", signature);
      element.setAttribute("data-test-layout-stable-samples", String(stableSamples));
      return stableSamples >= 3;
    },
    await locator.evaluate((element) => {
      const marker = `layout-${Math.random().toString(36).slice(2)}`;
      element.setAttribute("data-test-layout-marker", marker);
      element.removeAttribute("data-test-layout-signature");
      element.removeAttribute("data-test-layout-stable-samples");
      return `[data-test-layout-marker="${marker}"]`;
    }),
    { polling: 80, timeout }
  );
}

export async function prepareSettingsScreenshot() {
  await waitForLayoutStable(ctx.page.getByTestId("settings-surface"), 10_000);
  // Preference saves may finish just after navigation. Give the queue time to
  // publish its result, then wait until global transient feedback has cleared.
  await waitForLayoutStable(ctx.page.getByTestId("settings-surface"));
  await ctx.page.waitForFunction(() => !Array.from(document.querySelectorAll('[data-testid="app-toast"]')).some((toast) => (
    toast instanceof HTMLElement && toast.getClientRects().length > 0
  )), undefined, { timeout: 10_000 });
  await waitForLayoutStable(ctx.page.getByTestId("settings-surface"));
}

export async function activateLyricsTool(id) {
  await ctx.page.getByTestId("lyrics-command-search").click();
  await ctx.page.getByTestId("lyrics-tool-query").waitFor({ state: "visible" });
  await ctx.page.getByTestId("lyrics-tool-result-" + id).click();
  await ctx.page.getByTestId("lyrics-tool-palette").waitFor({ state: "detached" });
  await ctx.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function waitForLyricsLineBudget(expected, timeout = 5_000) {
  const previousTab = await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab");
  const panel = ctx.page.getByTestId("lyrics-review-panel");
  if (!(await panel.isVisible().catch(() => false))) {
    await activateLyricsTool("budget");
    await panel.waitFor({ state: "visible", timeout });
  }
  await ctx.page.waitForFunction(
    (text) => document.querySelector('[data-testid="lyrics-line-budget"]')?.textContent?.includes(text),
    expected,
    { timeout }
  );
  const text = await ctx.page.getByTestId("lyrics-line-budget").textContent() ?? "";
  if (await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-mobile-drawer") === "true") await ctx.page.getByTestId("lyrics-sidebar-close-drawer").click();
  else await ctx.page.getByTestId("lyrics-sidebar-tab-" + (previousTab === "review" ? "cleanup" : previousTab)).click();
  return text;
}

export async function waitForCompleteExportEnabled(timeout = 15_000) {
  try {
    await ctx.page.waitForFunction((buttonSelector) => {
      const button = document.querySelector(buttonSelector);
      return button instanceof HTMLButtonElement && !button.disabled;
    }, activeCompleteExportButtonSelector, { timeout });
  } catch (error) {
    const diagnostics = await ctx.page.evaluate((buttonSelector) => {
      const button = document.querySelector(buttonSelector);
      const activePanel = button?.closest('[data-testid="export-settings-panel"][data-active="true"]');
      const alert = activePanel?.querySelector('[role="alert"]') ?? document.querySelector('[role="alert"]');
      const root = document.querySelector('[data-export-card]');
      const lyrics = root?.querySelector('[data-card-lyrics]');
      const viewport = root?.querySelector('[data-card-lyrics-viewport]');
      return {
        fontsStatus: document.fonts.status,
        buttonMounted: button instanceof HTMLButtonElement,
        buttonDisabled: button instanceof HTMLButtonElement ? button.disabled : null,
        blockingMessage: alert?.textContent?.trim() ?? null,
        card: root instanceof HTMLElement ? {
          width: root.offsetWidth,
          height: root.offsetHeight
        } : null,
        lyrics: lyrics instanceof HTMLElement ? {
          clientHeight: lyrics.clientHeight,
          scrollHeight: lyrics.scrollHeight,
          clientWidth: lyrics.clientWidth,
          scrollWidth: lyrics.scrollWidth
        } : null,
        viewport: viewport instanceof HTMLElement ? {
          clientHeight: viewport.clientHeight,
          scrollHeight: viewport.scrollHeight,
          clientWidth: viewport.clientWidth,
          scrollWidth: viewport.scrollWidth
        } : null
      };
    }, activeCompleteExportButtonSelector);
    throw new Error(`complete export did not become ready: ${JSON.stringify(diagnostics)}`, { cause: error });
  }
}

export async function waitForActiveDescendant(expected, timeout = 5_000) {
  await ctx.page.waitForFunction(
    (id) => document.querySelector('[aria-label="歌曲搜索"]')?.getAttribute("aria-activedescendant") === id,
    expected,
    { timeout }
  );
}

export async function fillExact(locator, value, timeout = 5_000) {
  await expect.poll(async () => {
    await locator.fill(value);
    return locator.inputValue();
  }, { timeout }).toBe(value);
  await expect(locator).toHaveValue(value, { timeout });
}

export async function assertExportHost(stepLabel) {
  const state = await ctx.page.evaluate(() => {
    const host = document.querySelector("[data-export-card-host]");
    const focusable = host?.querySelectorAll(
      'a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'
    ) ?? [];
    return {
      mounted: Boolean(host),
      ariaHidden: host?.getAttribute("aria-hidden"),
      inert: host instanceof HTMLElement ? host.inert : false,
      focusableCount: focusable.length,
      left: host?.getBoundingClientRect().left ?? 0
    };
  });
  assert.equal(state.mounted, true, `${stepLabel} keeps ExportCardHost mounted`);
  assert.equal(state.ariaHidden, "true", `${stepLabel} hides ExportCardHost from accessibility`);
  assert.equal(state.inert, true, `${stepLabel} makes ExportCardHost inert`);
  assert.equal(state.focusableCount, 0, `${stepLabel} keeps ExportCardHost out of Tab order`);
  assert.ok(state.left < -90_000, `${stepLabel} keeps ExportCardHost off-screen`);
}


export async function measureExportCard() {
  return ctx.page.evaluate((overflowTolerance) => {
    const root = document.querySelector("[data-export-card-host] [data-export-card]");
    const lyrics = root?.querySelector("[data-card-lyrics]");
    const viewport = root?.querySelector("[data-card-lyrics-viewport]");
    if (!(root instanceof HTMLElement)) return null;
    const overflow = (node) => node instanceof HTMLElement && (
      node.scrollHeight > node.clientHeight + overflowTolerance ||
      node.scrollWidth > node.clientWidth + overflowTolerance
    );
    return {
      width: root.offsetWidth,
      height: root.offsetHeight,
      lyricsClientHeight: lyrics?.clientHeight ?? 0,
      lyricsScrollHeight: lyrics?.scrollHeight ?? 0,
      viewportClientHeight: viewport?.clientHeight ?? 0,
      viewportScrollHeight: viewport?.scrollHeight ?? 0,
      hasOverflow: overflow(lyrics) || overflow(viewport)
    };
  }, exportOverflowTolerance);
}

export async function measureExportCardOrphans() {
  return ctx.page.evaluate(() => {
    const root = document.querySelector("[data-export-card-host] [data-export-card]");
    if (!(root instanceof HTMLElement)) return null;
    const details = Array.from(root.querySelectorAll("[data-auto-width-line]")).map((element) => {
      const textNode = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE);
      if (!(element instanceof HTMLElement) || !(textNode instanceof Text)) return null;
      const graphemes = Array.from(new Intl.Segmenter("und", { granularity: "grapheme" }).segment(textNode.data));
      const units = [];
      let word = null;
      const flushWord = () => {
        if (word) units.push(word);
        word = null;
      };
      for (const grapheme of graphemes) {
        const end = grapheme.index + grapheme.segment.length;
        if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(grapheme.segment)) {
          flushWord();
          units.push({ start: grapheme.index, end, kind: "cjk", text: grapheme.segment });
        } else if (/[\p{L}\p{N}]/u.test(grapheme.segment)) {
          if (word) {
            word.end = end;
            word.text += grapheme.segment;
          } else {
            word = { start: grapheme.index, end, kind: "word", text: grapheme.segment };
          }
        } else {
          flushWord();
        }
      }
      flushWord();
      const range = document.createRange();
      const fragments = [];
      for (const unit of units) {
        range.setStart(textNode, unit.start);
        range.setEnd(textNode, unit.end);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0) fragments.push({ ...unit, top: rect.top, left: rect.left, right: rect.right });
        }
      }
      const lines = [];
      for (const fragment of fragments.sort((left, right) => left.top - right.top || left.left - right.left)) {
        const line = lines.find((candidate) => Math.abs(candidate.top - fragment.top) <= 2);
        if (line) {
          line.left = Math.min(line.left, fragment.left);
          line.right = Math.max(line.right, fragment.right);
          line.fragments.push(fragment);
        } else {
          lines.push({ top: fragment.top, left: fragment.left, right: fragment.right, fragments: [fragment] });
        }
      }
      const last = lines.at(-1);
      if (!last) return null;
      const unique = Array.from(new Map(last.fragments.map((unit) => [`${unit.start}:${unit.end}`, unit])).values());
      const cjkCount = unique.filter((unit) => unit.kind === "cjk").length;
      const words = unique.filter((unit) => unit.kind === "word");
      const wordCharacters = words.reduce((total, unit) => total + unit.text.length, 0);
      const fill = (last.right - last.left) / Math.max(1, element.clientWidth);
      const severe = lines.length > 1 && fill <= 0.3 && (
        (cjkCount > 0 && unique.length <= 2) ||
        (cjkCount === 0 && words.length > 0 && words.length <= 2 && wordCharacters <= 14)
      );
      return {
        kind: element.getAttribute("data-auto-width-line"),
        index: Number(element.getAttribute("data-auto-width-line-index")),
        visualLines: lines.length,
        lastUnits: unique.length,
        lastFill: Number(fill.toFixed(3)),
        severe
      };
    }).filter(Boolean);
    return {
      measuredLines: details.length,
      lyricLines: details.filter((line) => line.kind === "lyric").length,
      translationLines: details.filter((line) => line.kind === "translation").length,
      wrappedLines: details.filter((line) => line.visualLines > 1).length,
      severeOrphans: details.filter((line) => line.severe).length,
      details: details.filter((line) => line.severe)
    };
  });
}


export async function waitForSliderValueInRange(locator, min, max, message, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let latest = Number.NaN;
  while (Date.now() < deadline) {
    latest = Number(await locator.inputValue());
    if (latest >= min && latest <= max) return latest;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`${message}: last value ${latest}, expected ${min}-${max}`);
}

export async function waitForStableSliderValue(locator, stableMs = 500, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let latest = Number.NaN;
  let stableSince = Date.now();

  while (Date.now() < deadline) {
    const value = Number(await locator.inputValue());
    if (value !== latest) {
      latest = value;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= stableMs) {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  assert.fail(`Slider value did not settle within ${timeoutMs}ms; last value: ${latest}`);
}

export async function selectChoiceValue(value, root = ctx.page) {
  const trigger = root.locator(`.choice-dropdown[data-choice-values~="${value}"]`).getByRole("combobox");
  await trigger.scrollIntoViewIfNeeded();
  await waitForLayoutStable(trigger);
  await trigger.click();
  const menu = ctx.page.locator(`[role="listbox"][data-choice-menu~="${value}"]`);
  const option = menu.locator(`[data-segment-value="${value}"]`);
  await option.click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("data-choice-value"), value, `compact choice selects ${value}`);
  return trigger;
}


