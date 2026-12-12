import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";
import { ctx, reportDirectory } from "./context.mjs";
import {
  activateLyricsTool,
  assertExportHost,
  fillExact,
  setWindowSize,
  waitForLayoutStable
} from "./helpers.mjs";
import {
  assertSameSelection,
  getLyricsContext,
  selectLyricsRange
} from "./lyrics-input-scenarios.mjs";

export async function assertLyricsWorkspace(width, height) {
  await setWindowSize(width, height);
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-sidebar"));
  const layout = await ctx.page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const root = document.documentElement;
    const editor = document.querySelector('[data-testid="editor-surface"]');
    const column = document.querySelector('#lyrics-workspace-editor');
    const shared = column.querySelector('[data-testid="lyrics-shared-scroll"]');
    const scrollers = [...column.querySelectorAll("*")].filter(node => /^(auto|scroll)$/.test(getComputedStyle(node).overflowY));
    const areas = [...shared.querySelectorAll('textarea:not([data-lyrics-editor-measure="true"])')];
    return {
      sidebar: rect('[data-testid="lyrics-sidebar"]'),
      panel: rect('[data-testid="lyrics-sidebar"] [role="tabpanel"]:not([hidden])'),
      actions: rect(".lyrics-stepper-actions"),
      column: column.getBoundingClientRect(),
      toolbar: rect('[data-testid="lyrics-command-bar"]'),
      outsideOverflow: Math.max(root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight, editor.scrollHeight - editor.clientHeight),
      singleScroller: scrollers.length === 1 && scrollers[0] === shared,
      columns: areas.map(area => ({ height: area.clientHeight, overflow: area.scrollWidth - area.clientWidth }))
    };
  });
  const { sidebar, panel, actions, column, toolbar, columns } = layout;
  const size = `${width}x${height}`;
  assert.ok(layout.outsideOverflow <= 1, `${size} keeps scrolling inside the workspace`);
  assert.ok(toolbar.bottom <= column.top + 1 && column.right <= sidebar.left + 1, `${size} keeps editing controls clear of the text`);
  assert.ok(panel.top >= sidebar.top - 1 && panel.bottom <= sidebar.bottom + 1, `${size} keeps tools inside the sidebar`);
  assert.ok(sidebar.bottom <= actions.top + 1 && actions.bottom <= height + 1, `${size} keeps navigation visible`);
  assert.ok(layout.singleScroller, `${size} gives both columns a single shared scrollbar`);
  assert.equal(columns.length, 2, `${size} displays both lyrics and translation`);
  assert.ok(columns.every(area => area.overflow <= 1 && Math.abs(area.height - columns[0].height) <= 1), `${size} wraps both columns at equal height`);
  if (ctx.runVisualDiagnostics) {
    await ctx.page.screenshot({ path: path.join(reportDirectory, `step-two-${width}x${height}.png`), fullPage: false });
  }
  await assertExportHost(`step two ${width}x${height}`);
}

