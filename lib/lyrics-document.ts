import { isSeparatorLine, isSeparatorUnit, LYRIC_SEPARATOR } from "@/lib/lyric-separator";
import type { CardLayoutMode, ContentMode, Locale } from "@/lib/types";
import {
  isLyricDocumentV2 as validateSharedLyricDocumentV2,
  serializeLyricDocumentTrack as serializeSharedLyricDocumentTrack
} from "@/shared/lyrics-document-v2-contract";

// ============================================================================
// 1. Immutable LyricDocumentV2 Core
// ============================================================================

export interface LyricDocumentV2 {
  schemaVersion: 2;
  id: string;
  revision: number;
  blocks: LyricBlock[];
  formatting?: LyricDocumentFormatting;
}

export interface LyricBlock {
  id: string;
  units: LyricUnit[];
  formatting?: LyricBlockFormatting;
}

export interface LyricUnit {
  id: string;
  source: string[];
  translation?: string[];
}

export type LyricDocumentFormatting = { sourcePrefix: string; translationPrefix: string };
export type LyricBlockFormatting = {
  sourcePresent: boolean;
  translationPresent: boolean;
  sourceSeparatorAfter: string;
  translationSeparatorAfter: string;
};
export type LyricDocumentPlainText = { source: string; translation: string };
export type LyricDocumentRow = {
  isSeparator?: boolean;
  blockId: string;
  unitId: string;
  source: string[];
  translation: string[];
  isBlockStart: boolean;
  sourceGapBeforeLines: number;
  translationGapBeforeLines: number;
};
export type LyricUnitTranslationUpdate = { id: string; translation: string | string[] };

type TrackDraft = { prefix: string; blocks: Array<{ lines: string[]; separatorAfter: string }> };
type BlockDraft = { units: Array<{ source: string[]; translation?: string[] }>; formatting: LyricBlockFormatting };

let fallbackIdCounter = 0;

