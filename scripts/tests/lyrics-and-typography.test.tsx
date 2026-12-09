import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { applyUnitTranslations, createLyricDocumentV2, getLyricDocumentRows, isLyricDocumentV2, insertUnit, mergeUnits, moveUnit, reconcileLyricDocumentV2, serializeLyricDocument, splitUnit, updateUnit, cloneLyricDocument, countLyricDocumentLines, hasAuthoredLyrics, swapLyricDocumentColumns } from "../../lib/lyrics-document";
import { buildStructuredLyricsTranslationPrompt } from "../../lib/ai/prompt";
import { parseStructuredTranslation, redactStructuredTranslationDiagnostics } from "../../lib/ai/structured-translation";
import { serializeImportHistoryManualSave } from "../../lib/import-history";
import { defaultState } from "../../components/editor/editor-defaults";
import { measureAutoCanvasHeight } from "../../components/editor/hooks/useMeasuredCardLayout";
import { detectExportCardOverflow, EXPORT_CARD_OVERFLOW_TOLERANCE } from "../../components/editor/hooks/useExportCardReadiness";
import { AUTO_HEIGHT_MAX, AUTO_HEIGHT_MIN, getCardSize } from "../../lib/card-size";
import { countNonEmptyLogicalLines, getExportLyricLineStatus, MAX_EXPORT_LYRIC_LINES, MAX_LANDSCAPE_LYRIC_LINES } from "../../lib/lyrics-document";
import { LYRICS_TOOLS, searchLyricsTools } from "../../lib/lyrics-tool-registry";
import { getLyricsWorkspaceCopy } from "../../components/editor/lyrics-workspace-copy";
import { getLyricsToolsCopy } from "../../lib/lyrics-tools-copy";
import { analyzeLyricsDocument, cleanPastedLyrics, cleanSynchronizedBlankRows, collapseConsecutiveBlankLines, createLyricsOperationHistory, getLyricsLineSelection, keepSelectedLyricsText, mergeSelectedLyricsLines, previewParagraphTags, recordLyricsOperation, redoLyricsOperation, removeAllBlankLines, removeParagraphTags, resolveLyricsTextScope, snapshotsEqual, stripLrcTimeline, swapLyricsColumns, trimBoundaryBlankLines, undoLyricsOperation, type LyricsHistoryEntry } from "../../lib/lyrics-document";
import { ensureAllLocalesLoaded } from "../../lib/locale-bundle";
import { __internalLyricsViewportSession } from "../../components/editor/hooks/useLyricsViewportSession";
import { __internalLyricsWorkspaceLayout, resolveLyricsWorkspaceSplit } from "../../lib/lyrics-workspace-layout";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import { LYRIC_SEPARATOR as token, adjacentSeparator, expandSeparatorSelection, insertSeparator, protectSeparatorEdit, separatorRanges, LYRIC_SEPARATOR } from "../../lib/lyric-separator";
import { LyricsBlock } from "../../components/preview/LyricsBlock";
import { LandscapeLyricsContent } from "../../components/preview/LandscapeLyricsContent";
import { normalizeCardStyle } from "../../lib/card-style-normalize";
import { splitAlternatingLyrics } from "../../lib/lyrics-document";
import { separatorCopy } from "../../lib/lyric-separator-copy";
import { LyricTextLines } from "../../components/preview/LyricTextLines";
import { getLyricLineSpacing, normalizeLyricLineHeight, getPortraitLayout } from "../../lib/card-layout-engine";
import { CardFooter, LandscapeAccessories } from "../../components/preview/CardFooter";
import { ProjectSignature } from "../../components/preview/ProjectSignature";
import { LyricCard } from "../../components/preview/LyricCard";
import { messages } from "../../lib/i18n";
import { PROJECT_SIGNATURE_TEXT } from "../../lib/project-signature";
import { settingsCopy } from "../../lib/settings/copy";

test("lyrics-document-v2", async () => {
  const require = createRequire(import.meta.url);
  const { isCanonicalManualSaveEnvelope } = require("../../dist-electron/electron/import-history.js") as {
    isCanonicalManualSaveEnvelope: (value: string) => boolean;
  };

  {
    const source = "\u00a0\noriginal\n\u3000\n";
    const document = createLyricDocumentV2(source);
    assert.equal(isLyricDocumentV2(document), true, "Unicode blank lines remain a valid structured document");
    assert.equal(serializeLyricDocument(document).source, source, "Unicode blank lines round-trip without rewriting authored text");
  }

  function idFactory() {
    let id = 0;
    return (prefix: string) => `${prefix}-${++id}`;
  }

  {
    const source = "\nFirst line\nSecond line\n\nThird line\n";
    const translation = "译文一\n译文二\n\n译文三\n\n";
    const document = createLyricDocumentV2(source, translation, { idFactory: idFactory() });
    assert.deepEqual(serializeLyricDocument(document), { source, translation });
    assert.equal(document.blocks.length, 2);
    assert.equal(document.blocks[0]?.units.length, 2);
    assert.equal(document.blocks[1]?.units[0]?.translation?.[0], "译文三");
  }

  {
    const ids = idFactory();
    const document = createLyricDocumentV2("A\nB\nC", "甲\n乙\n丙", { idFactory: ids });
    const rows = getLyricDocumentRows(document);
    const reconciled = reconcileLyricDocumentV2(document, "A\nNEW\nB\nC", "甲\n新\n乙\n丙", ids);
    const nextRows = getLyricDocumentRows(reconciled);
    assert.equal(nextRows[0]?.unitId, rows[0]?.unitId);
    assert.equal(nextRows[2]?.unitId, rows[1]?.unitId);
    assert.equal(nextRows[3]?.unitId, rows[2]?.unitId);
    assert.equal(reconciled.id, document.id);
    assert.equal(reconciled.revision, document.revision + 1);
  }

  {
    const ids = idFactory();
    let document = createLyricDocumentV2("A\nB", "甲\n乙", { idFactory: ids });
    const blockId = document.blocks[0]!.id;
    const firstId = document.blocks[0]!.units[0]!.id;
    const secondId = document.blocks[0]!.units[1]!.id;
    document = mergeUnits(document, secondId, firstId);
    assert.equal(document.blocks[0]?.units[0]?.id, firstId);
    assert.deepEqual(document.blocks[0]?.units[0]?.source, ["A", "B"]);
    document = splitUnit(document, firstId, 1, 1, ids);
    assert.equal(document.blocks[0]?.units.length, 2);
    document = insertUnit(document, blockId, 1, { source: ["X"], translation: ["叉"] }, ids);
    assert.deepEqual(serializeLyricDocument(document), { source: "A\nX\nB", translation: "甲\n叉\n乙" });
    const insertedId = document.blocks[0]!.units[1]!.id;
    document = updateUnit(document, insertedId, { source: ["XX"] });
    document = moveUnit(document, insertedId, blockId, 0);
    assert.equal(document.blocks[0]?.units[0]?.source[0], "XX");
    assert.throws(
      () => insertUnit(document, blockId, 0, { id: firstId, source: ["duplicate"] }),
      /must be unique/
    );
    assert.throws(
      () => splitUnit(document, insertedId, 1, 0, () => firstId),
      /must be unique/
    );
  }

  {
    const document = createLyricDocumentV2("A\nB", "", { idFactory: idFactory() });
    const rows = getLyricDocumentRows(document);
    const updated = applyUnitTranslations(document, [
      { id: rows[0]!.unitId, translation: "甲" },
      { id: rows[1]!.unitId, translation: ["乙"] }
    ], document.revision);
    assert.ok(updated);
    assert.equal(updated.revision, document.revision + 1);
    assert.equal(applyUnitTranslations(updated, [], document.revision), null);
    assert.equal(applyUnitTranslations(document, [{ id: "unknown", translation: "?" }]), null);
  }

  {
    const document = createLyricDocumentV2("A\nB", "", { idFactory: idFactory() });
    const rows = getLyricDocumentRows(document);
    const response = JSON.stringify(rows.map((row, index) => ({
      id: row.unitId,
      translation: [`译文 ${index + 1}`]
    })));
    const translated = parseStructuredTranslation(response, document);
    assert.equal(translated.document.revision, document.revision + 1);
    assert.equal(translated.text, "译文 1\n译文 2");
    assert.throws(
      () => parseStructuredTranslation(response.replace(rows[0]!.unitId, "wrong-id"), document),
      /changed an ID/
    );
    assert.throws(
      () => parseStructuredTranslation(JSON.stringify([{ ...JSON.parse(response)[0], extra: true }, JSON.parse(response)[1]]), document),
      /invalid lines/
    );
    const prompt = buildStructuredLyricsTranslationPrompt({ document, targetLocale: "zh" });
    assert.ok(prompt.includes(rows[0]!.unitId));
    assert.ok(prompt.includes('"translation":["translated line"]'));
    const diagnostics = redactStructuredTranslationDiagnostics(
      `Working on ${rows[0]!.unitId} in LyricDocumentV2 schemaVersion`,
      document
    );
    assert.ok(!diagnostics.includes(rows[0]!.unitId));
    assert.ok(!diagnostics.includes("LyricDocumentV2"));
  }

  {
    const document = createLyricDocumentV2("A\n\nB", "甲\n\n乙", { idFactory: idFactory() });
    const envelope = serializeImportHistoryManualSave({
      snapshot: {
        source: "unknown",
        title: "Archive",
        artist: "Artist",
        lyrics: "stale compatibility value",
        translationText: "stale compatibility value",
        translationEnabled: true,
        lyricDocument: document
      }
    });
    assert.ok(envelope);
    assert.equal(isCanonicalManualSaveEnvelope(envelope), true);
    const payload = JSON.parse(envelope);
    assert.equal(payload.version, 2);
    assert.equal(payload.snapshot.lyrics, "A\n\nB");
    assert.equal(payload.snapshot.lyricDocument.blocks[0].units[0].id, document.blocks[0]!.units[0]!.id);
    payload.snapshot.translationText = "mismatched";
    assert.equal(isCanonicalManualSaveEnvelope(JSON.stringify(payload)), false);
  }

  console.log(JSON.stringify({ ok: true, lyricDocumentV2Tests: 39 }, null, 2));
});