export async function assertLyricsWorkbenchOperations(originalLyrics, translationLyrics, originalFixture, translationFixture) {
  // Operate through real selections and keyboard events so undo history and
  // sidebar commands are validated at the same boundary users exercise.
  await setWindowSize(1280, 900);
  await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "visible" });
  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();
  assert.equal(await ctx.page.getByTestId("lyrics-command-search").isVisible(), true, "tool search stays directly discoverable");

  const keepFixture = "before line\nkeep this exact text\nafter line";
  await fillExact(originalLyrics, keepFixture);
  await selectLyricsRange(originalLyrics, 0, 0);
  const keepStart = keepFixture.indexOf("this exact");
  await selectLyricsRange(originalLyrics, keepStart, keepStart + "this exact".length);
  await ctx.page.getByTestId("lyrics-command-keep-selection").click();
  await ctx.page.getByTestId("lyrics-keep-selection-apply").click();
  assert.equal(
    await originalLyrics.inputValue(),
    "this exact",
    "keep-selection removes every character outside the exact browser selection"
  );
  assert.deepEqual(
    await originalLyrics.evaluate((node) => ({ start: node.selectionStart, end: node.selectionEnd })),
    { start: 0, end: "this exact".length },
    "keep-selection restores the retained range as the active selection"
  );
  await ctx.page.getByTestId("lyrics-command-undo").click();
  assert.equal(await originalLyrics.inputValue(), keepFixture, "keep-selection participates in operation-level undo");
  await ctx.page.getByTestId("lyrics-command-redo").click();
  assert.equal(await originalLyrics.inputValue(), "this exact", "redo reapplies keep-selection");
  await ctx.page.getByTestId("lyrics-command-undo").click();

  const translationKeepFixture = "avant\ngarder exactement ceci\naprès";
  await fillExact(translationLyrics, translationKeepFixture);
  const translationKeepStart = translationKeepFixture.indexOf("exactement");
  await selectLyricsRange(
    translationLyrics,
    translationKeepStart,
    translationKeepStart + "exactement".length
  );
  await ctx.page.getByTestId("lyrics-command-keep-selection").click();
  await ctx.page.getByTestId("lyrics-keep-selection-apply").click();
  assert.equal(
    await translationLyrics.inputValue(),
    "exactement",
    "keep-selection applies to the active translation column"
  );
  assert.equal(
    await originalLyrics.inputValue(),
    keepFixture,
    "keeping a translation selection leaves the original column untouched"
  );
  await ctx.page.getByTestId("lyrics-command-undo").click();

  const scopedFixture = "alpha  \nkeep\u200B\nomega  ";
  await fillExact(originalLyrics, scopedFixture);
  await selectLyricsRange(originalLyrics, 0, "alpha  ".length);
  await ctx.page.waitForFunction(() => /原文第 1.*1 行/.test(
    document.querySelector('[data-testid="lyrics-cleanup-scope-summary"]')?.textContent ?? ""
  ));
  await activateLyricsTool("paste");
  await ctx.page.waitForFunction(() => document.querySelector('[data-testid="lyrics-operation-feedback"]')?.textContent?.includes("粘贴"));
  assert.equal(
    await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab"),
    "cleanup",
    "direct cleanup commands do not disturb the active inspector tab"
  );
  assert.equal(
    await originalLyrics.inputValue(),
    "alpha\nkeep\u200B\nomega  ",
    "paste cleanup affects only the selected line and leaves out-of-range text untouched"
  );
  assert.equal(await ctx.page.getByTestId("lyrics-command-undo").isEnabled(), true, "a programmatic cleanup enables immediate undo");
  await ctx.page.getByTestId("lyrics-command-undo").click();
  assert.equal(await originalLyrics.inputValue(), scopedFixture, "undo restores the exact pre-cleanup document");
  assert.equal(await ctx.page.getByTestId("lyrics-command-redo").isEnabled(), true, "undo exposes operation-level redo");
  await ctx.page.getByTestId("lyrics-command-redo").click();
  assert.equal(await originalLyrics.inputValue(), "alpha\nkeep\u200B\nomega  ", "redo reapplies the scoped cleanup");
  await ctx.page.getByTestId("lyrics-command-undo").click();

  const blankFixture = "alpha\n\n\nomega";
  await fillExact(originalLyrics, blankFixture);
  await selectLyricsRange(originalLyrics, 0, 0);
  await activateLyricsTool("collapse");
  assert.equal(await originalLyrics.inputValue(), "alpha\n\nomega", "blank-line shortcut collapses consecutive blanks in the active scope");
  await ctx.page.getByTestId("lyrics-command-undo").click();
  assert.equal(await originalLyrics.inputValue(), blankFixture, "blank-line shortcut participates in operation-level undo");

  const previewFixture = "[Verse 1]\n[00:01.00]World\nEnd";
  await fillExact(originalLyrics, previewFixture);
  await selectLyricsRange(originalLyrics, 0, 0);
  assert.notEqual(await ctx.page.getByTestId("lyrics-cleanup-more").getAttribute("open"), null, "specialized cleanup disclosure auto-expands when LRC or paragraph tags are detected");
  await ctx.page.getByTestId("lyrics-cleanup-lrc-preview").click();
  await ctx.page.getByTestId("lyrics-cleanup-lrc-preview-result").waitFor({ state: "visible" });
  assert.equal(
    await ctx.page.getByTestId("lyrics-cleanup-lrc-preview-result").evaluate((node) => Boolean(node.closest(".lyrics-sidebar-operation"))),
    true,
    "LRC preview expands inline beneath its operation"
  );
  assert.equal(await originalLyrics.inputValue(), previewFixture, "LRC preview is non-mutating");
  await ctx.page.getByTestId("lyrics-cleanup-lrc-apply").click();
  assert.equal(await originalLyrics.inputValue(), "[Verse 1]\nWorld\nEnd", "LRC cleanup applies only after preview confirmation");
  await ctx.page.getByTestId("lyrics-command-undo").click();
  await ctx.page.getByTestId("lyrics-tags-preview").click();
  await ctx.page.getByTestId("lyrics-tags-preview-result").waitFor({ state: "visible" });
  assert.equal(await originalLyrics.inputValue(), previewFixture, "paragraph-label preview is non-mutating");
  await ctx.page.getByTestId("lyrics-tags-apply").click();
  assert.equal(await originalLyrics.inputValue(), "[00:01.00]World\nEnd", "paragraph-label cleanup applies only after explicit confirmation");
  await ctx.page.getByTestId("lyrics-command-undo").click();

  const nonAlignedLyrics = "one\n\nkeep\ntwo";
  const nonAlignedTranslation = "uno\ntranslated content\nmantener\ndos";
  await fillExact(originalLyrics, nonAlignedLyrics);
  await fillExact(translationLyrics, nonAlignedTranslation);
  await selectLyricsRange(originalLyrics, 0, 0);
  await ctx.page.getByTestId("lyrics-cleanup-scope-synchronized").click();
  assert.match(
    await ctx.page.getByTestId("lyrics-cleanup-scope-summary").textContent(),
    /原文\/译文全栏/,
    "the synchronized whole-document context explicitly names both columns"
  );
  await ctx.page.getByTestId("lyrics-cleanup-blank-all-preview").click();
  await ctx.page.getByTestId("lyrics-cleanup-blank-all-preview-result").waitFor({ state: "visible" });
  assert.match(await ctx.page.getByTestId("lyrics-cleanup-blank-all-preview-result").textContent(), /0 个空行/, "zero-change synchronized cleanup reports an explicit preview");
  assert.equal(await ctx.page.getByTestId("lyrics-cleanup-blank-all").isDisabled(), true, "zero-change synchronized cleanup cannot silently mutate either column");
  assert.equal(await originalLyrics.inputValue(), nonAlignedLyrics, "synchronized cleanup preserves an original-only blank row");
  assert.equal(await translationLyrics.inputValue(), nonAlignedTranslation, "synchronized cleanup preserves the translated content aligned to that row");

  const alignedLyrics = "one\n\nkeep\ntwo";
  const alignedTranslation = "uno\n\nmantener\ndos";
  await fillExact(originalLyrics, alignedLyrics);
  await fillExact(translationLyrics, alignedTranslation);
  await selectLyricsRange(originalLyrics, 0, 0);
  assert.equal(await ctx.page.getByTestId("lyrics-cleanup-blank-all").isEnabled(), true, "mutually blank rows enable the explicit synchronized confirmation");
  await ctx.page.getByTestId("lyrics-cleanup-blank-all").click();
  assert.equal(await originalLyrics.inputValue(), "one\nkeep\ntwo", "synchronized cleanup removes a mutually blank row from the original");
  assert.equal(await translationLyrics.inputValue(), "uno\nmantener\ndos", "synchronized cleanup removes the same row from the translation");
  await ctx.page.getByTestId("lyrics-command-undo").click();
  assert.equal(await originalLyrics.inputValue(), alignedLyrics, "undo restores synchronized original rows");
  assert.equal(await translationLyrics.inputValue(), alignedTranslation, "undo restores synchronized translation rows");

  const navigationFixture = Array.from({ length: 60 }, (_, index) => (
    index === 19 || index === 20
      ? "repeat chorus"
      : index === 41
        ? "hidden\u200Bcharacter"
        : `navigation line ${index + 1}`
  )).join("\n");
  const navigationTranslation = Array.from({ length: 60 }, (_, index) => `译文行 ${index + 1}`).join("\n");
  await fillExact(originalLyrics, navigationFixture);
  await fillExact(translationLyrics, navigationTranslation);
  const anchorStart = navigationFixture.indexOf("hidden\u200Bcharacter");
  await selectLyricsRange(originalLyrics, anchorStart, anchorStart + "hidden\u200Bcharacter".length, 0.62);
  const beforeTabChange = await getLyricsContext(originalLyrics);
  assert.ok(beforeTabChange.scrollTop > 0, "tab-state regression starts from a scrolled editor anchor");
  const sidebarTabBeforeReview = await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab");
  await activateLyricsTool("budget");
  await ctx.page.getByTestId("lyrics-review-panel").waitFor({ state: "visible" });
  const afterTabChange = await getLyricsContext(originalLyrics);
  assertSameSelection(beforeTabChange, afterTabChange, "opening the toolbar review");
  assert.ok(Math.abs(afterTabChange.scrollTop - beforeTabChange.scrollTop) <= 1, "opening toolbar review preserves shared scroll position");
  assert.equal(
    await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab"),
    "review",
    "diagnostics are integrated into the Review workspace"
  );
  assert.ok(await ctx.page.getByTestId("lyrics-review-issue").count() >= 2, "Review reports repeated and invisible-character diagnostics without deleting lyrics");
  assert.equal(await originalLyrics.inputValue(), navigationFixture, "Review diagnostics never silently remove repeated choruses");
  const invisibleIssue = ctx.page.getByTestId("lyrics-review-issue").filter({ hasText: "不可见" }).first();
  await invisibleIssue.click();
  await expect(ctx.page.getByTestId("lyrics-command-position")).toContainText("第 42 / 60 行");

  await activateLyricsTool("budget");
  await ctx.page.getByTestId("lyrics-line-budget").waitFor({ state: "visible" });
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar-tab-review").count(), 1, "Review is an independent sidebar workspace");
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar-tab-source").count(), 0, "Source is removed from the sidebar tabs");
  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();

  await ctx.page.getByTestId("lyrics-command-fetch").click();
  const fetchPanel = ctx.page.getByTestId("lyrics-fetch-panel-boundary");
  await fetchPanel.waitFor({ state: "visible" });
  const fetchPanelGeometry = await ctx.page.evaluate(() => {
    const panel = document.querySelector('[data-testid="lyrics-fetch-panel-boundary"]');
    const workspace = document.querySelector('[data-testid="lyrics-workspace"]');
    if (!panel) return null;
    const rect = panel.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      insideWorkspace: Boolean(workspace?.contains(panel)),
      positioning: panel.getAttribute("data-positioning")
    };
  });
  assert.ok(fetchPanelGeometry, "lyrics fetch panel geometry should be measurable");
  assert.equal(fetchPanelGeometry.insideWorkspace, false, "lyrics fetch panel renders via Portal outside overflow-hidden workspace");
  assert.equal(fetchPanelGeometry.positioning, "portal", "lyrics fetch panel uses portal positioning");
  assert.ok(fetchPanelGeometry.left >= 0, `lyrics fetch panel must not clip off left edge (left=${fetchPanelGeometry.left})`);
  assert.ok(fetchPanelGeometry.right <= fetchPanelGeometry.viewportWidth, `lyrics fetch panel must not clip off right edge (right=${fetchPanelGeometry.right}, vw=${fetchPanelGeometry.viewportWidth})`);
  assert.ok(fetchPanelGeometry.top >= 0 && fetchPanelGeometry.bottom <= fetchPanelGeometry.viewportHeight, "lyrics fetch panel stays within vertical viewport");
  assert.ok(fetchPanelGeometry.width >= 300, `lyrics fetch panel remains readable width (width=${fetchPanelGeometry.width})`);
  assert.equal(
    await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab"),
    sidebarTabBeforeReview,
    "independent fetch action does not replace the active editing inspector"
  );
  await ctx.page.getByTestId("lyrics-fetch-close").click();

  await fillExact(originalLyrics, originalFixture);
  await fillExact(translationLyrics, translationFixture);
  await ctx.page.getByTestId("lyrics-sidebar-tab-translation").click();

  const hiddenEditorFixture = `${originalFixture}\noriginal tail  `;
  await fillExact(originalLyrics, hiddenEditorFixture);
  await fillExact(translationLyrics, translationFixture);
  await selectLyricsRange(originalLyrics, 0, 0);
  await selectLyricsRange(translationLyrics, 0, 0);
  const translationToggle = ctx.page.getByTestId("translation-toggle");
  await translationToggle.click();
  await translationLyrics.waitFor({ state: "detached" });
  assert.match(
    await ctx.page.getByTestId("lyrics-command-position").textContent(),
    /原文/,
    "disabling the active translation editor transfers command scope to the visible original"
  );
  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();
  assert.equal(
    await ctx.page.getByTestId("lyrics-cleanup-scope-synchronized").count(),
    0,
    "disabling translation hides the aligned-column scope switcher in single-column mode"
  );
  assert.match(
    await ctx.page.getByTestId("lyrics-cleanup-scope-summary").textContent(),
    /原文全栏/,
    "disabling translation resets cleanup summary to the visible original column"
  );
  await activateLyricsTool("paste");
  assert.equal(
    await originalLyrics.inputValue(),
    `${originalFixture}\noriginal tail`,
    "cleanup after hiding translation edits the visible original instead of the detached translation"
  );
  await ctx.page.getByTestId("lyrics-command-undo").click();
  assert.equal(await originalLyrics.inputValue(), hiddenEditorFixture, "hidden-editor scope cleanup remains undoable");
  await ctx.page.getByTestId("lyrics-sidebar-tab-translation").click();
  await translationToggle.click();
  await translationLyrics.waitFor({ state: "visible" });
  assert.equal(
    await translationLyrics.inputValue(),
    translationFixture,
    "hiding translation and cleaning the original leaves hidden translation text untouched"
  );
  await fillExact(originalLyrics, originalFixture);
  await fillExact(translationLyrics, translationFixture);
}