function createLyricId(prefix: string) {
  if (typeof globalThis.crypto?.randomUUID === "function") return `${prefix}-${globalThis.crypto.randomUUID()}`;
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

const normalizeNewlines = (value: string) => value.replace(/\r\n?|\n/gu, "\n");
const isBlank = (value: string) => value.trim().length === 0;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const arraysEqual = (left: string[], right: string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export function createEmptyLyricDocument(idFactory: (prefix: string) => string = createLyricId): LyricDocumentV2 {
  return { schemaVersion: 2, id: idFactory("document"), revision: 0, blocks: [], formatting: { sourcePrefix: "", translationPrefix: "" } };
}

export function createLyricDocumentV2(
  source: string,
  translation = "",
  options: { documentId?: string; revision?: number; idFactory?: (prefix: string) => string } = {}
): LyricDocumentV2 {
  const idFactory = options.idFactory ?? createLyricId;
  const draft = parseDocumentDraft(source, translation);
  return {
    schemaVersion: 2,
    id: options.documentId ?? idFactory("document"),
    revision: options.revision ?? 0,
    blocks: draft.blocks.map((block) => ({
      id: idFactory("block"),
      formatting: block.formatting,
      units: block.units.map((unit) => ({
        id: idFactory("unit"),
        source: unit.source,
        ...(unit.translation ? { translation: unit.translation } : {})
      }))
    })),
    formatting: draft.formatting
  };
}

export function reconcileLyricDocumentV2(
  previous: LyricDocumentV2,
  source: string,
  translation: string,
  idFactory: (prefix: string) => string = createLyricId
): LyricDocumentV2 {
  const currentText = serializeLyricDocument(previous);
  const normalizedSource = normalizeNewlines(source);
  const normalizedTranslation = normalizeNewlines(translation);
  if (currentText.source === normalizedSource && currentText.translation === normalizedTranslation) return previous;

  const draft = parseDocumentDraft(normalizedSource, normalizedTranslation);
  const blockSig = (b: LyricBlock) => b.units.map((u) => `${u.source.join("\n")}\u001f${(u.translation ?? []).join("\n")}`).join("\u001e");
  const draftSig = (b: BlockDraft) => b.units.map((u) => `${u.source.join("\n")}\u001f${(u.translation ?? []).join("\n")}`).join("\u001e");
  const unitSig = (u: { source: string[]; translation?: string[] }) => `${u.source.join("\n")}\u001f${(u.translation ?? []).join("\n")}`;

  const blockMatches = reconcileSequence(previous.blocks, draft.blocks, blockSig, draftSig);
  const blocks = draft.blocks.map((nextBlock, blockIndex) => {
    const previousBlock = blockMatches[blockIndex];
    const unitMatches = reconcileSequence(previousBlock?.units ?? [], nextBlock.units, unitSig, unitSig);
    return {
      id: previousBlock?.id ?? idFactory("block"),
      formatting: nextBlock.formatting,
      units: nextBlock.units.map((nextUnit, unitIndex) => ({
        id: unitMatches[unitIndex]?.id ?? idFactory("unit"),
        source: [...nextUnit.source],
        ...(nextUnit.translation ? { translation: [...nextUnit.translation] } : {})
      }))
    } satisfies LyricBlock;
  });

  return { schemaVersion: 2, id: previous.id, revision: previous.revision + 1, blocks, formatting: draft.formatting };
}

export function serializeLyricDocument(document: LyricDocumentV2): LyricDocumentPlainText {
  return {
    source: serializeSharedLyricDocumentTrack(document, "source"),
    translation: serializeSharedLyricDocumentTrack(document, "translation")
  };
}

export const serializeLyricDocumentSource = (document: LyricDocumentV2) =>
  serializeSharedLyricDocumentTrack(document, "source");

export const serializeLyricDocumentTranslation = (document: LyricDocumentV2) =>
  serializeSharedLyricDocumentTrack(document, "translation");

export function getLyricDocumentRows(document: LyricDocumentV2): LyricDocumentRow[] {
  const sourceGaps = trackGapBeforeLines(document, "source");
  const translationGaps = trackGapBeforeLines(document, "translation");
  return document.blocks.flatMap((block, blockIndex) =>
    block.units.map((unit, unitIndex) => ({
      blockId: block.id,
      unitId: unit.id,
      ...(isSeparatorUnit(unit) ? { isSeparator: true } : {}),
      source: isSeparatorUnit(unit) ? [] : [...unit.source],
      translation: isSeparatorUnit(unit) ? [] : [...(unit.translation ?? [])],
      isBlockStart: unitIndex === 0,
      sourceGapBeforeLines: unitIndex === 0 ? sourceGaps[blockIndex] : 0,
      translationGapBeforeLines: unitIndex === 0 ? translationGaps[blockIndex] : 0
    }))
  );
}

export function hasAuthoredLyrics(document: LyricDocumentV2) {
  return document.blocks.some((block) =>
    block.units.some(
      (unit) =>
        !isSeparatorUnit(unit) &&
        (unit.source.some((line) => line.trim().length > 0) || unit.translation?.some((line) => line.trim().length > 0))
    )
  );
}

export function countLyricDocumentLines(document: LyricDocumentV2, translationEnabled = true) {
  let source = 0;
  let translation = 0;
  for (const block of document.blocks) {
    for (const unit of block.units) {
      if (isSeparatorUnit(unit)) continue;
      source += unit.source.filter((line) => line.trim().length > 0).length;
      if (translationEnabled) translation += (unit.translation ?? []).filter((line) => line.trim().length > 0).length;
    }
  }
  return { source, translation, total: source + translation };
}

export function insertUnit(
  document: LyricDocumentV2,
  blockId: string,
  index: number,
  unit: Omit<LyricUnit, "id"> & { id?: string },
  idFactory: (prefix: string) => string = createLyricId
) {
  return updateBlock(document, blockId, (block) => {
    const nextId = unit.id ?? idFactory("unit");
    assertAvailableLyricId(document, nextId);
    const nextUnit: LyricUnit = {
      id: nextId,
      source: [...unit.source],
      ...(unit.translation ? { translation: [...unit.translation] } : {})
    };
    return { ...block, units: block.units.toSpliced(clamp(index, 0, block.units.length), 0, nextUnit) };
  });
}

export function updateUnit(
  document: LyricDocumentV2,
  unitId: string,
  update: Partial<Pick<LyricUnit, "source" | "translation">>
) {
  return updateUnitContainer(document, unitId, (block, index) => ({
    ...block,
    units: block.units.with(index, {
      ...block.units[index],
      ...(update.source ? { source: [...update.source] } : {}),
      ...(update.translation === undefined
        ? {}
        : update.translation.length > 0
          ? { translation: [...update.translation] }
          : { translation: undefined })
    })
  }));
}

export function mergeUnits(document: LyricDocumentV2, firstUnitId: string, secondUnitId: string) {
  for (const block of document.blocks) {
    const firstIndex = block.units.findIndex((unit) => unit.id === firstUnitId);
    const secondIndex = block.units.findIndex((unit) => unit.id === secondUnitId);
    if (firstIndex < 0 || secondIndex < 0 || firstIndex === secondIndex) continue;
    const lower = Math.min(firstIndex, secondIndex);
    const upper = Math.max(firstIndex, secondIndex);
    const first = block.units[lower];
    const second = block.units[upper];
    if (isSeparatorUnit(first) || isSeparatorUnit(second)) return document;
    const merged: LyricUnit = {
      id: first.id,
      source: [...first.source, ...second.source],
      ...(first.translation?.length || second.translation?.length
        ? { translation: [...(first.translation ?? []), ...(second.translation ?? [])] }
        : {})
    };
    const units = block.units.filter((_, index) => index !== lower && index !== upper);
    units.splice(lower, 0, merged);
    return replaceBlock(document, block.id, { ...block, units });
  }
  return document;
}

export function splitUnit(
  document: LyricDocumentV2,
  unitId: string,
  sourceIndex: number,
  translationIndex = sourceIndex,
  idFactory: (prefix: string) => string = createLyricId
) {
  return updateUnitContainer(document, unitId, (block, index) => {
    const nextId = idFactory("unit");
    assertAvailableLyricId(document, nextId);
    const unit = block.units[index];
    if (isSeparatorUnit(unit)) return block;
    const sourceSplit = clamp(sourceIndex, 0, unit.source.length);
    const translation = unit.translation ?? [];
    const translationSplit = clamp(translationIndex, 0, translation.length);
    const first: LyricUnit = {
      id: unit.id,
      source: unit.source.slice(0, sourceSplit),
      ...(translationSplit > 0 ? { translation: translation.slice(0, translationSplit) } : {})
    };
    const second: LyricUnit = {
      id: nextId,
      source: unit.source.slice(sourceSplit),
      ...(translation.slice(translationSplit).length ? { translation: translation.slice(translationSplit) } : {})
    };
    return { ...block, units: block.units.toSpliced(index, 1, first, second) };
  });
}

export function moveUnit(document: LyricDocumentV2, unitId: string, targetBlockId: string, targetIndex: number) {
  const sourceBlock = document.blocks.find((block) => block.units.some((unit) => unit.id === unitId));
  const unit = sourceBlock?.units.find((candidate) => candidate.id === unitId);
  const targetBlock = document.blocks.find((block) => block.id === targetBlockId);
  if (!sourceBlock || !unit || !targetBlock) return document;
  const blocks = document.blocks
    .map((block) => (block.id === sourceBlock.id ? { ...block, units: block.units.filter((u) => u.id !== unitId) } : block))
    .map((block) =>
      block.id === targetBlockId
        ? { ...block, units: block.units.toSpliced(clamp(targetIndex, 0, block.units.length), 0, unit) }
        : block
    );
  return bump(document, blocks);
}

export function applyUnitTranslations(
  document: LyricDocumentV2,
  updates: LyricUnitTranslationUpdate[],
  expectedRevision = document.revision
) {
  if (document.revision !== expectedRevision) return null;
  const updateMap = new Map(updates.map((u) => [u.id, Array.isArray(u.translation) ? u.translation : [u.translation]]));
  const knownIds = new Set(
    document.blocks.flatMap((block) => block.units.filter((unit) => !isSeparatorUnit(unit)).map((unit) => unit.id))
  );
  if (updates.some((update) => !knownIds.has(update.id)) || updateMap.size !== updates.length) return null;
  let changed = false;
  const blocks = document.blocks.map((block) => ({
    ...block,
    units: block.units.map((unit) => {
      const translation = updateMap.get(unit.id);
      if (!translation || arraysEqual(unit.translation ?? [], translation)) return unit;
      changed = true;
      return { ...unit, translation: [...translation] };
    })
  }));
  return changed ? bump(document, blocks) : document;
}

export function swapLyricDocumentColumns(document: LyricDocumentV2): LyricDocumentV2 {
  return {
    schemaVersion: 2,
    id: document.id,
    revision: document.revision + 1,
    formatting: {
      sourcePrefix: document.formatting?.translationPrefix ?? "",
      translationPrefix: document.formatting?.sourcePrefix ?? ""
    },
    blocks: document.blocks.map((block) => ({
      id: block.id,
      formatting: {
        sourcePresent: block.formatting?.translationPresent ?? block.units.some((unit) => Boolean(unit.translation)),
        translationPresent: block.formatting?.sourcePresent ?? true,
        sourceSeparatorAfter: block.formatting?.translationSeparatorAfter ?? "",
        translationSeparatorAfter: block.formatting?.sourceSeparatorAfter ?? ""
      },
      units: block.units.map((unit) => ({
        id: unit.id,
        source: [...(unit.translation ?? [])],
        translation: [...unit.source]
      }))
    }))
  };
}

export function cloneLyricDocument(document: LyricDocumentV2): LyricDocumentV2 {
  return {
    schemaVersion: 2,
    id: document.id,
    revision: document.revision,
    formatting: document.formatting ? { ...document.formatting } : undefined,
    blocks: document.blocks.map((block) => ({
      id: block.id,
      formatting: block.formatting ? { ...block.formatting } : undefined,
      units: block.units.map((unit) => ({
        id: unit.id,
        source: [...unit.source],
        ...(unit.translation ? { translation: [...unit.translation] } : {})
      }))
    }))
  };
}

function parseDocumentDraft(source: string, translation: string) {
  const sourceTrack = parseTrack(source);
  const translationTrack = parseTrack(translation);
  const blockCount = Math.max(sourceTrack.blocks.length, translationTrack.blocks.length);
  const blocks: BlockDraft[] = [];
  for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
    const sourceBlock = sourceTrack.blocks[blockIndex];
    const translationBlock = translationTrack.blocks[blockIndex];
    const sourceLines = sourceBlock?.lines ?? [];
    const translationLines = translationBlock?.lines ?? [];
    const units: BlockDraft["units"] = [];
    let sourceIndex = 0;
    let translationIndex = 0;
    while (sourceIndex < sourceLines.length || translationIndex < translationLines.length) {
      const sourceLine = sourceLines[sourceIndex];
      const translationLine = translationLines[translationIndex];
      const sourceSeparator = sourceLine !== undefined && isSeparatorLine(sourceLine);
      const translationSeparator = translationLine !== undefined && isSeparatorLine(translationLine);
      if (sourceSeparator || translationSeparator) {
        units.push({
          source: sourceSeparator ? [sourceLine] : [],
          ...(translationSeparator ? { translation: [translationLine] } : {})
        });
        if (sourceSeparator) sourceIndex++;
        if (translationSeparator) translationIndex++;
        continue;
      }
      units.push({
        source: sourceLine === undefined ? [] : [sourceLine],
        ...(translationLine === undefined ? {} : { translation: [translationLine] })
      });
      if (sourceLine !== undefined) sourceIndex++;
      if (translationLine !== undefined) translationIndex++;
    }
    blocks.push({
      units,
      formatting: {
        sourcePresent: Boolean(sourceBlock),
        translationPresent: Boolean(translationBlock),
        sourceSeparatorAfter: sourceBlock?.separatorAfter ?? "",
        translationSeparatorAfter: translationBlock?.separatorAfter ?? ""
      }
    });
  }
  return {
    blocks,
    formatting: { sourcePrefix: sourceTrack.prefix, translationPrefix: translationTrack.prefix }
  };
}

function parseTrack(value: string): TrackDraft {
  const text = normalizeNewlines(value);
  if (!text) return { prefix: "", blocks: [] };
  const tokens: Array<{ text: string; ending: string }> = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      tokens.push({ text: text.slice(start, i), ending: "\n" });
      start = i + 1;
    }
  }
  if (start < text.length) tokens.push({ text: text.slice(start), ending: "" });

  let index = 0;
  let prefix = "";
  while (index < tokens.length && isBlank(tokens[index].text)) {
    prefix += tokens[index].text + tokens[index].ending;
    index += 1;
  }
  const blocks: TrackDraft["blocks"] = [];
  while (index < tokens.length) {
    const lines: string[] = [];
    let lastEnding = "";
    while (index < tokens.length && !isBlank(tokens[index].text)) {
      lines.push(tokens[index].text);
      lastEnding = tokens[index].ending;
      index += 1;
    }
    let separatorAfter = index < tokens.length || lastEnding ? lastEnding : "";
    while (index < tokens.length && isBlank(tokens[index].text)) {
      separatorAfter += tokens[index].text + tokens[index].ending;
      index += 1;
    }
    if (lines.length > 0) blocks.push({ lines, separatorAfter });
  }
  return { prefix, blocks };
}

