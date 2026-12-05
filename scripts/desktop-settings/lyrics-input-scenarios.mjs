import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { ctx } from "./context.mjs";
import { activateLyricsTool, fillExact, waitForLayoutStable } from "./helpers.mjs";

export async function getLyricsContext(editor) {
  return editor.evaluate((node) => {
    const scroll = node.closest('[data-testid="lyrics-shared-scroll"]');
    if (!(scroll instanceof HTMLElement)) throw new Error("shared lyrics scroll missing");
    const value = node.value;
    const start = node.selectionStart;
    const end = node.selectionEnd;
    const lineCount = Math.max(1, value.split(/\r?\n/).length);
    const lineIndex = value.slice(0, start).split(/\r?\n/).length - 1;
    const scrollRect = scroll.getBoundingClientRect();
    const editorRect = node.getBoundingClientRect();
    const editorContentTop = editorRect.top - scrollRect.top + scroll.scrollTop;
    const lineRatio = lineCount > 1 ? lineIndex / (lineCount - 1) : 0;
    return {
      start,
      end,
      selectedText: value.slice(start, end),
      lineIndex,
      lineCount,
      scrollTop: scroll.scrollTop,
      maxScroll: Math.max(0, scroll.scrollHeight - scroll.clientHeight),
      anchorOffset: editorContentTop + node.scrollHeight * lineRatio - scroll.scrollTop,
      focused: document.activeElement === node,
      activeTestId: document.activeElement?.getAttribute("data-testid") ?? "",
      activeRole: document.activeElement?.getAttribute("role") ?? ""
    };
  });
}

export function assertSameSelection(before, after, label) {
  assert.deepEqual(
    { start: after.start, end: after.end, selectedText: after.selectedText, lineIndex: after.lineIndex },
    { start: before.start, end: before.end, selectedText: before.selectedText, lineIndex: before.lineIndex },
    `${label} preserves selection and logical line`
  );
}

export async function waitForSameSelection(editor, expected, timeout = 5_000) {
  await expect.poll(async () => {
    const current = await getLyricsContext(editor);
    return { start: current.start, end: current.end, selectedText: current.selectedText, lineIndex: current.lineIndex };
  }, { timeout }).toEqual({ start: expected.start, end: expected.end, selectedText: expected.selectedText, lineIndex: expected.lineIndex });
  return getLyricsContext(editor);
}

export async function selectLyricsRange(editor, start, end, scrollRatio = null) {
  await editor.evaluate((node, selection) => {
    node.focus();
    node.setSelectionRange(selection.start, selection.end);
    node.dispatchEvent(new Event("select", { bubbles: true }));
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Shift" }));
    const scroll = node.closest('[data-testid="lyrics-shared-scroll"]');
    if (scroll instanceof HTMLElement && selection.scrollRatio !== null) {
      scroll.scrollTop = Math.max(
        0,
        Math.round((scroll.scrollHeight - scroll.clientHeight) * selection.scrollRatio)
      );
    }
  }, { start, end, scrollRatio });
}