test("lyrics-document", async () => {
  // The logical-line policy is independent from visual wrapping; actual DOM
  // overflow is validated separately with the export-card fixture below.
  assert.equal(MAX_EXPORT_LYRIC_LINES, 36);
  assert.equal(MAX_LANDSCAPE_LYRIC_LINES, 12);
  assert.equal(countNonEmptyLogicalLines(""), 0);
  assert.equal(countNonEmptyLogicalLines("one\n\n two \n\t\nthree"), 3);
  assert.equal(countNonEmptyLogicalLines("one\r\ntwo\rthree"), 3);
  assert.equal(countNonEmptyLogicalLines("a single visually wrapping line ".repeat(20)), 1);

  function mockExportCard(overflowPixels: number) {
    const lyrics = {
      clientHeight: 100,
      clientWidth: 100,
      scrollHeight: 100 + overflowPixels,
      scrollWidth: 100
    } as HTMLElement;
    const viewport = {
      clientHeight: 100,
      clientWidth: 100,
      scrollHeight: 100,
      scrollWidth: 100
    } as HTMLElement;
    return {
      querySelector: (selector: string) => {
        if (selector === "[data-card-lyrics]") return lyrics;
        if (selector === "[data-card-lyrics-viewport]") return viewport;
        return null;
      }
    } as unknown as HTMLElement;
  }

  function mockContractOverflow(selectorWithOverflow: string, overflowPixels: number) {
    const element = {
      clientHeight: 100,
      clientWidth: 100,
      scrollHeight: 100,
      scrollWidth: 100 + overflowPixels
    } as HTMLElement;
    return {
      querySelector: (selector: string) => selector === selectorWithOverflow ? element : null
    } as unknown as HTMLElement;
  }

  assert.equal(
    detectExportCardOverflow(mockExportCard(EXPORT_CARD_OVERFLOW_TOLERANCE)),
    false,
    "font rounding at the shared settle tolerance remains exportable"
  );
  assert.equal(
    detectExportCardOverflow(mockExportCard(EXPORT_CARD_OVERFLOW_TOLERANCE + 1)),
    true,
    "overflow beyond the shared settle tolerance remains blocking"
  );
  assert.equal(
    detectExportCardOverflow(mockContractOverflow("[data-card-footer]", EXPORT_CARD_OVERFLOW_TOLERANCE)),
    false,
    "footer font rounding at the shared tolerance remains exportable"
  );
  assert.equal(
    detectExportCardOverflow(mockContractOverflow("[data-card-footer]", EXPORT_CARD_OVERFLOW_TOLERANCE + 1)),
    true,
    "footer overflow beyond the tolerance blocks portrait export"
  );
  assert.equal(
    detectExportCardOverflow(mockContractOverflow("[data-card-accessories]", EXPORT_CARD_OVERFLOW_TOLERANCE + 1)),
    true,
    "landscape accessory overflow participates in the shared export contract"
  );
  assert.equal(
    detectExportCardOverflow(mockContractOverflow("[data-card-content]", EXPORT_CARD_OVERFLOW_TOLERANCE + 1)),
    false,
    "the portrait aggregate content contract leaves intentional inline geometry to its descendants"
  );
  const verticallyOverflowingContent = {
    clientHeight: 100,
    clientWidth: 100,
    scrollHeight: 100 + EXPORT_CARD_OVERFLOW_TOLERANCE + 1,
    scrollWidth: 100
  } as HTMLElement;
  assert.equal(
    detectExportCardOverflow({
      querySelector: (selector: string) => selector === "[data-card-content]" ? verticallyOverflowingContent : null
    } as unknown as HTMLElement),
    true,
    "the aggregate content contract still blocks vertical clipping"
  );
  const translationDisabled = getExportLyricLineStatus({
    lyrics: "one\ntwo",
    translationText: "uno\ndos\ntres",
    translationEnabled: false
  });
  assert.deepEqual(
    {
      original: translationDisabled.originalLineCount,
      translation: translationDisabled.translationLineCount,
      total: translationDisabled.totalLineCount,
      remaining: translationDisabled.remainingLineCount,
      canExport: translationDisabled.canExport
    },
    { original: 2, translation: 0, total: 2, remaining: 34, canExport: true }
  );

  const exactlyAtLimit = getExportLyricLineStatus({
    lyrics: Array.from({ length: 18 }, (_, index) => `original ${index + 1}`).join("\n"),
    translationText: Array.from({ length: 18 }, (_, index) => `translation ${index + 1}`).join("\n"),
    translationEnabled: true
  });
  assert.equal(exactlyAtLimit.totalLineCount, 36);
  assert.equal(exactlyAtLimit.remainingLineCount, 0);
  assert.equal(exactlyAtLimit.isOverLimit, false);
  assert.equal(exactlyAtLimit.canExport, true);

  const overLimit = getExportLyricLineStatus({
    lyrics: Array.from({ length: 37 }, (_, index) => `line ${index + 1}`).join("\r\n"),
    translationEnabled: false
  });
  assert.equal(overLimit.totalLineCount, 37);
  assert.equal(overLimit.exceededLineCount, 1);
  assert.equal(overLimit.isOverLimit, true);
  assert.equal(overLimit.canExport, false);

  const landscapeBoundary = getExportLyricLineStatus({
    lyrics: Array.from({ length: 6 }, (_, index) => `original ${index + 1}`).join("\n"),
    translationText: Array.from({ length: 6 }, (_, index) => `translation ${index + 1}`).join("\n"),
    translationEnabled: true,
    layoutMode: "landscape"
  });
  assert.equal(landscapeBoundary.totalLineCount, 12);
  assert.equal(landscapeBoundary.canExport, true);
  const landscapeExceeded = getExportLyricLineStatus({
    lyrics: `${landscapeBoundary.originalLineCount ? Array.from({ length: 7 }, (_, index) => `original ${index + 1}`).join("\n") : ""}`,
    translationText: Array.from({ length: 6 }, (_, index) => `translation ${index + 1}`).join("\n"),
    translationEnabled: true,
    layoutMode: "landscape"
  });
  assert.equal(landscapeExceeded.totalLineCount, 13);
  assert.equal(landscapeExceeded.exceededLineCount, 1);
  assert.equal(landscapeExceeded.canExport, false);

  const instrumental = getExportLyricLineStatus({
    lyrics: Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join("\n"),
    translationText: Array.from({ length: 60 }, (_, index) => `translation ${index + 1}`).join("\n"),
    translationEnabled: true,
    contentMode: "instrumental"
  });
  assert.equal(instrumental.totalLineCount, 120);
  assert.equal(instrumental.isExempt, true);
  assert.equal(instrumental.isOverLimit, false);
  assert.equal(instrumental.canExport, true);

  const portraitAutoStyle = {
    ...defaultState.style,
    layoutMode: "portrait" as const,
    ratio: "custom" as const,
    autoHeight: true,
    height: AUTO_HEIGHT_MAX + 1000
  };
  assert.equal(getCardSize(portraitAutoStyle).height, AUTO_HEIGHT_MAX);
  assert.equal(
    getCardSize({ ...portraitAutoStyle, height: AUTO_HEIGHT_MIN - 100 }).height,
    AUTO_HEIGHT_MIN
  );
  assert.equal(
    getCardSize({ ...portraitAutoStyle, autoHeight: false }).height,
    3200,
    "manual portrait height keeps the existing maximum"
  );
  assert.equal(
    getCardSize({
      ...portraitAutoStyle,
      layoutMode: "landscape",
      autoHeight: true
    }).height,
    1080,
    "landscape waits on its derived plan instead of treating legacy height as a crop boundary"
  );

  // Exercise the geometry used by export readiness, including wrapped lyrics and titles.
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px" }) }
  });
  try {
    const autoHeightState = {
      ...defaultState,
      style: { ...portraitAutoStyle, width: 720, height: 1480 }
    };
    const measuredLyrics = { scrollHeight: 3600 };
    const measuredHeader = { scrollHeight: 100 };
    const measuredCard = {
      matches: (selector: string) => selector === "[data-export-card]",
      querySelector: (selector: string) => {
        if (selector === "[data-card-content]") return {};
        if (selector === "[data-card-lyrics]") return measuredLyrics;
        if (selector === "[data-card-header]") return measuredHeader;
        return null;
      }
    } as unknown as HTMLElement;
    const longAutoHeight = measureAutoCanvasHeight(autoHeightState, measuredCard);
    assert.ok(longAutoHeight !== null && longAutoHeight > 3200 && longAutoHeight <= AUTO_HEIGHT_MAX);

    measuredHeader.scrollHeight += 180;
    assert.equal(
      measureAutoCanvasHeight(autoHeightState, measuredCard),
      longAutoHeight + 180,
      "wrapped song titles contribute their measured height to the automatic canvas"
    );
    measuredLyrics.scrollHeight = AUTO_HEIGHT_MAX + 1;
    assert.equal(measureAutoCanvasHeight(autoHeightState, measuredCard), AUTO_HEIGHT_MAX);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }

  console.log(JSON.stringify({ ok: true, lyricsDocumentTests: 33 }, null, 2));
});