function trackGapBeforeLines(document: LyricDocumentV2, track: "source" | "translation") {
  const gaps = Array<number>(document.blocks.length).fill(0);
  let pendingGap = 0;
  for (let index = 0; index < document.blocks.length; index += 1) {
    const formatting = canonicalBlockFormatting(document.blocks[index]);
    const present = track === "source" ? formatting.sourcePresent : formatting.translationPresent;
    if (!present) continue;
    gaps[index] = pendingGap;
    const separator = track === "source" ? formatting.sourceSeparatorAfter : formatting.translationSeparatorAfter;
    let newlines = 0;
    for (const ch of separator) if (ch === "\n") newlines += 1;
    pendingGap = Math.max(0, newlines - 1);
  }
  return gaps;
}

function canonicalBlockFormatting(block: LyricBlock): LyricBlockFormatting {
  return (
    block.formatting ?? {
      sourcePresent: block.units.some((unit) => unit.source.length > 0),
      translationPresent: block.units.some((unit) => (unit.translation?.length ?? 0) > 0),
      sourceSeparatorAfter: "",
      translationSeparatorAfter: ""
    }
  );
}

function reconcileSequence<Old, Next>(
  previous: Old[],
  next: Next[],
  previousSignature: (value: Old) => string,
  nextSignature: (value: Next) => string
) {
  const result = Array<Old | undefined>(next.length).fill(undefined);
  const used = new Set<number>();
  const previousBySignature = new Map<string, number[]>();
  previous.forEach((value, index) => {
    const sig = previousSignature(value);
    const indexes = previousBySignature.get(sig) ?? [];
    indexes.push(index);
    previousBySignature.set(sig, indexes);
  });
  previousBySignature.forEach((indexes) => indexes.reverse());
  let fallbackIndex = 0;
  for (let nextIndex = 0; nextIndex < next.length; nextIndex += 1) {
    const previousIndex = previousBySignature.get(nextSignature(next[nextIndex]))?.pop();
    if (previousIndex === undefined) continue;
    result[nextIndex] = previous[previousIndex];
    used.add(previousIndex);
  }
  for (let nextIndex = 0; nextIndex < next.length; nextIndex += 1) {
    if (result[nextIndex]) continue;
    if (nextIndex < previous.length && !used.has(nextIndex)) {
      result[nextIndex] = previous[nextIndex];
      used.add(nextIndex);
      continue;
    }
    while (fallbackIndex < previous.length && used.has(fallbackIndex)) fallbackIndex += 1;
    if (fallbackIndex < previous.length) {
      result[nextIndex] = previous[fallbackIndex];
      used.add(fallbackIndex);
      fallbackIndex += 1;
    }
  }
  return result;
}