export async function measureLyricsInputChangeStructure(editor) {
  return editor.evaluate(async (node) => {
    const scroll = node.closest('[data-testid="lyrics-shared-scroll"]');
    const workspace = node.closest('[data-testid="lyrics-workspace"]');
    if (!(scroll instanceof HTMLElement) || !(workspace instanceof HTMLElement)) {
      throw new Error("lyrics input performance fixture is unavailable");
    }

    const editors = Array.from(workspace.querySelectorAll('[data-testid^="lyrics-editor-"]'))
      .filter((candidate) => candidate instanceof HTMLTextAreaElement);
    const mirrors = Array.from(workspace.querySelectorAll('[data-lyrics-editor-measure="true"]'))
      .filter((candidate) => candidate instanceof HTMLTextAreaElement);
    const heightParity = mirrors.length === editors.length
      ? (() => {
          const referenceContentHeights = editors.map((textarea) => {
            const clone = textarea.cloneNode(false);
            clone.removeAttribute("id");
            clone.removeAttribute("data-testid");
            clone.setAttribute("aria-hidden", "true");
            clone.tabIndex = -1;
            clone.value = textarea.value;
            Object.assign(clone.style, {
              position: "absolute",
              inset: "0 auto auto 0",
              width: "100%",
              height: "auto",
              maxHeight: "none",
              visibility: "hidden",
              pointerEvents: "none"
            });
            textarea.parentElement?.append(clone);
            const height = clone.scrollHeight;
            clone.remove();
            return height;
          });
          const viewportFloor = Math.max(280, scroll.clientHeight - 24);
          return {
            referenceCommonHeight: Math.max(viewportFloor, ...referenceContentHeights),
            mirrorCommonHeight: Math.max(viewportFloor, ...mirrors.map((mirror) => mirror.scrollHeight)),
            liveStyleHeights: editors.map((textarea) => Number.parseFloat(textarea.style.height))
          };
        })()
      : null;
    const counts = {
      sharedScrollRectReads: 0,
      editorRectReads: 0,
      editorScrollHeightReads: 0,
      mirrorScrollHeightReads: 0,
      liveEditorHeightWrites: 0
    };
    const restorers = [];
    const patchMethod = (target, property, counter) => {
      const ownDescriptor = Object.getOwnPropertyDescriptor(target, property);
      const original = target[property].bind(target);
      Object.defineProperty(target, property, {
        configurable: true,
        value: (...args) => {
          counts[counter] += 1;
          return original(...args);
        }
      });
      restorers.push(() => {
        if (ownDescriptor) Object.defineProperty(target, property, ownDescriptor);
        else delete target[property];
      });
    };
    const patchGetter = (target, property, counter) => {
      let prototype = target;
      let descriptor;
      while (prototype && !descriptor) {
        descriptor = Object.getOwnPropertyDescriptor(prototype, property);
        prototype = Object.getPrototypeOf(prototype);
      }
      if (!descriptor?.get) throw new Error(`${property} getter is unavailable`);
      const ownDescriptor = Object.getOwnPropertyDescriptor(target, property);
      Object.defineProperty(target, property, {
        configurable: true,
        get: () => {
          counts[counter] += 1;
          return descriptor.get.call(target);
        }
      });
      restorers.push(() => {
        if (ownDescriptor) Object.defineProperty(target, property, ownDescriptor);
        else delete target[property];
      });
    };
    const readAnchorContext = () => {
      const value = node.value;
      const lineCount = Math.max(1, value.split(/\r?\n/).length);
      const lineIndex = value.slice(0, node.selectionStart).split(/\r?\n/).length - 1;
      const scrollRect = HTMLElement.prototype.getBoundingClientRect.call(scroll);
      const editorRect = HTMLElement.prototype.getBoundingClientRect.call(node);
      const editorContentTop = editorRect.top - scrollRect.top + scroll.scrollTop;
      const lineRatio = lineCount > 1 ? lineIndex / (lineCount - 1) : 0;
      const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
      const editorScrollHeight = scrollHeightDescriptor?.get?.call(node) ?? node.scrollHeight;
      return {
        selectionStart: node.selectionStart,
        selectionEnd: node.selectionEnd,
        lineIndex,
        scrollTop: scroll.scrollTop,
        anchorOffset: editorContentTop + editorScrollHeight * lineRatio - scroll.scrollTop,
        focused: document.activeElement === node
      };
    };

    const insertionPoint = node.value.indexOf("performance line 41");
    if (insertionPoint < 0) throw new Error("80-line performance fixture is missing");
    node.focus();
    node.setSelectionRange(insertionPoint, insertionPoint);
    scroll.scrollTop = Math.round((scroll.scrollHeight - scroll.clientHeight) * 0.5);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    patchMethod(scroll, "getBoundingClientRect", "sharedScrollRectReads");
    for (const textarea of editors) {
      patchMethod(textarea, "getBoundingClientRect", "editorRectReads");
      patchGetter(textarea, "scrollHeight", "editorScrollHeightReads");
    }
    for (const mirror of mirrors) patchGetter(mirror, "scrollHeight", "mirrorScrollHeightReads");

    const heightObserver = new MutationObserver((records) => {
      counts.liveEditorHeightWrites += records.filter((record) => (
        record.type === "attributes" &&
        record.attributeName === "style" &&
        editors.includes(record.target)
      )).length;
    });
    for (const textarea of editors) {
      heightObserver.observe(textarea, { attributes: true, attributeFilter: ["style"] });
    }

    try {
      const insertedText = "inserted performance line\n";
      const nextValue = `${node.value.slice(0, insertionPoint)}${insertedText}${node.value.slice(insertionPoint)}`;
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!valueSetter) throw new Error("textarea value setter is unavailable");
      valueSetter.call(node, nextValue);
      const nextCaret = insertionPoint + insertedText.length;
      node.setSelectionRange(nextCaret, nextCaret);
      const beforeDispatch = readAnchorContext();
      node.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        data: insertedText,
        inputType: "insertText"
      }));
      counts.liveEditorHeightWrites += heightObserver.takeRecords().length;
      const synchronous = { ...counts };
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      counts.liveEditorHeightWrites += heightObserver.takeRecords().length;
      const settled = readAnchorContext();
      return {
        editorCount: editors.length,
        mirrorCount: mirrors.length,
        heightParity,
        synchronous,
        settled: { ...counts },
        behavior: {
          beforeDispatch,
          settled,
          valueApplied: node.value === nextValue
        }
      };
    } finally {
      heightObserver.disconnect();
      for (const restore of restorers.reverse()) restore();
    }
  });
}

