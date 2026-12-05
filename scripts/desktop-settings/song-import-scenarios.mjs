import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { ctx, resolveRequests, searchRequests } from "./context.mjs";
import { setNativeDialogDecision, setWindowSize, waitForActiveDescendant } from "./helpers.mjs";

export function mockSearchResults(keyword, limit = 8) {
  return Array.from({ length: limit }, (_, index) => ({
    source: "netease",
    id: String(10_000 + index),
    title: `${keyword} result ${index + 1}`,
    artist: `Mock Artist ${index + 1}`,
    artists: [`Mock Artist ${index + 1}`],
    album: `Mock Album ${index + 1}`,
    durationMs: 180_000 + index * 1_000,
    pageUrl: `https://music.163.com/song?id=${10_000 + index}`
  }));
}

export async function assertSongSearchBehavior() {
  const combobox = ctx.page.getByRole("combobox", { name: "歌曲搜索" });
  await combobox.fill("keyboard mock");
  const listbox = ctx.page.getByTestId("song-search-listbox");
  await listbox.waitFor({ state: "visible", timeout: 5_000 });
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="song-search-listbox"] [role="option"]')?.textContent?.includes("keyboard mock")
  ));
  const popup = ctx.page.getByTestId("song-search-popup");
  const options = listbox.getByRole("option");
  assert.equal(await options.count(), 8, "mock search renders eight options");
  assert.deepEqual(
    await options.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("tabindex"))),
    Array(8).fill("-1"),
    "active-descendant options never enter the Tab sequence"
  );
  const searchAssociation = await combobox.evaluate((node) => {
    const controlledId = node.getAttribute("aria-controls");
    const target = controlledId ? document.getElementById(controlledId) : null;
    return {
      valid: target?.getAttribute("data-testid") === "song-search-listbox",
      controlledId,
      target: target?.outerHTML.slice(0, 400) ?? null,
      expanded: node.getAttribute("aria-expanded"),
      focused: document.activeElement === node,
      activeElement: document.activeElement?.outerHTML.slice(0, 400) ?? null,
      listboxes: Array.from(document.querySelectorAll('[role="listbox"]')).map((box) => ({
        id: box.id, testId: box.getAttribute("data-testid"), options: box.querySelectorAll('[role="option"]').length
      }))
    };
  });
  assert.equal(searchAssociation.valid, true,
    `combobox aria-controls resolves to its current listbox in one DOM snapshot: ${JSON.stringify(searchAssociation)}`
  );
  assert.equal(await listbox.locator('[data-testid="song-search-more"]').count(), 0, "footer action is not a listbox child");
  assert.equal(await popup.getByTestId("song-search-more").count(), 1, "popup shell owns an independent footer action");
  assert.equal(
    await popup.evaluate((node) => getComputedStyle(node).position),
    "static",
    "search results participate in document flow instead of floating over later controls"
  );
  assert.equal(
    await ctx.page.getByTestId("song-search-primary").getByText(/方向键|Enter|Esc/).count(),
    0,
    "the mouse-first search UI does not display keyboard instructions"
  );

  const firstId = await options.nth(0).getAttribute("id");
  await waitForActiveDescendant(firstId);
  await combobox.press("ArrowDown");
  const secondId = await options.nth(1).getAttribute("id");
  await waitForActiveDescendant(secondId);
  await ctx.page.waitForFunction(() => document.querySelector('[data-testid="song-search-listbox"] [role="option"][aria-selected="true"]')?.id.endsWith("option-1"));
  assert.equal(await combobox.evaluate((node) => document.activeElement === node), true, "ArrowDown keeps DOM focus on the combobox");
  await combobox.press("ArrowUp");
  await waitForActiveDescendant(firstId);
  await combobox.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await combobox.getAttribute("aria-activedescendant"), null);
  assert.equal(await combobox.evaluate((node) => document.activeElement === node), true, "Escape keeps focus on the combobox");

  await combobox.press("ArrowDown");
  await popup.waitFor({ state: "visible" });
  await combobox.press("Tab");
  await ctx.page.getByTestId("song-search-more").waitFor({ state: "visible" });
  const tabTarget = await ctx.page.evaluate(() => ({
    tag: document.activeElement?.tagName ?? "",
    role: document.activeElement?.getAttribute("role") ?? "",
    insidePopup: Boolean(document.activeElement?.closest('[data-testid="song-search-popup"]'))
  }));
  assert.equal(tabTarget.insidePopup, true, `Tab reaches the explicit popup footer action: ${JSON.stringify(tabTarget)}`);
  assert.notEqual(tabTarget.role, "option", "Tab never focuses an option");
  assert.equal(tabTarget.tag, "BUTTON", "Tab reaches the more-results button");
  await ctx.page.keyboard.press("Tab");
  await popup.waitFor({ state: "hidden" });

  await combobox.fill("mouse mock");
  await listbox.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="song-search-listbox"] [role="option"]')?.textContent?.includes("mouse mock")
  ));
  // Observe the renderer transition before clicking: disabling the focused
  // input can blur/collapse the popup before a later Playwright round trip.
  // Hold the response until the pending-state proof exists, then deliberately
  // read that proof AFTER the popup has gone away. No short timing window.
  await ctx.page.evaluate(() => {
    const probe = { snapshot: null, observer: null };
    probe.observer = new MutationObserver(() => {
      const input = document.querySelector('[aria-label="歌曲搜索"]');
      const items = [...document.querySelectorAll('[data-testid="song-search-listbox"] [role="option"]')];
      if (input?.disabled && items.length === 8 && items.every(item => item.disabled)) {
        probe.snapshot = { inputDisabled: input.disabled, optionCount: items.length, disabledCount: items.filter(item => item.disabled).length };
      }
    });
    probe.observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
    window.__lyricsSongResolveProbe = probe;
  });
  const pendingResolve = { requested: false, released: false };
  pendingResolve.response = new Promise(resolve => { pendingResolve.release = resolve; });
  ctx.heldSongResolve = pendingResolve;
  try {
    await options.nth(2).click();
    await expect.poll(() => pendingResolve.requested).toBe(true);
    await ctx.page.waitForFunction(() => window.__lyricsSongResolveProbe?.snapshot, undefined, { timeout: 5_000 });
    assert.equal(pendingResolve.released, false, "the disabled state was observed before releasing the response");
    pendingResolve.released = true;
    pendingResolve.release();
    await combobox.waitFor({ state: "visible" });
    await ctx.page.waitForFunction(() => !document.querySelector('[aria-label="歌曲搜索"]')?.hasAttribute("disabled"));
    assert.match(await combobox.inputValue(), /result 3 - Mock Artist 3/, "mouse selection resolves the clicked option");
    await popup.waitFor({ state: "hidden" });
    assert.deepEqual(await ctx.page.evaluate(() => window.__lyricsSongResolveProbe.snapshot),
      { inputDisabled: true, optionCount: 8, disabledCount: 8 }, "all options disable during resolve, even when inspected after completion");
  } finally {
    pendingResolve.release();
    ctx.heldSongResolve = null;
    await ctx.page.evaluate(() => {
      window.__lyricsSongResolveProbe?.observer.disconnect();
      delete window.__lyricsSongResolveProbe;
    });
  }

  await combobox.fill("enter mock");
  await listbox.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="song-search-listbox"] [role="option"]')?.textContent?.includes("enter mock")
  ));
  await combobox.press("ArrowDown");
  const activeId = await combobox.getAttribute("aria-activedescendant");
  const activeIndex = Number(activeId?.match(/option-(\d+)$/)?.[1]);
  assert.ok(Number.isInteger(activeIndex), `active descendant exposes an option index: ${activeId}`);
  await setNativeDialogDecision("accept", "替换当前歌曲？");
  await combobox.press("Enter");
  await ctx.page.waitForFunction((expectedIndex) => (
    document.querySelector('[aria-label="歌曲搜索"]')?.value === `Resolved result ${expectedIndex + 1} - Mock Artist ${expectedIndex + 1}`
  ), activeIndex);
  assert.match(
    await combobox.inputValue(),
    new RegExp(`Resolved result ${activeIndex + 1} - Mock Artist ${activeIndex + 1}`),
    `Enter resolves active descendant ${activeId}`
  );
  assert.ok(searchRequests.length >= 3, "search route mock received keyboard, Tab, and mouse queries");
  assert.equal(resolveRequests.length, 2, "mouse and Enter each resolve exactly one mocked result");
  assert.match(
    await ctx.page.getByTestId("song-import-aside").textContent(),
    new RegExp(`Resolved result ${activeIndex + 1}.*Mock Artist ${activeIndex + 1}`, "s"),
    "resolved song state is reflected in the combined import panel"
  );
}