function updateBlock(document: LyricDocumentV2, blockId: string, update: (block: LyricBlock) => LyricBlock) {
  const block = document.blocks.find((candidate) => candidate.id === blockId);
  return block ? replaceBlock(document, blockId, update(block)) : document;
}

function updateUnitContainer(document: LyricDocumentV2, unitId: string, update: (block: LyricBlock, index: number) => LyricBlock) {
  for (const block of document.blocks) {
    const index = block.units.findIndex((unit) => unit.id === unitId);
    if (index >= 0) return replaceBlock(document, block.id, update(block, index));
  }
  return document;
}

function replaceBlock(document: LyricDocumentV2, blockId: string, nextBlock: LyricBlock) {
  return bump(document, document.blocks.map((block) => (block.id === blockId ? nextBlock : block)));
}

function assertAvailableLyricId(document: LyricDocumentV2, id: string) {
  if (!id || document.id === id || document.blocks.some((b) => b.id === id || b.units.some((u) => u.id === id))) {
    throw new Error(`Lyric document ID must be unique: ${id || "<empty>"}`);
  }
}

function bump(document: LyricDocumentV2, blocks: LyricBlock[]): LyricDocumentV2 {
  return {
    ...document,
    revision: document.revision + 1,
    blocks: blocks
      .filter((block) => block.units.length > 0)
      .map((block) => ({
        ...block,
        formatting: {
          ...canonicalBlockFormatting(block),
          sourcePresent: block.units.some((unit) => unit.source.length > 0),
          translationPresent: block.units.some((unit) => (unit.translation?.length ?? 0) > 0)
        }
      }))
  };
}

export { validateSharedLyricDocumentV2 as isLyricDocumentV2 };

// ============================================================================
// 2. Export Line Budgets & Status
// ============================================================================

export const MAX_EXPORT_LYRIC_LINES = 36;
export const MAX_LANDSCAPE_LYRIC_LINES = 12;

export type ExportLyricLineStatus = {
  originalLineCount: number;
  translationLineCount: number;
  totalLineCount: number;
  maxLineCount: number;
  remainingLineCount: number;
  exceededLineCount: number;
  isExempt: boolean;
  isOverLimit: boolean;
  canExport: boolean;
};

export type ExportLyricLineStatusInput = {
  lyricDocument?: LyricDocumentV2;
  lyrics?: string;
  translationText?: string;
  translationEnabled: boolean;
  contentMode?: ContentMode;
  layoutMode?: CardLayoutMode;
};

export function countNonEmptyLogicalLines(text: string) {
  return text.split(/\r\n?|\n/).filter((line) => line.trim().length > 0 && !isSeparatorLine(line)).length;
}