test("lyrics-workbench", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  // Selection-based transforms operate on complete logical lines, even when the
  // browser selection begins or ends in the middle of a line.
  const selectedMiddle = resolveLyricsTextScope(
    "first\nsecond\nthird\nfourth",
    { start: 8, end: 14 }
  );
  assert.deepEqual(
    selectedMiddle,
    {
      start: 6,
      end: 18,
      startLine: 2,
      endLine: 3,
      hasSelection: true,
      text: "second\nthird"
    },
    "a partial selection expands to complete intersecting lines"
  );
  assert.deepEqual(
    resolveLyricsTextScope("one\ntwo\nthree", { start: 4, end: 4 }),
    {
      start: 0,
      end: 13,
      startLine: 1,
      endLine: 3,
      hasSelection: false,
      text: "one\ntwo\nthree"
    },
    "a caret-only scope targets the whole active column"
  );
  assert.deepEqual(
    resolveLyricsTextScope("one\ntwo\nthree", { start: 0, end: 4 }),
    {
      start: 0,
      end: 3,
      startLine: 1,
      endLine: 1,
      hasSelection: true,
      text: "one"
    },
    "a selection ending at the next line start does not include that line"
  );
  assert.deepEqual(
    resolveLyricsTextScope("one\r\ntwo", { start: 0, end: 3 }),
    {
      start: 0,
      end: 3,
      startLine: 1,
      endLine: 1,
      hasSelection: true,
      text: "one"
    },
    "a selected CRLF line excludes the complete line terminator"
  );
  assert.equal(
    cleanPastedLyrics("one\r\ntwo", { start: 0, end: 3 }).text,
    "one\r\ntwo",
    "selected cleanup does not duplicate the LF half of a CRLF terminator"
  );

  const exactSelectionSource = "before first\nkeep this exact text\nafter last";
  const exactSelectionStart = exactSelectionSource.indexOf("this exact");
  const keptSelection = keepSelectedLyricsText(exactSelectionSource, {
    start: exactSelectionStart,
    end: exactSelectionStart + "this exact".length
  });
  assert.equal(keptSelection.text, "this exact", "keep-selection preserves the exact character range");
  assert.deepEqual(keptSelection.selection, { start: 0, end: "this exact".length });
  assert.equal(keptSelection.stats.removedCharacters, exactSelectionSource.length - "this exact".length);
  assert.equal(
    keepSelectedLyricsText(exactSelectionSource, { start: 4, end: 4 }).changed,
    false,
    "keep-selection requires a non-empty selection"
  );
  assert.equal(
    keepSelectedLyricsText(exactSelectionSource, { start: 0, end: exactSelectionSource.length }).changed,
    false,
    "keeping the complete document is a no-op"
  );

  const trimmed = trimBoundaryBlankLines(
    "\n \nalpha\n\nbeta\n\t\n",
    { start: 0, end: 0 }
  );
  assert.equal(trimmed.text, "alpha\n\nbeta");
  assert.equal(trimmed.stats.removedLines, 4);
  assert.equal(trimmed.changed, true);

  const collapsed = collapseConsecutiveBlankLines(
    "alpha\n \n\t\nbeta\n\n\ncharlie",
    { start: 0, end: 0 }
  );
  assert.equal(collapsed.text, "alpha\n\nbeta\n\ncharlie");
  assert.equal(collapsed.stats.removedLines, 2);

  const blankSelectionSource = "keep\n\n\nselected\n\n\nend";
  const blankSelection = collapseConsecutiveBlankLines(
    blankSelectionSource,
    { start: blankSelectionSource.indexOf("\n\n") + 1, end: blankSelectionSource.lastIndexOf("\n\n") + 1 }
  );
  assert.equal(blankSelection.text, "keep\n\nselected\n\n\nend");
  assert.equal(blankSelection.scope.hasSelection, true);
  assert.equal(blankSelection.selection.start, 5);
  assert.equal(blankSelection.selection.end, 15);

  const withoutBlanks = removeAllBlankLines(
    "alpha\n \nbeta\n\t\ncharlie",
    { start: 0, end: 0 }
  );
  assert.equal(withoutBlanks.text, "alpha\nbeta\ncharlie");
  assert.equal(withoutBlanks.stats.removedLines, 2);

  const pasted = cleanPastedLyrics(
    "\uFEFFAlpha  \r\n\u200BBeta\t\r \rGamma！ \t",
    { start: 0, end: 0 }
  );
  assert.equal(pasted.text, "Alpha\nBeta\n\nGamma！");
  assert.equal(pasted.stats.newlineChanges, 3);
  assert.equal(pasted.stats.invisibleCharacters, 2);
  assert.equal(pasted.stats.trailingWhitespaceLines, 3);
  assert.equal(pasted.stats.whitespaceOnlyLines, 1);
  assert.match(pasted.text, /Gamma！$/u, "paste cleanup preserves authored punctuation");

  const lrc = stripLrcTimeline(
    "[ar:Artist]\n[ti:Song]\n[00:01.20] First line\n[00:03.50][00:04.00]Second line\n[00:06.00]",
    { start: 0, end: 0 }
  );
  assert.equal(lrc.text, "\n\nFirst line\nSecond line\n");
  assert.equal(lrc.stats.metadata, 2);
  assert.equal(lrc.stats.timestamps, 4);

  const mergeSource = "before\nfirst selected\n second selected \nthird selected\nafter";
  const merged = mergeSelectedLyricsLines(
    mergeSource,
    {
      start: mergeSource.indexOf("first selected") + 3,
      end: mergeSource.indexOf("third selected") + 5
    }
  );
  assert.equal(merged.text, "before\nfirst selected second selected third selected\nafter");
  assert.equal(merged.stats.mergedLines, 2);
  assert.equal(
    mergeSelectedLyricsLines(mergeSource, { start: 2, end: 2 }).changed,
    false,
    "merging requires an explicit multi-line selection"
  );

  const tagged = "[Verse 1]\nHello\n【副歌】\nWorld\n[00:10.00]\n[Not a known label]";
  assert.deepEqual(
    previewParagraphTags(tagged, { start: 0, end: 0 }),
    [
      { line: 1, text: "[Verse 1]" },
      { line: 3, text: "【副歌】" }
    ],
    "tag preview only recognizes a conservative structural-label allowlist"
  );
  const tagsRemoved = removeParagraphTags(tagged, { start: 0, end: 0 });
  assert.equal(tagsRemoved.text, "Hello\nWorld\n[00:10.00]\n[Not a known label]");
  assert.equal(tagsRemoved.stats.removedLines, 2);

  const alignedOriginal = "\noriginal 1\n\n\noriginal 2\n\noriginal tail";
  const alignedTranslation = "\ntranslation 1\n\n\ntranslation 2\ntranslation tail\n";
  const synchronizedTrim = cleanSynchronizedBlankRows({
    lyrics: alignedOriginal,
    translationText: alignedTranslation,
    mode: "trim"
  });
  assert.equal(synchronizedTrim.removedRows, 1);
  assert.equal(synchronizedTrim.lyrics, "original 1\n\n\noriginal 2\n\noriginal tail");
  assert.equal(synchronizedTrim.translationText, "translation 1\n\n\ntranslation 2\ntranslation tail\n");

  const synchronizedCollapse = cleanSynchronizedBlankRows({
    lyrics: alignedOriginal,
    translationText: alignedTranslation,
    mode: "collapse"
  });
  assert.equal(synchronizedCollapse.removedRows, 1);
  assert.equal(synchronizedCollapse.lyrics, "\noriginal 1\n\noriginal 2\n\noriginal tail");
  assert.equal(synchronizedCollapse.translationText, "\ntranslation 1\n\ntranslation 2\ntranslation tail\n");

  const synchronizedAll = cleanSynchronizedBlankRows({
    lyrics: alignedOriginal,
    translationText: alignedTranslation,
    mode: "all",
    lineRange: { startLine: 3, endLine: 4 }
  });
  assert.equal(synchronizedAll.removedRows, 2);
  assert.equal(synchronizedAll.lyrics, "\noriginal 1\noriginal 2\n\noriginal tail");
  assert.equal(synchronizedAll.translationText, "\ntranslation 1\ntranslation 2\ntranslation tail\n");

  const unsafeSingleBlank = cleanSynchronizedBlankRows({
    lyrics: "one\n\ntwo",
    translationText: "uno\ntranslated content\ndos",
    mode: "all"
  });
  assert.equal(unsafeSingleBlank.changed, false);
  assert.equal(unsafeSingleBlank.lyrics, "one\n\ntwo");
  assert.equal(
    unsafeSingleBlank.translationText,
    "uno\ntranslated content\ndos",
    "synchronized cleanup never deletes a row that is non-empty in either column"
  );

  const swapDocument = createLyricDocumentV2("original", "translation");
  const swapped = swapLyricsColumns({
    lyricDocument: swapDocument,
    lyrics: "original",
    translationText: "translation",
    translationEnabled: false
  });
  assert.equal(swapped.lyrics, "translation");
  assert.equal(swapped.translationText, "original");
  assert.equal(swapped.translationEnabled, true);
  assert.equal(swapped.lyricDocument.blocks[0]?.units[0]?.id, swapDocument.blocks[0]?.units[0]?.id);

  const analysis = analyzeLyricsDocument({
    lyrics: `short\n${"long ".repeat(20).trim()}\nrepeat\nrepeat\nzero\u200Bwidth`,
    translationText: "court\nlongue",
    translationEnabled: true,
    longLineThreshold: 40
  });
  assert.equal(analysis.originalLineCount, 5);
  assert.equal(analysis.translationLineCount, 2);
  assert.equal(analysis.lineDifference, 3);
  assert.equal(analysis.firstUnpairedLine, 3);
  assert.deepEqual(
    analysis.issues.map((issue) => [issue.kind, issue.editor, issue.line]),
    [
      ["long-line", "lyrics", 2],
      ["duplicate-line", "lyrics", 4],
      ["invisible-character", "lyrics", 5]
    ],
    "review reports long, duplicate, and invisible-character issues without mutating text"
  );
  assert.equal(
    analyzeLyricsDocument({
      lyrics: "chorus\nchorus",
      translationText: "",
      translationEnabled: false
    }).issues[0]?.kind,
    "duplicate-line",
    "repeated chorus is diagnostic only"
  );
  assert.deepEqual(getLyricsLineSelection("one\ntwo\nthree", 2), { start: 4, end: 7 });
  assert.deepEqual(getLyricsLineSelection("one\ntwo\nthree", 8), { start: 13, end: 13 });

  const before = {
    lyricDocument: createLyricDocumentV2("before", "avant"),
    lyrics: "before",
    translationText: "avant",
    translationEnabled: true
  };
  const after = {
    lyricDocument: createLyricDocumentV2("after", "après"),
    lyrics: "after",
    translationText: "après",
    translationEnabled: true
  };
  const historyEntry: LyricsHistoryEntry = {
    label: "cleanup",
    before,
    after,
    beforeSelection: { editor: "lyrics", start: 1, end: 3 },
    afterSelection: { editor: "lyrics", start: 0, end: 5 }
  };
  let history = recordLyricsOperation(createLyricsOperationHistory(), historyEntry);
  assert.equal(history.past.length, 1);
  assert.equal(history.future.length, 0);
  const undo = undoLyricsOperation(history);
  assert.deepEqual(undo.snapshot, before);
  assert.deepEqual(undo.selection, historyEntry.beforeSelection);
  assert.equal(undo.history.past.length, 0);
  assert.equal(undo.history.future.length, 1);
  const redo = redoLyricsOperation(undo.history);
  assert.deepEqual(redo.snapshot, after);
  assert.deepEqual(redo.selection, historyEntry.afterSelection);
  assert.equal(redo.history.past.length, 1);
  assert.equal(redo.history.future.length, 0);
  history = recordLyricsOperation(undo.history, {
    ...historyEntry,
    label: "new cleanup",
    after: {
      ...after,
      lyricDocument: createLyricDocumentV2("new branch", "après"),
      lyrics: "new branch"
    }
  });
  assert.equal(history.future.length, 0, "a new operation clears redo history");
  assert.equal(snapshotsEqual(before, { ...before }), true);
  assert.equal(snapshotsEqual(before, after), false);

  console.log(JSON.stringify({ ok: true, lyricsWorkbenchTests: 68 }, null, 2));

  assert.equal(new Set(LYRICS_TOOLS.map(tool => tool.id)).size, LYRICS_TOOLS.length);
  assert.deepEqual([...new Set(LYRICS_TOOLS.map(tool => tool.category))].sort(), ["cleanup", "review", "translation"]);
  for (const locale of ["zh", "zh-TW", "en", "fr", "ja", "es"] as const) {
    const copy = getLyricsWorkspaceCopy(locale);
    for (const tool of LYRICS_TOOLS) {
      assert.ok(searchLyricsTools(copy[tool.label], copy).some(result => result.id === tool.id), locale + ": " + tool.id);
      assert.ok(searchLyricsTools(copy[tool.label], getLyricsWorkspaceCopy("en")).some(result => result.id === tool.id), "cross-locale " + locale + ": " + tool.id);
    }
    for (const value of Object.values(getLyricsToolsCopy(locale))) assert.ok(value.trim());
    assert.equal(searchLyricsTools("AI", copy)[0]?.id, "ai", "AI intent outranks incidental substrings in every locale");
  }
  for (const [query, id] of [["时间戳", "lrc"], ["時間軸", "lrc"], ["TIMESTAMPS", "lrc"], ["零宽", "invisible"], ["36", "budget"], ["duplicate lines", "duplicates"], ["traducción", "ai"], ["タイムスタンプ", "lrc"]]) {
    assert.ok(searchLyricsTools(query, getLyricsWorkspaceCopy("zh")).some(tool => tool.id === id), query);
  }
  assert.deepEqual(searchLyricsTools("does-not-match-[anything]", getLyricsWorkspaceCopy("en")), []);
  console.log("Tool discovery, synonyms, six locales and registry uniqueness passed.");

  }
  await runWithLoadedLocales();
});