export async function assertLyricsInputEditingSemantics(originalLyrics, translationLyrics) {
  const originalFixture = Array.from(
    { length: 80 },
    (_, index) => `input line ${String(index + 1).padStart(2, "0")} original cadence`
  ).join("\n");
  const translationFixture = Array.from(
    { length: 80 },
    (_, index) => `input line ${String(index + 1).padStart(2, "0")} translated cadence`
  ).join("\n");
  await fillExact(originalLyrics, originalFixture);
  await fillExact(translationLyrics, translationFixture);
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));

  // A native selection notification can arrive before the input's scheduled
  // viewport restoration. Keep both in one task to exercise that ordering.
  const rapidSelection = await originalLyrics.evaluate(async (node) => {
    node.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) throw new Error("textarea value setter is unavailable");
    setter.call(node, "rapid x selection");
    node.setSelectionRange(7, 7);
    node.dispatchEvent(new InputEvent("input", { bubbles: true, data: "x", inputType: "insertText" }));
    node.setSelectionRange(6, 7);
    node.dispatchEvent(new Event("select", { bubbles: true }));
    node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowRight", shiftKey: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return { start: node.selectionStart, end: node.selectionEnd, selectedText: node.value.slice(node.selectionStart, node.selectionEnd) };
  });
  assert.deepEqual(rapidSelection, { start: 6, end: 7, selectedText: "x" }, "a fresh native selection supersedes pending input restoration");
  await fillExact(originalLyrics, originalFixture);

  const scrollCases = [
    { label: "top", line: 1, ratio: 0 },
    { label: "middle", line: 41, ratio: 0.5 },
    { label: "bottom", line: 80, ratio: 1 }
  ];
  for (const testCase of scrollCases) {
    await fillExact(originalLyrics, originalFixture);
    const marker = `input line ${String(testCase.line).padStart(2, "0")}`;
    const caret = originalFixture.indexOf(marker) + marker.length;
    await selectLyricsRange(originalLyrics, caret, caret, testCase.ratio);
    await expect.poll(async () => { const selection = await getLyricsContext(originalLyrics); return { start: selection.start, end: selection.end }; }).toEqual({ start: caret, end: caret });
    const before = await getLyricsContext(originalLyrics);
    await originalLyrics.pressSequentially("x");
    await ctx.page.waitForFunction(
      ({ expected, testId }) => document.querySelector(`[data-testid="${testId}"]`)?.value === expected,
      {
        expected: `${originalFixture.slice(0, caret)}x${originalFixture.slice(caret)}`,
        testId: "lyrics-editor-original"
      }
    );
    const after = await getLyricsContext(originalLyrics);
    assert.equal(after.start, caret + 1, `${testCase.label} typing advances the caret once`);
    assert.equal(after.end, caret + 1, `${testCase.label} typing keeps a collapsed caret`);
    assert.equal(after.focused, true, `${testCase.label} typing preserves focus`);
    assert.ok(
      Math.abs(after.scrollTop - before.scrollTop) <= 1,
      `${testCase.label} typing preserves shared scroll: ${JSON.stringify({ before, after })}`
    );

    if (testCase.label === "middle") {
      await originalLyrics.press("ArrowLeft");
      await expect.poll(async () => {
        const directional = await getLyricsContext(originalLyrics);
        return { start: directional.start, end: directional.end };
      }, { message: "ArrowLeft moves the controlled caret without changing text" }).toEqual({ start: caret, end: caret });
      await originalLyrics.press("Shift+ArrowRight");
      await expect.poll(async () => {
        const directional = await getLyricsContext(originalLyrics);
        return { start: directional.start, end: directional.end, selectedText: directional.selectedText };
      }, { message: "Shift+ArrowRight preserves the native selection range" }).toEqual({ start: caret, end: caret + 1, selectedText: "x" });
      await originalLyrics.evaluate((node) => {
        node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const clicked = await getLyricsContext(originalLyrics);
      assert.deepEqual(
        { start: clicked.start, end: clicked.end, selectedText: clicked.selectedText },
        { start: caret, end: caret + 1, selectedText: "x" },
        "click notification does not stale or collapse the current selection"
      );
    }
  }

  await fillExact(originalLyrics, originalFixture);
  const imeMarker = "input line 41";
  const imeCaret = originalFixture.indexOf(imeMarker) + imeMarker.length;
  const imeResult = await originalLyrics.evaluate(async (node, caret) => {
    const lifecycle = [];
    const onCompositionStart = () => lifecycle.push("compositionstart");
    const onCompositionUpdate = () => lifecycle.push("compositionupdate");
    const onCompositionEnd = () => lifecycle.push("compositionend");
    const onInput = (event) => lifecycle.push(`input:${event.isComposing ? "composing" : "committed"}`);
    node.addEventListener("compositionstart", onCompositionStart);
    node.addEventListener("compositionupdate", onCompositionUpdate);
    node.addEventListener("compositionend", onCompositionEnd);
    node.addEventListener("input", onInput);
    try {
      node.focus();
      node.setSelectionRange(caret, caret);
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      const insertedText = "中文";
      const expected = `${node.value.slice(0, caret)}${insertedText}${node.value.slice(caret)}`;
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!valueSetter) throw new Error("textarea value setter is unavailable");
      valueSetter.call(node, expected);
      node.setSelectionRange(caret + insertedText.length, caret + insertedText.length);
      node.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: insertedText }));
      node.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        data: insertedText,
        inputType: "insertCompositionText",
        isComposing: true
      }));
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: insertedText }));
      node.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        data: insertedText,
        inputType: "insertText",
        isComposing: false
      }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        lifecycle,
        valueApplied: node.value === expected,
        selectionStart: node.selectionStart,
        selectionEnd: node.selectionEnd,
        focused: document.activeElement === node,
        expectedCaret: caret + insertedText.length
      };
    } finally {
      node.removeEventListener("compositionstart", onCompositionStart);
      node.removeEventListener("compositionupdate", onCompositionUpdate);
      node.removeEventListener("compositionend", onCompositionEnd);
      node.removeEventListener("input", onInput);
    }
  }, imeCaret);
  assert.deepEqual(
    imeResult.lifecycle,
    ["compositionstart", "compositionupdate", "input:composing", "compositionend", "input:committed"],
    "Chinese IME keeps its native composition lifecycle"
  );
  assert.equal(imeResult.valueApplied, true, "Chinese IME commits its controlled value");
  assert.deepEqual(
    { start: imeResult.selectionStart, end: imeResult.selectionEnd, focused: imeResult.focused },
    { start: imeResult.expectedCaret, end: imeResult.expectedCaret, focused: true },
    "Chinese IME preserves the committed caret and focus"
  );

  const undoFixture = "undo alpha\nundo beta";
  await fillExact(originalLyrics, undoFixture);
  const undoCaret = "undo alpha".length;
  await selectLyricsRange(originalLyrics, undoCaret, undoCaret);
  await ctx.page.keyboard.insertText("Z");
  const redoValue = "undo alphaZ\nundo beta";
  await ctx.page.waitForFunction(
    (expected) => document.querySelector('[data-testid="lyrics-editor-original"]')?.value === expected,
    redoValue
  );
  await ctx.page.keyboard.press("Control+Z");
  await ctx.page.waitForFunction(
    (expected) => document.querySelector('[data-testid="lyrics-editor-original"]')?.value === expected,
    undoFixture
  );
  await ctx.page.keyboard.press("Control+Y");
  await ctx.page.waitForFunction(
    (expected) => document.querySelector('[data-testid="lyrics-editor-original"]')?.value === expected,
    redoValue
  );
  assert.equal(await originalLyrics.evaluate((node) => document.activeElement === node), true, "native undo and redo preserve editor focus");

  await fillExact(originalLyrics, originalFixture);
  await fillExact(translationLyrics, translationFixture);
  const translationMarker = "input line 41";
  const translationCaret = translationFixture.indexOf(translationMarker) + translationMarker.length;
  await selectLyricsRange(translationLyrics, translationCaret, translationCaret, 0.5);
  await ctx.page.keyboard.insertText("T");
  assert.equal(
    await translationLyrics.inputValue(),
    `${translationFixture.slice(0, translationCaret)}T${translationFixture.slice(translationCaret)}`,
    "translation-column typing updates only the active translated document"
  );
  assert.equal(await originalLyrics.inputValue(), originalFixture, "translation-column typing leaves original lyrics unchanged");
  assert.equal(await translationLyrics.evaluate((node) => document.activeElement === node), true, "translation-column typing preserves focus");

  const replacementFixture = "alpha  \nbeta";
  await fillExact(originalLyrics, replacementFixture);
  await selectLyricsRange(originalLyrics, 0, "alpha  ".length, 0);
  await ctx.page.waitForFunction(() => /原文第 1.*1 行/.test(
    document.querySelector('[data-testid="lyrics-cleanup-scope-summary"]')?.textContent ?? ""
  ));
  await activateLyricsTool("paste");
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-editor-original"]')?.value === "alpha\nbeta"
  );
  const replacementContext = await getLyricsContext(originalLyrics);
  assert.equal(replacementContext.focused, true, "programmatic document replacement restores editor focus");
  assert.deepEqual(
    { start: replacementContext.start, end: replacementContext.end, selectedText: replacementContext.selectedText },
    { start: 0, end: "alpha".length, selectedText: "alpha" },
    "programmatic document replacement restores the transformed selection"
  );
}