export function getExportLyricLineStatus({
  lyricDocument,
  lyrics = "",
  translationText = "",
  translationEnabled,
  contentMode = "lyrics",
  layoutMode = "portrait"
}: ExportLyricLineStatusInput): ExportLyricLineStatus {
  const documentCounts = lyricDocument ? countLyricDocumentLines(lyricDocument, translationEnabled) : null;
  const originalLineCount = documentCounts?.source ?? countNonEmptyLogicalLines(lyrics);
  const translationLineCount = documentCounts?.translation ?? (translationEnabled ? countNonEmptyLogicalLines(translationText) : 0);
  const totalLineCount = originalLineCount + translationLineCount;
  const isExempt = contentMode === "instrumental";
  const maxLineCount = layoutMode === "landscape" ? MAX_LANDSCAPE_LYRIC_LINES : MAX_EXPORT_LYRIC_LINES;
  const exceededLineCount = isExempt ? 0 : Math.max(0, totalLineCount - maxLineCount);
  const isOverLimit = exceededLineCount > 0;
  return {
    originalLineCount,
    translationLineCount,
    totalLineCount,
    maxLineCount,
    remainingLineCount: isExempt ? maxLineCount : Math.max(0, maxLineCount - totalLineCount),
    exceededLineCount,
    isExempt,
    isOverLimit,
    canExport: !isOverLimit
  };
}

// ============================================================================
// 3. Workbench Text Transforms, Scope, Diagnostics & Undo History
// ============================================================================

export type LyricsWorkbenchEditor = "lyrics" | "translation";
export type LyricsSidebarTab = "cleanup" | "translation" | "review";
export type LyricsTextSelection = { start: number; end: number };
export type LyricsTextScope = { start: number; end: number; startLine: number; endLine: number; hasSelection: boolean; text: string };
export type LyricsTransformStats = {
  removedLines?: number;
  removedCharacters?: number;
  trailingWhitespaceLines?: number;
  whitespaceOnlyLines?: number;
  invisibleCharacters?: number;
  newlineChanges?: number;
  timestamps?: number;
  metadata?: number;
  mergedLines?: number;
  tags?: Array<{ line: number; text: string }>;
};
export type LyricsScopedTransform = {
  text: string;
  changed: boolean;
  selection: LyricsTextSelection;
  scope: LyricsTextScope;
  stats: LyricsTransformStats;
};
export type LyricsBlankMode = "trim" | "collapse" | "all";
export type LyricsDocumentSnapshot = {
  lyricDocument: LyricDocumentV2;
  lyrics: string;
  translationText: string;
  translationEnabled: boolean;
};
export type LyricsSelectionSnapshot = LyricsTextSelection & { editor: LyricsWorkbenchEditor };
export type LyricsHistoryEntry = {
  id?: string;
  label: string;
  before: LyricsDocumentSnapshot;
  after: LyricsDocumentSnapshot;
  beforeSelection: LyricsSelectionSnapshot;
  afterSelection: LyricsSelectionSnapshot;
};
export type LyricsOperationHistory = { past: LyricsHistoryEntry[]; future: LyricsHistoryEntry[] };
export type LyricsIssueKind = "long-line" | "duplicate-line" | "invisible-character";
export type LyricsIssue = { id: string; kind: LyricsIssueKind; editor: LyricsWorkbenchEditor; line: number; excerpt: string; count: number };
export type LyricsDocumentAnalysis = {
  originalLineCount: number;
  translationLineCount: number;
  lineDifference: number;
  firstUnpairedLine: number | null;
  issues: LyricsIssue[];
};

const INVISIBLE_CHARACTER_PATTERN = /[\u200B-\u200D\u2060\uFEFF]/gu;
const PARAGRAPH_TAG_PATTERN = /^\s*[\[(（【]\s*(?:(?:pre[-\s]?)?chorus|verse|bridge|intro|outro|hook|refrain|interlude|instrumental|solo|break|repeat|couplet|pont|estribillo|verso|coro|puente|introducci[oó]n|主歌|副歌|预副歌|導歌|导歌|前奏|间奏|間奏|桥段|橋段|尾奏|独奏|獨奏|合唱|ヴァース|コーラス|ブリッジ|イントロ|アウトロ|サビ|[ABCＡＢＣ]メロ)(?:\s*(?:\d+|[一二三四五六七八九十]+))?(?:\s*[:：-]\s*[^)\]）】]{1,40})?\s*[\])）】]\s*$/iu;
const LRC_METADATA_PATTERN = /^\s*\[(?:ar|ti|al|by|offset|re|ve|length|tool|au):[^\]]*\]\s*$/iu;
const LRC_TIMESTAMP_PREFIX_PATTERN = /^(?:\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+/u;
const HISTORY_LIMIT = 20;
const lineNumberAt = (text: string, index: number) => text.slice(0, clamp(index, 0, text.length)).split("\n").length;
const editorLines = (text: string) => (text ? normalizeNewlines(text).split("\n") : []);

export function resolveLyricsTextScope(text: string, selection: LyricsTextSelection): LyricsTextScope {
  const start = clamp(Math.min(selection.start, selection.end), 0, text.length);
  const end = clamp(Math.max(selection.start, selection.end), start, text.length);
  if (end <= start) {
    return { start: 0, end: text.length, startLine: 1, endLine: Math.max(1, editorLines(text).length), hasSelection: false, text };
  }
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const inclusiveEnd = Math.max(start, end - 1);
  const nextBreak = text.indexOf("\n", inclusiveEnd);
  const rawLineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lineEnd = rawLineEnd > lineStart && text[rawLineEnd - 1] === "\r" ? rawLineEnd - 1 : rawLineEnd;
  return {
    start: lineStart,
    end: lineEnd,
    startLine: lineNumberAt(text, lineStart),
    endLine: lineNumberAt(text, inclusiveEnd),
    hasSelection: true,
    text: text.slice(lineStart, lineEnd)
  };
}

function applyScopedTransform(
  text: string,
  selection: LyricsTextSelection,
  transform: (source: string, scope: LyricsTextScope) => { text: string; stats: LyricsTransformStats }
): LyricsScopedTransform {
  const scope = resolveLyricsTextScope(text, selection);
  const result = transform(scope.text, scope);
  const nextText = `${text.slice(0, scope.start)}${result.text}${text.slice(scope.end)}`;
  const nextSelection = scope.hasSelection
    ? { start: scope.start, end: scope.start + result.text.length }
    : { start: clamp(selection.start, 0, nextText.length), end: clamp(selection.start, 0, nextText.length) };
  return { text: nextText, changed: nextText !== text, selection: nextSelection, scope, stats: result.stats };
}

export function keepSelectedLyricsText(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  const start = clamp(Math.min(selection.start, selection.end), 0, text.length);
  const end = clamp(Math.max(selection.start, selection.end), start, text.length);
  if (end <= start) {
    const scope = resolveLyricsTextScope(text, { start, end });
    return { text, changed: false, selection: { start, end }, scope, stats: { removedCharacters: 0 } };
  }
  const selectedText = text.slice(start, end);
  const scope: LyricsTextScope = {
    start,
    end,
    startLine: lineNumberAt(text, start),
    endLine: lineNumberAt(text, Math.max(start, end - 1)),
    hasSelection: true,
    text: selectedText
  };
  return {
    text: selectedText,
    changed: start > 0 || end < text.length,
    selection: { start: 0, end: selectedText.length },
    scope,
    stats: { removedCharacters: text.length - selectedText.length }
  };
}

export function trimBoundaryBlankLines(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source) => {
    const lines = normalizeNewlines(source).split("\n");
    let start = 0;
    let end = lines.length;
    while (start < end && isBlank(lines[start])) start += 1;
    while (end > start && isBlank(lines[end - 1])) end -= 1;
    return { text: lines.slice(start, end).join("\n"), stats: { removedLines: start + (lines.length - end) } };
  });
}