test("lyrics-viewport", async () => {
  const {
    calculateViewportMetrics,
    getParagraphLineRanges,
    getTextAnchor,
    isConnectedEditorInWorkspace,
    resolveAnchoredScrollTop,
    resolveMappedTextAnchorRatio
  } = __internalLyricsViewportSession;

  // Viewport restoration uses text and paragraph anchors rather than raw pixels so
  // edits and responsive resizing can preserve the reader's semantic position.
  const minimumDesktopMetrics = calculateViewportMetrics(398);
  assert.deepEqual(minimumDesktopMetrics, {
    maxHeight: 398
  });
  assert.equal(minimumDesktopMetrics.maxHeight, 398, "the lyrics workspace uses the full available height");

  const shortWindowMetrics = calculateViewportMetrics(220);
  assert.deepEqual(shortWindowMetrics, {
    maxHeight: 240
  });
  assert.deepEqual(calculateViewportMetrics(800), {
    maxHeight: 800
  });

  const anchoredText = "verse one\nverse two\n\nchorus one\nchorus two";
  const chorusSelection = anchoredText.indexOf("chorus two") + 3;
  const chorusAnchor = getTextAnchor(anchoredText, chorusSelection);
  assert.deepEqual(
    {
      lineIndex: chorusAnchor.lineIndex,
      lineCount: chorusAnchor.lineCount,
      paragraphIndex: chorusAnchor.paragraphIndex,
      paragraphLineOffset: chorusAnchor.paragraphLineOffset
    },
    { lineIndex: 4, lineCount: 5, paragraphIndex: 1, paragraphLineOffset: 1 },
    "selection snapshots retain logical line and paragraph coordinates"
  );
  assert.deepEqual(getParagraphLineRanges(anchoredText.split("\n")), [
    { startLine: 0, endLine: 1 },
    { startLine: 3, endLine: 4 }
  ]);
  assert.equal(
    resolveMappedTextAnchorRatio(chorusAnchor, "译文一\n\n副歌一\n副歌二"),
    1,
    "a missing logical line falls back to the corresponding paragraph and line offset"
  );
  assert.equal(
    resolveMappedTextAnchorRatio(chorusAnchor, "only one paragraph"),
    null,
    "an unrelated document falls through to viewport-center restoration"
  );

  const connectedEditor = { isConnected: true } as unknown as HTMLTextAreaElement;
  const disconnectedEditor = { isConnected: false } as unknown as HTMLTextAreaElement;
  const workspace = {
    isConnected: true,
    contains: (node: unknown) => node === connectedEditor
  } as unknown as HTMLElement;
  const scrollNode = {
    isConnected: true,
    contains: (node: unknown) => node === connectedEditor
  } as unknown as HTMLElement;
  assert.equal(isConnectedEditorInWorkspace(connectedEditor, workspace, scrollNode), true);
  assert.equal(isConnectedEditorInWorkspace(disconnectedEditor, workspace, scrollNode), false);
  assert.equal(
    isConnectedEditorInWorkspace(
      connectedEditor,
      workspace,
      { ...scrollNode, contains: () => false } as unknown as HTMLElement
    ),
    false,
    "an editor outside the shared scroll workspace is never used for geometry"
  );
  assert.equal(
    resolveAnchoredScrollTop({
      anchorPosition: 300,
      viewportOffset: 500,
      viewportCenterOffset: 100,
      maxScroll: 380,
      scrollRatio: 0.5,
      allowCenterFallback: true
    }),
    200,
    "cross-column reflow centers the mapped logical line instead of clamping to the top"
  );
  assert.equal(
    resolveAnchoredScrollTop({
      anchorPosition: 50,
      viewportOffset: 500,
      viewportCenterOffset: 100,
      maxScroll: 380,
      scrollRatio: 0.5,
      allowCenterFallback: true
    }),
    190,
    "scroll ratio is the final fallback when mapped line and center targets are both unavailable"
  );

  console.log(JSON.stringify({ ok: true, lyricsViewportTests: 24 }, null, 2));
});