export async function assertSongImportAsideBehavior() {
  const aside = ctx.page.getByTestId("song-import-aside");
  const stepper = ctx.page.locator('[data-stepper-presentation="focus"]');
  const manualToggle = aside.getByTestId("song-info-toggle");
  const nextButton = stepper.getByTestId("stepper-next-button");
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
  await ctx.page.evaluate(() => {
    const originalCreateObjectUrl = URL.createObjectURL.bind(URL);
    const originalRevokeObjectUrl = URL.revokeObjectURL.bind(URL);
    const audit = { created: [], revoked: [] };
    window.__songCoverObjectUrlAudit = audit;
    window.__restoreSongCoverObjectUrlAudit = () => {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    };
    URL.createObjectURL = (blob) => {
      const url = originalCreateObjectUrl(blob);
      audit.created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      audit.revoked.push(url);
      originalRevokeObjectUrl(url);
    };
  });
  assert.deepEqual(
    await stepper.locator('.lyrics-stepper-actions button').evaluateAll((buttons) => (
      buttons.map((button) => button.getAttribute('data-testid'))
    )),
    ["stepper-next-button"],
    "the navigation row no longer duplicates the manual adjustment entry"
  );
  assert.equal(await manualToggle.getAttribute("aria-expanded"), "false", "manual song details start collapsed");
  const manualRegionId = await manualToggle.getAttribute("aria-controls");
  assert.ok(manualRegionId, "manual song details expose a controlled region id");
  const manualRegion = ctx.page.locator(`#${manualRegionId}`);
  const originalTitle = (await aside.getByTestId("song-info-summary").locator("dd").first().textContent())?.trim() ?? "";

  await manualToggle.focus();
  await manualToggle.press("Enter");
  const manualEditor = aside.getByTestId("song-info-editor");
  await manualEditor.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => Boolean(document.activeElement?.closest('[data-testid="song-info-editor"]')));
  await manualToggle.waitFor({ state: "detached" });
  assert.equal(await manualToggle.count(), 0, "the summary-only manual entry leaves with the incoming editor");
  assert.equal(
    await manualEditor.evaluate((node) => node.contains(document.activeElement)),
    true,
    "opening manual song details moves focus into the incoming editor"
  );

  assert.equal(await manualRegion.getAttribute("data-song-info-view"), "editor", "the controlled panel swaps to the editor view");
  await nextButton.click();
  assert.equal(
    await ctx.page.locator('[aria-current="step"]').getAttribute("data-step-id"),
    "link",
    "an unresolved manual draft blocks forward step navigation"
  );
  assert.match(
    await ctx.page.getByTestId("app-toast").filter({ hasText: /保存或取消手动调整/ }).textContent() ?? "",
    /保存或取消手动调整/,
    "blocked navigation explains how to resolve the manual draft"
  );
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "song-info-cancel");
  const titleInput = manualEditor.locator('input:not([type="file"])').first();
  await titleInput.fill("Discarded manual title");
  const draftCoverInput = manualEditor.locator('input[type="file"]');
  await draftCoverInput.setInputFiles({ name: "draft-one.png", mimeType: "image/png", buffer: tinyPng });
  await ctx.page.waitForFunction(() => window.__songCoverObjectUrlAudit?.created.length === 1);
  await draftCoverInput.setInputFiles({ name: "draft-two.png", mimeType: "image/png", buffer: tinyPng });
  await ctx.page.waitForFunction(() => {
    const audit = window.__songCoverObjectUrlAudit;
    return Boolean(audit && audit.revoked.includes(audit.created[0]));
  });
  await manualEditor.getByTestId("song-info-cancel").click();
  await ctx.page.waitForFunction(() => {
    const audit = window.__songCoverObjectUrlAudit;
    return Boolean(audit && audit.revoked.includes(audit.created[1]));
  });
  const restoredSummary = aside.getByTestId("song-info-summary");
  await restoredSummary.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "song-info-toggle");
  assert.equal(await manualRegion.getAttribute("data-song-info-view"), "summary", "cancel reverses back to the summary view");
  assert.equal(
    (await restoredSummary.locator("dd").first().textContent())?.trim(),
    originalTitle,
    "cancel discards the uncommitted metadata draft"
  );
  assert.equal(
    await manualToggle.evaluate((node) => document.activeElement === node),
    true,
    "cancel returns focus to the manual adjustment entry"
  );

  await manualToggle.click();
  const saveEditor = aside.getByTestId("song-info-editor");
  await saveEditor.waitFor({ state: "visible" });
  await saveEditor.locator('input:not([type="file"])').first().fill("Saved manual title");
  await saveEditor.locator('input[type="file"]').setInputFiles({
    name: "committed-one.png",
    mimeType: "image/png",
    buffer: tinyPng
  });
  await saveEditor.getByTestId("song-info-save").click();
  const savedSummary = aside.getByTestId("song-info-summary");
  await savedSummary.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "song-info-toggle");
  assert.equal(
    (await savedSummary.locator("dd").first().textContent())?.trim(),
    "Saved manual title",
    "save commits the metadata draft before the reverse animation restores the summary"
  );
  assert.equal(await manualToggle.getAttribute("aria-expanded"), "false", "save closes the manual editor");
  assert.equal(
    await manualToggle.evaluate((node) => document.activeElement === node),
    true,
    "save returns focus to the manual adjustment entry"
  );

  await manualToggle.click();
  const replacementEditor = aside.getByTestId("song-info-editor");
  await replacementEditor.waitFor({ state: "visible" });
  await replacementEditor.locator('input[type="file"]').setInputFiles({
    name: "committed-two.png",
    mimeType: "image/png",
    buffer: tinyPng
  });
  await replacementEditor.getByTestId("song-info-save").click();
  await aside.getByTestId("song-info-summary").waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => {
    const audit = window.__songCoverObjectUrlAudit;
    return Boolean(audit && audit.created.length === 4 && audit.revoked.includes(audit.created[2]));
  });
  const objectUrlAudit = await ctx.page.evaluate(() => window.__songCoverObjectUrlAudit);
  assert.deepEqual(
    objectUrlAudit.revoked,
    objectUrlAudit.created.slice(0, 3),
    "replaced drafts, cancelled drafts, and replaced committed covers each release their object URL once"
  );
  assert.equal(
    objectUrlAudit.revoked.includes(objectUrlAudit.created[3]),
    false,
    "the currently committed local cover remains usable"
  );

  await manualToggle.click();
  const guardedEditor = aside.getByTestId("song-info-editor");
  await guardedEditor.waitFor({ state: "visible" });
  await guardedEditor.locator('input:not([type="file"])').first().fill("Stale manual title");
  const linkInput = ctx.page.locator('input[aria-label="音乐链接"]');
  assert.equal(await linkInput.count(), 1, "the link revision guard targets the unique explicit music URL input");
  const revisionGuardUrl = "https://example.com/revision-guard";
  // Observe the final controlled state while dispatching a focus-independent
  // native input update. Manual-editor autofocus must not redirect the trigger.
  await Promise.all([
    ctx.page.waitForFunction(({ regionId, expectedUrl }) => {
      const inputs = document.querySelectorAll('input[aria-label="音乐链接"]');
      return inputs.length === 1
        && inputs[0] instanceof HTMLInputElement
        && inputs[0].value === expectedUrl
        && document.getElementById(regionId)?.getAttribute("data-song-info-view") === "summary";
    }, { regionId: manualRegionId, expectedUrl: revisionGuardUrl }),
    ctx.page.evaluate((expectedUrl) => {
      const inputs = document.querySelectorAll('input[aria-label="音乐链接"]');
      if (inputs.length !== 1 || !(inputs[0] instanceof HTMLInputElement)) {
        throw new Error(`Expected one music URL input, found ${inputs.length}`);
      }
      const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!nativeValueSetter) throw new Error("Native HTMLInputElement value setter is unavailable");
      nativeValueSetter.call(inputs[0], expectedUrl);
      inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    }, revisionGuardUrl)
  ]);
  assert.equal(await linkInput.inputValue(), revisionGuardUrl, "the external revision is written to the music URL input");
  const guardedSummary = aside.getByTestId("song-info-summary");
  await guardedSummary.waitFor({ state: "visible" });
  await guardedEditor.waitFor({ state: "detached" });
  assert.equal(
    (await guardedSummary.locator("dd").first().textContent())?.trim(),
    "Saved manual title",
    "an external document revision closes the editor without overwriting newer document state"
  );
  assert.equal(await manualToggle.getAttribute("aria-expanded"), "false", "an external document revision resets the editor state");
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "song-info-toggle");
  await linkInput.fill("");
  await manualToggle.focus();

  await manualToggle.press("Tab");
  const activeElementAfterManualTab = await ctx.page.evaluate(() => ({
    tagName: document.activeElement?.tagName ?? null,
    testId: document.activeElement?.getAttribute("data-testid") ?? null,
    text: document.activeElement?.textContent?.trim() ?? null
  }));
  assert.equal(
    activeElementAfterManualTab.testId,
    "stepper-next-button",
    `the summary footer places manual adjustment immediately before Next in keyboard order; received ${JSON.stringify(activeElementAfterManualTab)}`
  );
  await ctx.page.evaluate(() => {
    window.__restoreSongCoverObjectUrlAudit?.();
    delete window.__restoreSongCoverObjectUrlAudit;
    delete window.__songCoverObjectUrlAudit;
  });
}