export function collapseConsecutiveBlankLines(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source) => {
    const next: string[] = [];
    let previousWasBlank = false;
    let removedLines = 0;
    for (const line of normalizeNewlines(source).split("\n")) {
      const blank = isBlank(line);
      if (blank && previousWasBlank) {
        removedLines += 1;
        continue;
      }
      next.push(blank ? "" : line);
      previousWasBlank = blank;
    }
    return { text: next.join("\n"), stats: { removedLines } };
  });
}

export function removeAllBlankLines(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source) => {
    const lines = normalizeNewlines(source).split("\n");
    const next = lines.filter((line) => !isBlank(line));
    return { text: next.join("\n"), stats: { removedLines: lines.length - next.length } };
  });
}

export function cleanPastedLyrics(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source) => {
    const newlineChanges = source.match(/\r/gu)?.length ?? 0;
    let trailingWhitespaceLines = 0;
    let whitespaceOnlyLines = 0;
    let invisibleCharacters = 0;
    const next = normalizeNewlines(source)
      .split("\n")
      .map((line) => {
        invisibleCharacters += line.match(INVISIBLE_CHARACTER_PATTERN)?.length ?? 0;
        let cleaned = line.replace(INVISIBLE_CHARACTER_PATTERN, "");
        if (cleaned.trim().length === 0 && cleaned.length > 0) {
          whitespaceOnlyLines += 1;
          cleaned = "";
        } else if (/[ \t\u00A0]+$/u.test(cleaned)) {
          trailingWhitespaceLines += 1;
          cleaned = cleaned.replace(/[ \t\u00A0]+$/u, "");
        }
        return cleaned;
      });
    const joined = next.join("\n");
    return {
      text: joined,
      stats: { newlineChanges, trailingWhitespaceLines, whitespaceOnlyLines, invisibleCharacters, removedCharacters: source.length - joined.length }
    };
  });
}

export function stripLrcTimeline(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source) => {
    let timestamps = 0;
    let metadata = 0;
    const next = normalizeNewlines(source)
      .split("\n")
      .map((line) => {
        if (LRC_METADATA_PATTERN.test(line)) {
          metadata += 1;
          return "";
        }
        const prefix = line.match(LRC_TIMESTAMP_PREFIX_PATTERN)?.[0] ?? "";
        if (!prefix) return line;
        timestamps += prefix.match(/\[/gu)?.length ?? 1;
        return line.slice(prefix.length).replace(/^[ \t]+/u, "");
      });
    return { text: next.join("\n"), stats: { timestamps, metadata } };
  });
}

export function mergeSelectedLyricsLines(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  const scope = resolveLyricsTextScope(text, selection);
  if (!scope.hasSelection) {
    return {
      text,
      changed: false,
      selection: { start: clamp(selection.start, 0, text.length), end: clamp(selection.end, 0, text.length) },
      scope,
      stats: { mergedLines: 0 }
    };
  }
  return applyScopedTransform(text, selection, (source) => {
    const lines = normalizeNewlines(source).split("\n");
    if (lines.length < 2) return { text: source, stats: { mergedLines: 0 } };
    const groups: string[][] = [[]];
    for (const line of lines) {
      if (isSeparatorLine(line)) groups.push([LYRIC_SEPARATOR], []);
      else groups[groups.length - 1].push(line.trim());
    }
    return {
      text: groups.map((group) => group.filter(Boolean).join(" ")).filter(Boolean).join("\n"),
      stats: { mergedLines: Math.max(0, lines.length - 1), removedLines: Math.max(0, lines.length - 1) }
    };
  });
}

export function previewParagraphTags(text: string, selection: LyricsTextSelection) {
  const scope = resolveLyricsTextScope(text, selection);
  return normalizeNewlines(scope.text)
    .split("\n")
    .flatMap((line, index) => (PARAGRAPH_TAG_PATTERN.test(line) ? [{ line: scope.startLine + index, text: line.trim() }] : []));
}