test("lyrics-workspace-layout", async () => {
  const {
    DEFAULT_EDITOR_RATIO,
    MIN_EDITOR_WIDTH,
    MIN_TOOLS_WIDTH,
    EXPANDED_GAP,
    MIN_SIDE_BY_SIDE_WIDTH
  } = __internalLyricsWorkspaceLayout;

  const defaultSplit = resolveLyricsWorkspaceSplit(1220);
  assert.equal(defaultSplit.usableWidth, 1212);
  assert.equal(defaultSplit.editorWidth, 808, "the lyrics editor keeps two thirds of the usable width");
  assert.equal(defaultSplit.toolsWidth, 404, "the tools default to their maximum one-third width");
  assert.equal(defaultSplit.gap, 8, "the fixed columns retain a compact visual gutter");
  assert.equal(defaultSplit.ratio, DEFAULT_EDITOR_RATIO, "the fixed desktop ratio is two thirds to one third");

  const minimumSplit = resolveLyricsWorkspaceSplit(MIN_SIDE_BY_SIDE_WIDTH);
  assert.ok(Math.abs(minimumSplit.editorWidth - MIN_EDITOR_WIDTH) < 0.001);
  assert.ok(Math.abs(minimumSplit.toolsWidth - MIN_TOOLS_WIDTH) < 0.001);
  assert.equal(
    minimumSplit.editorWidth + minimumSplit.toolsWidth + EXPANDED_GAP,
    MIN_SIDE_BY_SIDE_WIDTH,
    "minimum width constraints fit without horizontal overflow"
  );

  const expandedEditor = resolveLyricsWorkspaceSplit(1220, 0.75);
  assert.ok(expandedEditor.editorWidth > defaultSplit.editorWidth, "dragging toward the sidebar widens the lyrics editor");
  assert.ok(expandedEditor.toolsWidth >= MIN_TOOLS_WIDTH, "widening the editor still respects the minimum tools width");

  const clampedMax = resolveLyricsWorkspaceSplit(1220, 0.95);
  assert.ok(clampedMax.toolsWidth >= MIN_TOOLS_WIDTH, "overshooting the drag range clamps at the minimum tools width");
  assert.ok(clampedMax.ratio <= __internalLyricsWorkspaceLayout.MAX_EDITOR_RATIO + 0.0001, "ratio clamps at MAX_EDITOR_RATIO");

  const clampedMin = resolveLyricsWorkspaceSplit(1220, 0.2);
  assert.ok(clampedMin.editorWidth >= MIN_EDITOR_WIDTH, "shrinking the editor clamps at the minimum editor width");
  assert.ok(clampedMin.ratio >= __internalLyricsWorkspaceLayout.MIN_EDITOR_RATIO - 0.0001, "ratio clamps at MIN_EDITOR_RATIO");

  console.log("Lyrics workspace split layout tests passed");
});

