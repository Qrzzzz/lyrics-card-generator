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
  await ctx.page.waitForFunction(() => {
    const split = document.querySelector('[data-testid="lyrics-workspace-split"]');
    if (!(split instanceof HTMLElement)) return false;
    return Math.abs(Number.parseFloat(getComputedStyle(split).columnGap) - 8) <= 0.05;
  }, undefined, { polling: 80, timeout: 5_000 });
  const result = await ctx.page.evaluate(() => {
    const editor = document.querySelector('[data-testid="editor-surface"]');
    const workspace = document.querySelector('[data-testid="lyrics-workspace"]');
    const split = document.querySelector('[data-testid="lyrics-workspace-split"]');
    const shared = document.querySelector('[data-testid="lyrics-shared-scroll"]');
    const documentColumn = document.querySelector('#lyrics-workspace-editor');
    const tools = document.querySelector('[data-testid="lyrics-sidebar"]');
    const pageViewport = tools?.querySelector('[data-testid="lyrics-translation-page-viewport"]');
    const toolsPanel = tools?.querySelector('[role="tabpanel"]:not([hidden])');
    const translationPage = toolsPanel?.matches('[data-testid="lyrics-translation-home-page"]')
      ? toolsPanel
      : toolsPanel?.querySelector('[data-testid="lyrics-translation-home-page"]');
    const firstToolsSection = toolsPanel?.querySelector('.lyrics-sidebar-section');
    const commandBar = document.querySelector('[data-testid="lyrics-command-bar"]');
    const statusBar = document.querySelector('[data-testid="lyrics-status-bar"]');
    const editorColumns = document.querySelector('[data-testid="lyrics-editor-columns"]');
    const actions = document.querySelector('.lyrics-stepper-actions');
    const main = document.querySelector('.lyric-editor-main');
    const stepContent = document.querySelector('.lyrics-stepper-content');
    const stepper = editor?.querySelector('[data-stepper-presentation="lyrics-workspace"]');
    const rail = stepper?.querySelector('.lyrics-stepper-rail');
    const heading = rail?.querySelector('[data-stepper-heading-row="true"]');
    const headerActions = heading?.querySelector('[data-testid="editor-header-actions"]');
    const railRect = rail?.getBoundingClientRect();
    const headerActionsRect = headerActions?.getBoundingClientRect();
    const textareas = [...document.querySelectorAll('[data-testid="lyrics-shared-scroll"] textarea:not([data-lyrics-editor-measure="true"])')];
    const rect = (element) => {
      const value = element?.getBoundingClientRect();
      return value ? { x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom } : null;
    };
    const frame = (element) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        top: Number.parseFloat(style.borderTopWidth),
        right: Number.parseFloat(style.borderRightWidth),
        bottom: Number.parseFloat(style.borderBottomWidth),
        left: Number.parseFloat(style.borderLeftWidth),
        radius: style.borderRadius
      };
    };
    const background = (element) => element ? getComputedStyle(element).backgroundColor : null;
    const documentScrollers = documentColumn
      ? [...documentColumn.querySelectorAll('*')].filter((node) => {
          const style = getComputedStyle(node);
          return style.overflowY === 'auto' || style.overflowY === 'scroll';
        })
      : [];
    return {
      editor: editor ? { clientHeight: editor.clientHeight, scrollHeight: editor.scrollHeight, overflowY: getComputedStyle(editor).overflowY } : null,
      workspace: rect(workspace),
      workspaceFrame: frame(workspace),
      workspaceBackground: background(workspace),
      split: split ? {
        ...rect(split),
        sideBySide: split.getAttribute('data-side-by-side'),
        ratio: Number(split.getAttribute('data-editor-ratio')),
        columnGap: Number.parseFloat(getComputedStyle(split).columnGap)
      } : null,
      shared: shared ? { ...rect(shared), overflowX: getComputedStyle(shared).overflowX, overflowY: getComputedStyle(shared).overflowY } : null,
      documentColumn: rect(documentColumn),
      documentFrame: frame(documentColumn),
      documentBackground: background(documentColumn),
      tools: tools ? {
        ...rect(tools),
        clientHeight: tools.clientHeight,
        scrollHeight: tools.scrollHeight,
        activeTab: tools.getAttribute('data-active-tab')
      } : null,
      pageViewport: pageViewport ? {
        ...rect(pageViewport),
        overflowX: getComputedStyle(pageViewport).overflowX,
        overflowY: getComputedStyle(pageViewport).overflowY
      } : null,
      toolsPanel: toolsPanel ? {
        ...rect(toolsPanel),
        clientHeight: toolsPanel.clientHeight,
        scrollHeight: toolsPanel.scrollHeight,
        overflowY: getComputedStyle(toolsPanel).overflowY,
        firstSectionPosition: firstToolsSection ? getComputedStyle(firstToolsSection).position : null
      } : null,
      translationPage: translationPage ? {
        ...rect(translationPage),
        clientHeight: translationPage.clientHeight,
        scrollHeight: translationPage.scrollHeight,
        overflowY: getComputedStyle(translationPage).overflowY
      } : null,
      toolsFrame: frame(tools),
      toolsBackground: background(tools),
      resizerCount: document.querySelectorAll('[data-testid="lyrics-workspace-resizer"]').length,
      sidebarToggleCount: document.querySelectorAll('[data-testid="lyrics-command-sidebar-toggle"]').length,
      commandBar: rect(commandBar),
      commandBarBackground: background(commandBar),
      statusBarBackground: background(statusBar),
      statusInsideCommandBar: Boolean(commandBar && statusBar && commandBar.contains(statusBar)),
      editorColumns: rect(editorColumns),
      documentScrollerCount: documentScrollers.length,
      documentScrollerIsShared: documentScrollers.length === 1 && documentScrollers[0] === shared,
      actions: rect(actions),
      documentRoot: {
        clientHeight: document.documentElement.clientHeight,
        scrollHeight: document.documentElement.scrollHeight,
        scrollY: window.scrollY,
        scrollX: window.scrollX
      },
      main: main ? { clientHeight: main.clientHeight, scrollHeight: main.scrollHeight, overflowY: getComputedStyle(main).overflowY } : null,
      stepContent: stepContent ? { clientHeight: stepContent.clientHeight, scrollHeight: stepContent.scrollHeight, overflowY: getComputedStyle(stepContent).overflowY } : null,
      textareaCount: textareas.length,
      textareaHeights: textareas.map((area) => area.getBoundingClientRect().height),
      textareaWidths: textareas.map((area) => area.getBoundingClientRect().width),
      textareaStyles: textareas.map((area) => ({
        overflowX: getComputedStyle(area).overflowX,
        overflowY: getComputedStyle(area).overflowY,
        resize: getComputedStyle(area).resize,
        surfaceBackground: background(area.closest(".lyrics-editor-column")),
        scrollWidth: area.scrollWidth,
        clientWidth: area.clientWidth
      })),
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      hasPreview: Boolean(document.querySelector('[data-testid="lyric-card-preview"]')),
      hasPreviewToggle: Boolean(document.querySelector('[data-testid="preview-pane-toggle"]')),
      compactChrome: stepper?.getAttribute('data-stepper-compact-chrome'),
      legacyHeaderCount: editor?.querySelectorAll('.editor-header').length ?? -1,
      actionPlacement: headerActions?.getAttribute('data-placement'),
      actionIds: headerActions
        ? [...headerActions.querySelectorAll('button')].map((button) => button.getAttribute('data-testid'))
        : [],
      actionsInsideRail: Boolean(headerActions && rail?.contains(headerActions)),
      actionsFitRail: Boolean(
        headerActionsRect && railRect &&
        headerActionsRect.left >= railRect.left && headerActionsRect.right <= railRect.right
      ),
      railSpansWorkspace: Boolean(
        railRect && workspace &&
        railRect.left <= workspace.getBoundingClientRect().left &&
        railRect.right >= workspace.getBoundingClientRect().right
      ),
      activeStep: document.querySelector('[aria-current="step"]')?.getAttribute("data-step-id")
    };
  });
  const expandedGap = 8;
  const expectedFixedRatio = 2 / 3;
  assert.equal(result.activeStep, "lyrics", `${width}x${height} keeps the lyrics step active`);
  assert.ok(
    result.workspace && result.split && result.shared && result.actions && result.documentColumn && result.tools && result.toolsPanel && result.commandBar,
    `${width}x${height} renders the bounded lyrics split skeleton`
  );
  assert.deepEqual(
    result.workspaceFrame,
    { top: 0, right: 0, bottom: 0, left: 0, radius: "0px" },
    `${width}x${height} removes the outer lyrics-workspace frame`
  );
  assert.deepEqual(
    result.documentFrame,
    { top: 0, right: 0, bottom: 0, left: 0, radius: "0px" },
    `${width}x${height} keeps the editor as an unframed primary surface`
  );
  assert.deepEqual(
    result.toolsFrame,
    { top: 0, right: 0, bottom: 0, left: 0, radius: "0px" },
    `${width}x${height} leaves the expanded utility column unframed`
  );
  assert.deepEqual(
    {
      workspace: result.workspaceBackground,
      commandBar: result.commandBarBackground,
      document: result.documentBackground,
      tools: result.toolsBackground,
      status: result.statusBarBackground
    },
    {
      workspace: "rgba(0, 0, 0, 0)",
      commandBar: "rgba(0, 0, 0, 0)",
      document: "rgba(0, 0, 0, 0)",
      tools: "rgba(0, 0, 0, 0)",
      status: "rgba(0, 0, 0, 0)"
    },
    `${width}x${height} presents the workspace chrome directly on the app canvas`
  );
  assert.ok(result.workspace.x >= -1 && result.workspace.right <= width + 1, `${width}x${height} keeps the workspace inside the viewport`);
  assert.equal(result.split.sideBySide, "true", `${width}x${height} uses the desktop two-column workspace`);
  assert.ok(
    Math.abs(result.split.ratio - expectedFixedRatio) <= 0.002,
    `${width}x${height} gives the always-open inspector its maximum one-third width: ${JSON.stringify(result.split)}`
  );
  assert.ok(
    Math.abs(result.split.columnGap - expandedGap) <= 0.5,
    `${width}x${height} keeps the compact 8px fixed gap: ${JSON.stringify(result.split)}`
  );
  assert.ok(result.documentColumn.width >= 599, `${width}x${height} preserves the minimum editor width: ${result.documentColumn.width}`);
  assert.ok(result.tools.width >= 299, `${width}x${height} preserves the 300px minimum tools width: ${result.tools.width}`);
  assert.ok(
    Math.abs(result.tools.x - result.documentColumn.right - expandedGap) <= 1,
    `${width}x${height} places the tools after one fixed 8px gutter: ${JSON.stringify({ document: result.documentColumn, tools: result.tools })}`
  );
  assert.equal(result.resizerCount, 0, `${width}x${height} exposes no adjustable column separator`);
  assert.equal(result.sidebarToggleCount, 1, `${width}x${height} exposes a desktop collapse control`);
  assert.equal(result.statusInsideCommandBar, true, `${width}x${height} keeps cursor and scope status inside the top command bar`);
  assert.equal(result.editor.scrollHeight, result.editor.clientHeight, `${width}x${height} prevents editor-root scrolling`);
  assert.equal(result.editor.overflowY, "hidden", `${width}x${height} hides editor-root overflow`);
  assert.equal(result.shared.overflowX, "hidden", `${width}x${height} prevents a second horizontal document scroll`);
  assert.equal(result.shared.overflowY, "auto", `${width}x${height} gives the document the main scrollbar`);
  assert.ok(result.documentColumn.right <= result.tools.x + 1, `${width}x${height} editor does not overlap tools`);
  assert.ok(
    result.tools.bottom < result.actions.y,
    `${width}x${height} keeps the sidebar above the step navigation: ${JSON.stringify({ tools: result.tools, actions: result.actions })}`
  );
  if (result.tools.activeTab === "translation") {
    assert.equal(result.pageViewport.overflowY, "hidden", `${width}x${height} clips the shared sidebar page deck`);
    assert.equal(result.toolsPanel.overflowY, "auto", `${width}x${height} gives the active Translation page one bounded scroller`);
    assert.equal(result.translationPage?.overflowY, "auto", `${width}x${height} keeps Translation home as that bounded scroller`);
    assert.ok(
      result.translationPage.y >= result.toolsPanel.y - 1 && result.translationPage.bottom <= result.toolsPanel.bottom + 1,
      `${width}x${height} contains Translation home inside the page viewport`
    );
  } else {
    assert.equal(result.toolsPanel.overflowY, "auto", `${width}x${height} gives the cleanup sidebar one bounded scroller`);
  }
  assert.ok(
    result.toolsPanel.y >= result.tools.y - 1 && result.toolsPanel.bottom <= result.tools.bottom + 1,
    `${width}x${height} clips sidebar content inside the tool column: ${JSON.stringify({ tools: result.tools, panel: result.toolsPanel })}`
  );
  assert.equal(
    result.toolsPanel.firstSectionPosition,
    "static",
    `${width}x${height} keeps the scope section in document flow instead of overlapping scrolled tools`
  );
  assert.equal(result.documentRoot.scrollY, 0, `${width}x${height} keeps the document viewport at the top`);
  assert.equal(result.documentRoot.scrollX, 0, `${width}x${height} prevents focus from horizontally scrolling the stage`);
  assert.ok(result.documentRoot.scrollHeight <= result.documentRoot.clientHeight + 1, `${width}x${height} prevents document-root scrolling`);
  assert.ok(result.main.scrollHeight <= result.main.clientHeight + 1, `${width}x${height} prevents main-root scrolling`);
  assert.equal(result.stepContent.overflowY, "hidden", `${width}x${height} gives the step content no second scrollbar`);
  assert.ok(result.actions.bottom <= height + 1, `${width}x${height} keeps navigation visible`);
  assert.equal(result.hasPreview, false, `${width}x${height} hides the visible preview on step two`);
  assert.equal(result.hasPreviewToggle, false, `${width}x${height} removes the preview toggle on step two`);
  assert.equal(result.compactChrome, "true", `${width}x${height} gives step two the shared compact Stepper chrome`);
  assert.equal(result.legacyHeaderCount, 0, `${width}x${height} removes the separate step-two app header`);
  assert.equal(result.actionPlacement, "stepper", `${width}x${height} places step-two actions in the Stepper heading`);
  assert.deepEqual(
    result.actionIds,
    ["app-command-button", "examples-button", "history-button", "clear-all-button", "settings-button"],
    `${width}x${height} preserves every step-two editor action`
  );
  assert.equal(result.actionsInsideRail, true, `${width}x${height} keeps step-two actions inside the shared rail`);
  assert.equal(result.actionsFitRail, true, `${width}x${height} keeps step-two actions within the rail bounds`);
  assert.equal(result.railSpansWorkspace, true, `${width}x${height} spans the step-two rail across the lyrics workspace`);
  assert.ok(result.commandBar.height >= 40 && result.commandBar.height <= 44.5, `${width}x${height} keeps the semantic command bar compact: ${result.commandBar.height}`);
  assert.ok(
    result.split.y >= result.commandBar.bottom - 1 && result.shared.y >= result.split.y - 1,
    `${width}x${height} reserves the command bar above the shared editor viewport: ${JSON.stringify({ commandBar: result.commandBar, split: result.split, shared: result.shared })}`
  );
  assert.equal(result.documentScrollerCount, 1, `${width}x${height} exposes exactly one editor scroller`);
  assert.equal(result.documentScrollerIsShared, true, `${width}x${height} makes the shared viewport the only editor scroller`);
  assert.ok(result.textareaCount >= 1, `${width}x${height} renders the document editor`);
  if (result.textareaHeights.length === 2) {
    assert.ok(Math.abs(result.textareaHeights[0] - result.textareaHeights[1]) <= 1, `${width}x${height} keeps original and translation equal height`);
  }
  for (const style of result.textareaStyles) {
    assert.equal(style.overflowX, "hidden", `${width}x${height} textarea wraps long lines without horizontal scrolling`);
    assert.equal(style.overflowY, "hidden", `${width}x${height} textarea delegates scrolling to the shared viewport`);
    assert.equal(style.resize, "none", `${width}x${height} textarea disables native resize`);
    assert.ok(style.surfaceBackground && style.surfaceBackground !== "rgba(0, 0, 0, 0)", `${width}x${height} keeps each editor column on a readable content surface`);
    assert.ok(style.scrollWidth <= style.clientWidth + 1, `${width}x${height} textarea has no horizontal overflow: ${JSON.stringify(style)}`);
  }
  assert.equal(new Set(result.textareaStyles.map(style => style.surfaceBackground)).size, 1, `${width}x${height} gives original and translation a consistent surface`);
  assert.ok(result.textareaWidths.every((value) => value >= 260), `${width}x${height} keeps both bilingual editors usable: ${result.textareaWidths}`);
  assert.ok(result.horizontalOverflow <= 1, `${width}x${height} avoids document horizontal overflow: ${result.horizontalOverflow}`);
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
  const firstCommand = ctx.page.getByTestId("lyrics-command-bar").locator("button").first();
  assert.equal(await firstCommand.getAttribute("data-testid"), "lyrics-command-undo", "the top toolbar leads with operation history");
  assert.equal(await ctx.page.getByTestId("lyrics-command-search").isVisible(), true, "tool search stays directly discoverable");

  const keepFixture = "before line\nkeep this exact text\nafter line";
  await fillExact(originalLyrics, keepFixture);
  await selectLyricsRange(originalLyrics, 0, 0);
  assert.equal(
    await ctx.page.getByTestId("lyrics-command-keep-selection").isDisabled(),
    true,
    "keep-selection is unavailable without an explicit selection"
  );
  const keepStart = keepFixture.indexOf("this exact");
  await selectLyricsRange(originalLyrics, keepStart, keepStart + "this exact".length);
  assert.equal(
    await ctx.page.getByTestId("lyrics-command-keep-selection").isEnabled(),
    true,
    "an explicit selection enables keep-selection"
  );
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
  const scopeContext = ctx.page.getByTestId("lyrics-cleanup-context");
  assert.equal(await scopeContext.locator("h2").count(), 0, "scope is presented as a compact context bar instead of a full Section");
  assert.equal(
    await scopeContext.getByRole("group").count(),
    1,
    "the compact context bar contains the current-column / aligned-columns choice"
  );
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
    await ctx.page.getByTestId("lyrics-cleanup-scope-active").getAttribute("aria-pressed"),
    "true",
    "disabling translation resets cleanup to the explicit active-column scope"
  );
  assert.equal(
    await ctx.page.getByTestId("lyrics-cleanup-scope-synchronized").getAttribute("aria-pressed"),
    "false",
    "a hidden translation column cannot leave synchronized cleanup selected"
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