export function removeParagraphTags(text: string, selection: LyricsTextSelection): LyricsScopedTransform {
  return applyScopedTransform(text, selection, (source, scope) => {
    const tags: Array<{ line: number; text: string }> = [];
    const next = normalizeNewlines(source)
      .split("\n")
      .filter((line, index) => {
        if (!PARAGRAPH_TAG_PATTERN.test(line)) return true;
        tags.push({ line: scope.startLine + index, text: line.trim() });
        return false;
      });
    return { text: next.join("\n"), stats: { removedLines: tags.length, tags } };
  });
}

export function cleanSynchronizedBlankRows(params: {
  lyrics: string;
  translationText: string;
  mode: LyricsBlankMode;
  lineRange?: { startLine: number; endLine: number };
}) {
  const originalLines = normalizeNewlines(params.lyrics).split("\n");
  const translationLines = normalizeNewlines(params.translationText).split("\n");
  const pairedCount = Math.min(originalLines.length, translationLines.length);
  const startIndex = clamp((params.lineRange?.startLine ?? 1) - 1, 0, pairedCount);
  const endIndex = clamp(params.lineRange?.endLine ?? pairedCount, startIndex, pairedCount);
  const isMutualBlank = (i: number) => i < pairedCount && isBlank(originalLines[i]) && isBlank(translationLines[i]);
  const removable = new Set<number>();

  if (params.mode === "trim") {
    let start = startIndex;
    let end = endIndex;
    while (start < end && isMutualBlank(start)) removable.add(start++);
    while (end > start && isMutualBlank(end - 1)) removable.add(--end);
  } else if (params.mode === "collapse") {
    let prev = false;
    for (let i = startIndex; i < endIndex; i += 1) {
      const blank = isMutualBlank(i);
      if (blank && prev) removable.add(i);
      prev = blank;
    }
  } else {
    for (let i = startIndex; i < endIndex; i += 1) if (isMutualBlank(i)) removable.add(i);
  }

  const filterRows = (lines: string[]) => lines.filter((_, index) => !removable.has(index));
  return {
    lyrics: filterRows(originalLines).join("\n"),
    translationText: filterRows(translationLines).join("\n"),
    removedRows: removable.size,
    changed: removable.size > 0
  };
}

export function swapLyricsColumns(snapshot: LyricsDocumentSnapshot): LyricsDocumentSnapshot {
  const lyricDocument = swapLyricDocumentColumns(snapshot.lyricDocument);
  const text = serializeLyricDocument(lyricDocument);
  return { lyricDocument, lyrics: text.source, translationText: text.translation, translationEnabled: true };
}

export function analyzeLyricsDocument(params: {
  lyrics: string;
  translationText: string;
  translationEnabled: boolean;
  longLineThreshold?: number;
}): LyricsDocumentAnalysis {
  const longLineThreshold = params.longLineThreshold ?? 80;
  const authoredLines = (text: string) =>
    editorLines(text)
      .map((line, index) => ({ text: line, line: index + 1 }))
      .filter((entry) => !isSeparatorLine(entry.text));
  const originalLines = authoredLines(params.lyrics);
  const translationLines = params.translationEnabled ? authoredLines(params.translationText) : [];
  const issues = [
    ...analyzeLyricsText(params.lyrics, "lyrics", longLineThreshold),
    ...(params.translationEnabled ? analyzeLyricsText(params.translationText, "translation", longLineThreshold) : [])
  ];
  const lineDifference = params.translationEnabled ? originalLines.length - translationLines.length : 0;
  return {
    originalLineCount: originalLines.length,
    translationLineCount: translationLines.length,
    lineDifference,
    firstUnpairedLine:
      lineDifference === 0
        ? null
        : (lineDifference > 0 ? originalLines : translationLines)[Math.min(originalLines.length, translationLines.length)]?.line ?? null,
    issues
  };
}

function analyzeLyricsText(text: string, editor: LyricsWorkbenchEditor, longLineThreshold: number) {
  const issues: LyricsIssue[] = [];
  let previous = "";
  editorLines(text).forEach((line, index) => {
    if (isSeparatorLine(line)) {
      previous = "";
      return;
    }
    const lineNumber = index + 1;
    const trimmed = line.trim();
    const excerpt = (v: string) => Array.from(v.trim()).slice(0, 48).join("");
    const length = Array.from(trimmed).length;
    if (length > longLineThreshold) {
      issues.push({ id: `${editor}-long-${lineNumber}`, kind: "long-line", editor, line: lineNumber, excerpt: excerpt(line), count: length });
    }
    if (trimmed && previous && trimmed === previous) {
      issues.push({ id: `${editor}-duplicate-${lineNumber}`, kind: "duplicate-line", editor, line: lineNumber, excerpt: excerpt(line), count: 1 });
    }
    const invisibleCount = line.match(INVISIBLE_CHARACTER_PATTERN)?.length ?? 0;
    if (invisibleCount > 0) {
      issues.push({
        id: `${editor}-invisible-${lineNumber}`,
        kind: "invisible-character",
        editor,
        line: lineNumber,
        excerpt: excerpt(line.replace(INVISIBLE_CHARACTER_PATTERN, "·")),
        count: invisibleCount
      });
    }
    previous = trimmed;
  });
  return issues;
}

export function getLyricsLineSelection(text: string, line: number): LyricsTextSelection {
  const normalizedLine = Math.max(1, line);
  let currentLine = 1;
  let start = 0;
  while (currentLine < normalizedLine) {
    const nextBreak = text.indexOf("\n", start);
    if (nextBreak === -1) return { start: text.length, end: text.length };
    start = nextBreak + 1;
    currentLine += 1;
  }
  const endBreak = text.indexOf("\n", start);
  return { start, end: endBreak === -1 ? text.length : endBreak };
}