test("lyric-separator", async () => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  const text = `First\n${token}\nLast`;
  const range = { start: 6, end: 6 + token.length };
  assert.deepEqual(separatorRanges(text), [range]);
  assert.deepEqual(separatorRanges(`literal ${token} text`), []);
  assert.deepEqual(expandSeparatorSelection(text, { start: 9, end: 9 }), range);
  assert.deepEqual(expandSeparatorSelection(text, { start: 2, end: 10 }), { start: 2, end: range.end });
  assert.deepEqual(adjacentSeparator(text, range.end + 1, true), range);
  assert.deepEqual(adjacentSeparator(text, range.start - 1, false), range);
  assert.equal(adjacentSeparator(text, text.length, true), undefined);
  assert.equal(insertSeparator("First\nLast", 2).text, text);
  assert.equal(insertSeparator("First\n\nLast", 6).text, `First\n${token}\n\nLast`);
  assert.equal(insertSeparator("", 0).text, `${token}\n`);
  assert.equal(insertSeparator("\nLast", 0).text, `${token}\nLast`);
  assert.equal(insertSeparator(text, 9).text, text);
  assert.equal(protectSeparatorEdit(text, text.slice(0, 10) + text.slice(11), 10).text, "First\nLast");
  assert.equal(protectSeparatorEdit(text, text.slice(0, 9) + "替换" + text.slice(10), 11).text, "First\n替换\nLast");
  assert.equal(protectSeparatorEdit(text, text.replace(`\n${token}`, token), 5).text, text);
  assert.equal(protectSeparatorEdit(text, text.replace(`${token}\n`, token), range.end).text, text);
  assert.equal(protectSeparatorEdit(text, text.replace(token, `before${token}`), 12).text, `First\nbefore\n${token}\nLast`);
  assert.equal(protectSeparatorEdit(text, text.replace(token, `${token}after`), range.end + 5).text, `First\n${token}\nafter\nLast`);
  assert.equal(protectSeparatorEdit(text, "", 0).text, "");
  assert.equal(protectSeparatorEdit(text, text.replace(token, "<replacement />"), 20, range).text, "First\n<replacement />\nLast");
  const stanzas = createLyricDocumentV2(insertSeparator("First\n\nLast", 6).text, "一\n\n二");
  assert.deepEqual(getLyricDocumentRows(stanzas).filter((row) => !row.isSeparator).map((row) => row.translation), [["一"], ["二"]]);

  const document = createLyricDocumentV2(text, "一\n二");
  const rows = getLyricDocumentRows(document);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => [row.source, row.translation]), [[["First"], ["一"]], [[], []], [["Last"], ["二"]]]);
  assert.equal(rows[1].isSeparator, true);
  assert.deepEqual(countLyricDocumentLines(document), { source: 2, translation: 2, total: 4 });
  assert.equal(hasAuthoredLyrics(createLyricDocumentV2(token)), false);
  assert.deepEqual(serializeLyricDocument(cloneLyricDocument(document)), { source: text, translation: "一\n二" });
  const dual = createLyricDocumentV2(text, `一\n${token}\n二`);
  assert.equal(getLyricDocumentRows(dual).filter((row) => row.isSeparator).length, 1);
  assert.equal(getLyricDocumentRows(swapLyricDocumentColumns(document))[1].isSeparator, true);
  const edited = reconcileLyricDocumentV2(document, text.replace("Last", "Later"), "一\n二");
  assert.equal(getLyricDocumentRows(edited)[1].unitId, rows[1].unitId);
  assert.equal(applyUnitTranslations(document, [{ id: rows[1].unitId, translation: ["bad"] }]), null);
  const translated = parseStructuredTranslation(JSON.stringify([
    { id: rows[0].unitId, translation: ["壹"] }, { id: rows[2].unitId, translation: ["贰"] }
  ]), document);
  assert.equal(translated.text, "壹\n贰");
  assert.equal(getLyricDocumentRows(translated.document)[1].isSeparator, true);
  assert.equal(analyzeLyricsDocument({ lyrics: text, translationText: "一\n二", translationEnabled: true }).lineDifference, 0);
  assert.equal(mergeSelectedLyricsLines(`One\nTwo\n${token}\nThree\nFour`, { start: 0, end: 100 }).text, `One Two\n${token}\nThree Four`);
  assert.deepEqual(splitAlternatingLyrics(`First\n一\n${token}\nLast\n二`, "zh"), { lyrics: text, translationText: `一\n${token}\n二` });

  for (const separatorStyle of ["dot", "line"] as const) {
    for (const Component of [LyricsBlock, LandscapeLyricsContent]) {
      const $ = load(renderToStaticMarkup(<Component lyricDocument={document} translationEnabled
        lyricFontSize={60} translationScale={0.7} lineHeight={1.6} textColor="#fff" align="left" separatorStyle={separatorStyle} />));
      assert.equal($(`[data-lyric-separator="${separatorStyle}"]`).length, 1);
      assert.equal($("[data-auto-width-line]").length, 4);
      assert.ok(!$.text().includes(token));
      assert.equal($("[data-lyric-separator]").prev().text(), "First一");
      assert.equal($("[data-lyric-separator]").next().text(), "Last二");
    }
  }
  assert.equal(normalizeCardStyle({ ...defaultState.style, separatorStyle: undefined }).separatorStyle, "dot");
  assert.equal(normalizeCardStyle({ ...defaultState.style, separatorStyle: "line" }).separatorStyle, "line");
  const require = createRequire(import.meta.url);
  const { normalizeEditorDraft } = require("../../dist-electron/electron/editor-draft.js");
  const draft = normalizeEditorDraft({ version: 1, content: { lyricDocument: document },
    style: { ...defaultState.style, separatorStyle: "line" }, view: { step: 4, exportFormat: "png", exportQuality: "high" }
  }, (content: unknown) => content);
  assert.equal(draft.style.separatorStyle, "line");
  assert.deepEqual(Object.keys(separatorCopy).sort(), ["en", "es", "fr", "ja", "zh", "zh-TW"].sort());
  for (const copy of Object.values(separatorCopy)) {
    assert.ok(Object.values(copy).every((value) => value.trim().length > 0));
  }
  console.log("Separator editing, bilingual alignment, translation, persistence and both card layouts passed.");
});