export async function assertExamplesSurfaceBehavior() {
  await setWindowSize(1000, 700);
  const entry = ctx.page.locator('[data-testid="editor-surface"] [data-testid="examples-button"]');
  await entry.click();
  const surface = ctx.page.getByTestId("examples-surface");
  await ctx.page.locator('[data-testid="examples-surface"][data-surface-state="open"]').waitFor({ state: "visible" });
  const close = ctx.page.getByTestId("examples-close-button");
  await close.waitFor({ state: "visible" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "examples-close-button");

  const geometry = await surface.evaluate((node) => {
    const header = node.querySelector(".examples-wing__header");
    const closeButton = node.querySelector('[data-testid="examples-close-button"]');
    const scroller = node.querySelector(".examples-floor__content-scroll");
    const lastCard = node.querySelector(".example-song-card:last-child");
    if (!(node instanceof HTMLElement) || !(header instanceof HTMLElement) ||
        !(closeButton instanceof HTMLElement) ||
        !(scroller instanceof HTMLElement) || !(lastCard instanceof HTMLElement)) return null;
    scroller.scrollTop = scroller.scrollHeight;
    const toRect = (element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
    };
    return {
      surface: toRect(node),
      header: toRect(header),
      close: toRect(closeButton),
      scroller: toRect(scroller),
      lastCard: toRect(lastCard),
      bottomBlurCount: node.querySelectorAll('[data-testid="examples-bottom-gradual-blur"]').length,
      legacyHeaderCount: node.querySelectorAll(".editor-header").length
    };
  });
  assert.ok(geometry, "examples surface exposes measurable header, scroller, and cards");
  assert.ok(geometry.close.right <= geometry.surface.right + 0.5, `examples close stays inside the right edge: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.close.top >= geometry.header.top && geometry.close.bottom <= geometry.header.bottom, "examples close sits in the top header");
  assert.equal(geometry.bottomBlurCount, 0, "examples no longer render a bottom blur layer");
  assert.equal(geometry.legacyHeaderCount, 0, "examples no longer render the legacy bottom app header");
  assert.ok(geometry.lastCard.bottom <= geometry.scroller.bottom + 1, `the final card scrolls fully into the clear viewport: ${JSON.stringify(geometry)}`);

  await ctx.page.keyboard.press("Escape");
  await ctx.page.locator('[data-testid="examples-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "examples-button");
  assert.equal(await entry.evaluate((node) => document.activeElement === node), true, "Escape restores focus to the examples entry");

  await entry.click();
  await close.waitFor({ state: "visible" });
  await close.click();
  await ctx.page.locator('[data-testid="examples-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });
  await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "examples-button");
  assert.equal(await entry.evaluate((node) => document.activeElement === node), true, "the top-right X restores focus to the examples entry");
}