export const createLyricsOperationHistory = (): LyricsOperationHistory => ({ past: [], future: [] });

export const recordLyricsOperation = (history: LyricsOperationHistory, entry: LyricsHistoryEntry): LyricsOperationHistory => ({
  past: [...history.past, entry].slice(-HISTORY_LIMIT),
  future: []
});

export function undoLyricsOperation(history: LyricsOperationHistory) {
  const entry = history.past.at(-1);
  if (!entry) return { history, entry: null, snapshot: null, selection: null };
  return {
    history: { past: history.past.slice(0, -1), future: [entry, ...history.future].slice(0, HISTORY_LIMIT) },
    entry,
    snapshot: entry.before,
    selection: entry.beforeSelection
  };
}

export function redoLyricsOperation(history: LyricsOperationHistory) {
  const entry = history.future[0];
  if (!entry) return { history, entry: null, snapshot: null, selection: null };
  return {
    history: { past: [...history.past, entry].slice(-HISTORY_LIMIT), future: history.future.slice(1) },
    entry,
    snapshot: entry.after,
    selection: entry.afterSelection
  };
}

export function snapshotsEqual(left: LyricsDocumentSnapshot, right: LyricsDocumentSnapshot) {
  return (
    left.lyrics === right.lyrics &&
    left.translationText === right.translationText &&
    left.translationEnabled === right.translationEnabled &&
    left.lyricDocument.id === right.lyricDocument.id &&
    left.lyricDocument.revision === right.lyricDocument.revision
  );
}

// ============================================================================
// 4. Alternating Lyric Split & Language Detection
// ============================================================================

export type SplitAlternatingLyricsResult = { lyrics: string; translationText: string };
type LatinLocale = Extract<Locale, "en" | "fr" | "es">;

const latinLanguageMarkers: Record<LatinLocale, Set<string>> = {
  en: new Set("a am and are be but for from have i if in is it know love me my now of on that the this to we with you your".split(" ")),
  fr: new Set("au aux avec ce ces cette comme dans de des du elle en encore est et je la le les ma mais mes mon ne nous pas plus pour que qui soir sur ta tes toi ton tout tu un une vous".split(" ")),
  es: new Set("al amor como con de del el ella en esta este esto la las los mi mis no noche para pero por que si sin su sus te todo tu tus un una yo y".split(" "))
};

export function splitAlternatingLyrics(text: string, translationLocale: Locale = "zh"): SplitAlternatingLyricsResult {
  const lyricLines: string[] = [];
  const translationLines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "<separator />") {
      lyricLines.push(line);
      translationLines.push(line);
    } else if (isTranslationLine(line, translationLocale)) {
      translationLines.push(line);
    } else {
      lyricLines.push(line);
    }
  }
  return { lyrics: lyricLines.join("\n"), translationText: translationLines.join("\n") };
}

export const formatChineseTranslation = (text: string) => text.replace(/[\uFF0C,]/g, " ").replace(/[\u3002.]/g, "\n");

export function isTranslationLine(line: string, translationLocale: Locale) {
  if (translationLocale === "zh" || translationLocale === "zh-TW") return isChineseTranslationLine(line);
  if (translationLocale === "ja") return isJapaneseTranslationLine(line);
  if (translationLocale === "en" || translationLocale === "fr" || translationLocale === "es") {
    return isLatinTranslationLine(line, translationLocale);
  }
  return false;
}

export function isChineseTranslationLine(line: string) {
  const trimmed = line.trim();
  return (
    Boolean(trimmed) &&
    /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u.test(trimmed) &&
    !/[\u3040-\u30FF\u31F0-\u31FF\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/u.test(trimmed)
  );
}

export function isJapaneseTranslationLine(line: string) {
  const trimmed = line.trim();
  return (
    Boolean(trimmed) &&
    /[\u3040-\u30FF\u31F0-\u31FF]/u.test(trimmed) &&
    !/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/u.test(trimmed)
  );
}

function isLatinTranslationLine(line: string, translationLocale: LatinLocale) {
  const trimmed = line.trim();
  if (!trimmed || /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\u31F0-\u31FF\uAC00-\uD7AF]/u.test(trimmed)) {
    return false;
  }
  const tokens = trimmed.toLocaleLowerCase("en-US").match(/[a-zà-öø-ÿ]+(?:['’][a-zà-öø-ÿ]+)?/g);
  if (!tokens?.length) return false;
  const scores: Record<LatinLocale, number> = {
    en: scoreLatinLine(tokens, "en", trimmed),
    fr: scoreLatinLine(tokens, "fr", trimmed),
    es: scoreLatinLine(tokens, "es", trimmed)
  };
  const targetScore = scores[translationLocale];
  const strongestOtherScore = Math.max(
    ...(Object.keys(scores) as LatinLocale[]).filter((l) => l !== translationLocale).map((l) => scores[l])
  );
  return targetScore >= 2 && targetScore > strongestOtherScore;
}

function scoreLatinLine(tokens: string[], locale: LatinLocale, rawLine: string) {
  const markerScore = tokens.reduce((score, token) => score + (latinLanguageMarkers[locale].has(token) ? 1 : 0), 0);
  if (locale === "fr") {
    return markerScore + (/[àâæçéèêëîïôœùûüÿ]/i.test(rawLine) ? 2 : 0) + (/\b[cdjlmnst]['’]/i.test(rawLine) ? 2 : 0);
  }
  if (locale === "es") return markerScore + (/[áéíóúüñ¿¡]/i.test(rawLine) ? 2 : 0);
  return markerScore + (tokens.every((token) => /^[a-z]+(?:['’][a-z]+)?$/i.test(token)) ? 1 : 0);
}