test("lyric-typography", async () => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;

  for (const fontSize of [34, 42, 60, 72]) {
    let previousWrapHeight = 0;
    let previousManualGap = 0;
    for (let step = 0; step <= 12; step++) {
      const lineHeight = Number((1.5 + step * 0.05).toFixed(2));
      const { wrapLineHeight, edgePadding } = getLyricLineSpacing(lineHeight, fontSize);
      assert.ok(wrapLineHeight < lineHeight, "soft wraps are closer than authored lines at every slider value");
      assert.ok(wrapLineHeight > previousWrapHeight, "wrap spacing responds to the slider");
      assert.ok(edgePadding * 2 > previousManualGap, "authored-line separation also responds to the slider");
      assert.ok(Math.abs(wrapLineHeight * fontSize + edgePadding * 2 - lineHeight * fontSize) < 0.0001,
        "single-line height preserves the selected authored line height");
      previousWrapHeight = wrapLineHeight;
      previousManualGap = edgePadding * 2;
    }
  }
  for (const value of [Number.NaN, Infinity, 0, 1.83, 10]) {
    assert.deepEqual(getLyricLineSpacing(value, 60), getLyricLineSpacing(normalizeLyricLineHeight(value), 60));
  }

  const source = `First authored line\nSecond authored line\n\nNext stanza\n${LYRIC_SEPARATOR}\nLast line`;
  const translation = `第一行译文\n第二行译文\n\n下一段\n${LYRIC_SEPARATOR}\n末行`;
  const document = createLyricDocumentV2(source, translation);
  const firstUnits = document.blocks[0].units;
  const merged = mergeUnits(document, firstUnits[0].id, firstUnits[1].id);
  assert.ok(merged, "multi-line bilingual unit fixture merges successfully");
  assert.deepEqual(serializeLyricDocument(merged), { source, translation }, "rendering needs no document migration");

  for (const Component of [LyricsBlock, LandscapeLyricsContent]) {
    for (const lyricDocument of [document, merged]) {
      for (const translationEnabled of [false, true]) {
        for (const lineHeight of [1.5, 1.8, 2.1]) {
          const $ = load(renderToStaticMarkup(<Component lyricDocument={lyricDocument}
            translationEnabled={translationEnabled} lyricFontSize={60} translationScale={0.7}
            lineHeight={lineHeight} textColor="#ffffff" align="left" />));
          assert.deepEqual($("[data-auto-width-line=lyric]").map((_, element) => $(element).text()).get(),
            ["First authored line", "Second authored line", "Next stanza", "Last line"]);
          assert.equal($("[data-auto-width-line=translation]").length, translationEnabled ? 4 : 0);
          assert.equal($("[data-lyric-separator]").length, 1);
          const keys = $("[data-auto-width-line]").map((_, element) =>
            `${$(element).attr("data-auto-width-line")}:${$(element).attr("data-auto-width-line-index")}`).get();
          assert.equal(new Set(keys).size, keys.length, "all authored lines have unique measurement keys");
          for (const element of $("[data-auto-width-line]").toArray()) {
            assert.equal(element.children.length, 1, "measurement can read a direct text node for every line");
            assert.equal(element.children[0].type, "text");
            assert.ok($(element).attr("style")?.includes(`line-height:${getLyricLineSpacing(lineHeight, 60).wrapLineHeight}`));
          }
        }
      }
    }
    const $ = load(renderToStaticMarkup(<Component lyricDocument={createLyricDocumentV2("", "译文一\n译文二")}
      translationEnabled lyricFontSize={60} translationScale={0.7} lineHeight={1.8} textColor="#ffffff" align="center" />));
    assert.equal($("[data-auto-width-line=lyric]").length, 0, "translation-only units stay translation-only");
    assert.equal($("[data-auto-width-line=translation]").length, 2);

    const emptyLines = { ...document, blocks: [{ id: "blank-block", units: [{ id: "blank-unit", source: ["", ""], translation: ["", ""] }] }] };
    const blankMarkup = load(renderToStaticMarkup(<Component lyricDocument={emptyLines}
      translationEnabled lyricFontSize={60} translationScale={0.7} lineHeight={1.8} textColor="#ffffff" align="left" />));
    assert.equal(blankMarkup("[data-auto-width-line=lyric]").length, 2, "authored empty lines inside a unit keep their height");
    assert.equal(blankMarkup("[data-auto-width-line=translation]").length, 2);
  }

  const $ = load(renderToStaticMarkup(<LyricTextLines lines={["one\r\ntwo", "", "three"]}
    kind="translation" rowIndex={0} fontSize={42} lineHeight={1.8} className="font-medium" style={{ marginTop: 12 }} />));
  assert.deepEqual($("p").map((_, element) => $(element).text()).get(), ["one", "two", "\u00a0", "three"]);
  assert.match($("p").first().attr("style") ?? "", /margin-top:12px/);
  assert.ok($("p").slice(1).toArray().every((element) => $(element).attr("style")?.includes("margin-top:0")),
    "the source/translation gap applies only once per track");

  console.log("Lyric spacing slider, authored lines, bilingual units, separators and measurement nodes passed.");
});

test("project-signature", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  (globalThis as typeof globalThis & { React: typeof React }).React = React;

  const portrait = load(renderToStaticMarkup(<ProjectSignature color="#F8FAFC" />));
  const portraitSignature = portrait("[data-project-signature]");

  assert.equal(portraitSignature.text(), PROJECT_SIGNATURE_TEXT, "the signature is one continuous repository slug");
  assert.equal(portraitSignature.attr("aria-label"), PROJECT_SIGNATURE_TEXT, "the signature exposes one accessible label");
  assert.equal(portraitSignature.children().length, 2, "owner and repository remain the only visual parts");
  assert.equal(portraitSignature.find("div").length, 0, "the signature has no decorative divider lines");
  assert.match(portraitSignature.attr("style") ?? "", /font-family:inherit/);
  assert.match(portraitSignature.attr("style") ?? "", /font-size:26px/);
  assert.match(portraitSignature.attr("class") ?? "", /text-left/);

  for (const variant of ["portrait", "landscape"] as const) {
    for (const showSharedBy of [false, true]) {
      for (const showGeneratedWatermark of [false, true]) {
        const Component = variant === "portrait" ? CardFooter : LandscapeAccessories;
        const footer = load(renderToStaticMarkup(<Component
          showSharedBy={showSharedBy} sharedByText="Shared by Test"
          showGeneratedWatermark={showGeneratedWatermark} textColor="#F8FAFC"
        />));
        assert.equal(footer("footer").length, Number(showSharedBy || showGeneratedWatermark));
        if (showSharedBy || showGeneratedWatermark) {
          assert.match(footer("footer").attr("style") ?? "", /Mona Sans/);
          assert.equal(footer("footer").children().length, Number(showSharedBy) + Number(showGeneratedWatermark));
        }
        assert.equal(footer("img").length, 0, "credits never render platform imagery");
        assert.equal(footer("[data-card-shared-by]").length, Number(showSharedBy));
        assert.equal(footer("[data-project-signature]").length, Number(showGeneratedWatermark));
        if (showSharedBy) assert.match(footer("[data-card-shared-by]").attr("class") ?? "", /text-right/);
        if (showSharedBy && showGeneratedWatermark) {
          assert.equal(footer("footer").children().first().attr("data-card-shared-by"), "true");
          assert.equal(footer("footer").children().last().attr("data-project-signature"), "true");
        }
      }
    }
  }
  assert.equal(renderToStaticMarkup(<CardFooter showSharedBy sharedByText="  " showGeneratedWatermark={false} textColor="#fff" />), "");
  for (const showSharedBy of [false, true]) {
    for (const showGeneratedWatermark of [false, true]) {
      const style = { ...defaultState.style, contentMode: "instrumental" as const,
        showSharedBy, showGeneratedWatermark, sharedByText: "Shared by Test" };
      const card = load(renderToStaticMarkup(<LyricCard
        song={defaultState.song} lyricDocument={defaultState.lyricDocument} style={style}
      />));
      const info = card("[data-instrumental-song-info]");
      assert.equal(card("[data-card-footer]").length, Number(showSharedBy || showGeneratedWatermark));
      assert.equal(info.find("[data-card-shared-by], [data-project-signature]").length, 0,
        "instrumental credits remain separate from song metadata");
      assert.equal(card("[data-card-shared-by]").length, Number(showSharedBy));
      assert.equal(card("[data-project-signature]").length, Number(showGeneratedWatermark));
      if (showSharedBy || showGeneratedWatermark) {
        assert.match(card("[data-card-credits]").attr("style") ?? "", /font-style:normal/);
        for (const row of card("[data-card-credits]").children().toArray()) {
          assert.match(card(row).attr("style") ?? "", /text-align:left/);
        }
      }
      const layout = getPortraitLayout({ width: 1080, height: 1080 }, style);
      assert.equal(layout.footerRect, undefined, "instrumental renderer positions its own separate footer");
      assert.equal(layout.lyricsRect.height, layout.safeRect.height,
        "edge-to-edge instrumental artwork uses the whole canvas");
    }
  }
  for (const instrumentalAlign of ["left", "center"] as const) {
    const footer = load(renderToStaticMarkup(<CardFooter showSharedBy
      sharedByText="   " showGeneratedWatermark textColor="#fff" instrumentalAlign={instrumentalAlign} />));
    assert.equal(footer("[data-card-shared-by]").length, 0, "blank sharers reserve no row");
    assert.match(footer("[data-project-signature]").attr("style") ?? "", /font-size:32px/);
    assert.ok(footer("[data-project-signature]").attr("style")?.includes(`text-align:${instrumentalAlign}`));
    const shared = load(renderToStaticMarkup(<CardFooter showSharedBy sharedByText="A listener"
      showGeneratedWatermark textColor="#fff" instrumentalAlign={instrumentalAlign} />));
    assert.match(shared("[data-card-shared-by]").attr("style") ?? "", /font-size:36px/);
    assert.ok(shared("[data-card-shared-by]").attr("style")?.includes(`text-align:${instrumentalAlign}`));
    assert.match(shared("[data-card-credits]").attr("style") ?? "", /gap:14px/);
  }
  const landscape = load(renderToStaticMarkup(<LandscapeAccessories
    showSharedBy sharedByText="Test" showGeneratedWatermark textColor="#fff" scale={1.25}
  />));
  assert.match(landscape("[data-project-signature]").attr("style") ?? "", /font-size:37\.5px/);

  for (const align of ["left", "center"] as const) {
    const layout = getPortraitLayout({ width: 1080, height: 1440 }, {
      ...defaultState.style, align, showGeneratedWatermark: true
    });
    assert.equal(layout.footerRect?.x, layout.lyricsRect.x);
    assert.equal(layout.footerRect?.width, layout.lyricsRect.width);
  }
  const legacyStyle = { ...defaultState.style, showPlatformBadge: true, showSharedBy: false,
    showGeneratedWatermark: false, showWatermark: false };
  assert.equal(getPortraitLayout({ width: 1080, height: 1440 }, legacyStyle, "spotify").footerRect, undefined,
    "legacy platform settings reserve no footer space");

  for (const [showSharedBy, showGeneratedWatermark, height] of [
    [true, false, 34], [false, true, 37], [true, true, 84], [false, false, 0]
  ] as const) {
    const layout = getPortraitLayout({ width: 1080, height: 1440 }, {
      ...defaultState.style, showSharedBy, sharedByText: "A listener", showGeneratedWatermark
    });
    assert.equal(layout.footerRect?.height ?? 0, height, "portrait reserves only visible footer rows");
  }

  assert.equal(defaultState.style.watermark, PROJECT_SIGNATURE_TEXT, "new documents retain the canonical signature text");
  assert.deepEqual(
    {
      zh: messages.zh.showGeneratedWatermark,
      en: messages.en.showGeneratedWatermark,
      fr: messages.fr.showGeneratedWatermark,
      ja: messages.ja.showGeneratedWatermark,
      es: messages.es.showGeneratedWatermark
    },
    {
      zh: "显示项目署名",
      en: "Show project signature",
      fr: "Afficher la signature du projet",
      ja: "プロジェクト署名を表示",
      es: "Mostrar firma del proyecto"
    },
    "the editor label describes a project signature in every authored locale"
  );
  assert.equal(settingsCopy.en.defaultGeneratedWatermark, "Project signature");
  assert.equal(settingsCopy.zh.defaultGeneratedWatermark, "项目署名");
  assert.equal(settingsCopy["zh-TW"].defaultGeneratedWatermark, "專案署名");
  for (const locale of Object.keys(messages)) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(messages[locale as keyof typeof messages], "landscapeHeightFloorHint"),
      false,
      `${locale} no longer exposes the removed landscape auto-height hint`
    );
  }

  console.log("project signature component, layout, defaults, and copy checks passed");

  }
  await runWithLoadedLocales();
});
