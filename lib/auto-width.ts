export const AUTO_WIDTH_MIN = 720;
export const AUTO_WIDTH_MAX = 1440;
export const AUTO_WIDTH_STEP = 20;
export const AUTO_WIDTH_COARSE_STEP = 80;
export const AUTO_WIDTH_REFINE_RADIUS = 60;
export const AUTO_WIDTH_DEBOUNCE_MS = 300;
export const AUTO_WIDTH_SETTLE_TOLERANCE = 5;
export const AUTO_WIDTH_TARGET_FILL = 0.625;

export type AutoWidthLineKind = "lyric" | "translation";

export type AutoWidthLineMetrics = {
  key: string;
  kind: AutoWidthLineKind;
  logicalUnitCount: number;
  visualLineCount: number;
  lastLineUnitCount: number;
  lastLineFill: number;
  maxLineFill: number;
  averageLineFill: number;
  severeOrphan: boolean;
  horizontalOverflow: boolean;
};

export type AutoWidthCandidateMetrics = {
  canvasWidth: number;
  lines: AutoWidthLineMetrics[];
};

export type AutoWidthDecision = {
  width: number;
  score: number;
  confidence: "high" | "low";
  reason: "optimized" | "insufficient-samples" | "extreme-distribution" | "measurement-failed";
};

export function isAutoWidthMeasurementEnabled(state: {
  style: {
    autoWidth: boolean;
    layoutMode?: "portrait" | "landscape";
    ratio: string;
    contentMode: string;
  };
}) {
  return (
    state.style.autoWidth === true &&
    (state.style.layoutMode ?? "portrait") === "portrait" &&
    state.style.ratio === "custom" &&
    state.style.contentMode === "lyrics"
  );
}

export function getAutoWidthCandidates() {
  const candidates: number[] = [];
  for (let width = AUTO_WIDTH_MIN; width <= AUTO_WIDTH_MAX; width += AUTO_WIDTH_STEP) {
    candidates.push(width);
  }
  return candidates;
}

export function getCoarseAutoWidthCandidates() {
  const candidates: number[] = [];
  for (let width = AUTO_WIDTH_MIN; width <= AUTO_WIDTH_MAX; width += AUTO_WIDTH_COARSE_STEP) {
    candidates.push(width);
  }
  if (candidates[candidates.length - 1] !== AUTO_WIDTH_MAX) {
    candidates.push(AUTO_WIDTH_MAX);
  }
  return candidates;
}

export function getRefinementAutoWidthCandidates(centerWidth: number) {
  const coarseSet = new Set(getCoarseAutoWidthCandidates());
  const minWidth = Math.max(AUTO_WIDTH_MIN, centerWidth - AUTO_WIDTH_REFINE_RADIUS);
  const maxWidth = Math.min(AUTO_WIDTH_MAX, centerWidth + AUTO_WIDTH_REFINE_RADIUS);
  const candidates: number[] = [];
  for (let width = minWidth; width <= maxWidth; width += AUTO_WIDTH_STEP) {
    if (!coarseSet.has(width)) {
      candidates.push(width);
    }
  }
  return candidates;
}

/**
 * Chooses a width from a complete measurement grid. Incomplete or statistically
 * unstable samples deliberately retain the nearest current width instead of
 * producing a visually surprising low-confidence adjustment.
 */
export function chooseAutoWidth(
  candidates: AutoWidthCandidateMetrics[],
  fallbackWidthHint: number
): AutoWidthDecision {
  const fallbackWidth = nearestCandidateWidth(fallbackWidthHint, candidates);
  const fallback = candidates.find((candidate) => candidate.canvasWidth === fallbackWidth);
  if (!fallback || candidates.length === 0 || !haveCompleteLineSets(candidates, fallback)) {
    return {
      width: fallbackWidth,
      score: Number.POSITIVE_INFINITY,
      confidence: "low",
      reason: "measurement-failed"
    };
  }

  const lyricLines = fallback.lines.filter((line) => line.kind === "lyric" && line.logicalUnitCount > 0);
  if (lyricLines.length < 3) {
    return {
      width: fallbackWidth,
      score: scoreCandidate(fallback, new Set(lyricLines.map((line) => line.key)), new Set()),
      confidence: "low",
      reason: "insufficient-samples"
    };
  }

  const lyricCore = selectCoreLineKeys(lyricLines);
  const translationCore = selectCoreLineKeys(
    fallback.lines.filter((line) => line.kind === "translation" && line.logicalUnitCount > 0)
  );
  if (hasExtremeCoreDistribution(lyricLines, lyricCore)) {
    return {
      width: fallbackWidth,
      score: scoreCandidate(fallback, lyricCore, translationCore),
      confidence: "low",
      reason: "extreme-distribution"
    };
  }

  const scored = candidates
    .map((candidate) => ({
      candidate,
      score: scoreCandidate(candidate, lyricCore, translationCore)
    }))
    .sort((left, right) => left.score - right.score || left.candidate.canvasWidth - right.candidate.canvasWidth);
  const best = scored[0];

  return {
    width: best?.candidate.canvasWidth ?? fallbackWidth,
    score: best?.score ?? Number.POSITIVE_INFINITY,
    confidence: "high",
    reason: "optimized"
  };
}

export function selectCoreLineKeys(lines: AutoWidthLineMetrics[]) {
  const useful = lines.filter((line) => line.logicalUnitCount > 0);
  if (useful.length <= 3) {
    return new Set(useful.map((line) => line.key));
  }

  // Score representative lines around the median so one unusually short or
  // long lyric cannot dominate the width chosen for the whole document.
  const lengths = useful.map((line) => line.logicalUnitCount).sort((left, right) => left - right);
  const center = median(lengths);
  const lower = Math.max(3, center * 0.45);
  const upper = Math.max(center + 2, center * 1.8);
  let core = useful.filter((line) => line.logicalUnitCount >= lower && line.logicalUnitCount <= upper);
  if (core.length < 3) {
    core = [...useful]
      .sort((left, right) =>
        Math.abs(left.logicalUnitCount - center) - Math.abs(right.logicalUnitCount - center)
      )
      .slice(0, 3);
  }
  return new Set(core.map((line) => line.key));
}

export function scoreCandidate(
  candidate: AutoWidthCandidateMetrics,
  lyricCore: ReadonlySet<string>,
  translationCore: ReadonlySet<string>
) {
  // Overflow and severe orphans dominate the aesthetic fill/wrap penalties;
  // a compact candidate must never win by clipping readable content.
  let score = 0;
  const lyricCoreFills: number[] = [];
  const translationCoreFills: number[] = [];
  let lyricCoreExtraLines = 0;
  let translationCoreExtraLines = 0;

  for (const line of candidate.lines) {
    const isTranslation = line.kind === "translation";
    const isCore = (isTranslation ? translationCore : lyricCore).has(line.key);
    const kindWeight = isTranslation ? 0.6 : 1;
    const extraLines = Math.max(0, line.visualLineCount - 1);

    if (line.horizontalOverflow) score += 100_000;
    if (line.severeOrphan) {
      score += isCore ? (isTranslation ? 9_000 : 14_000) : (isTranslation ? 350 : 700);
    }
    if (isCore) {
      (isTranslation ? translationCoreFills : lyricCoreFills).push(line.maxLineFill);
      if (isTranslation) {
        translationCoreExtraLines += extraLines;
      } else {
        lyricCoreExtraLines += extraLines;
      }
      if (line.averageLineFill < 0.38) score += (0.38 - line.averageLineFill) * 160 * kindWeight;
    }
  }

  score += fillPenalty(lyricCoreFills, 1);
  score += fillPenalty(translationCoreFills, 0.6);
  score += normalizedWrapPenalty(lyricCoreExtraLines, lyricCoreFills.length, 1);
  score += normalizedWrapPenalty(translationCoreExtraLines, translationCoreFills.length, 0.6);

  return score;
}

function hasExtremeCoreDistribution(lines: AutoWidthLineMetrics[], coreKeys: ReadonlySet<string>) {
  const lengths = lines
    .filter((line) => coreKeys.has(line.key))
    .map((line) => line.logicalUnitCount)
    .sort((left, right) => left - right);
  if (lengths.length < 3) return true;
  return lengths[lengths.length - 1] / Math.max(1, lengths[0]) > 3.2;
}

function fillPenalty(fills: number[], weight: number) {
  if (fills.length === 0) return 0;
  const fill = median(fills);
  return Math.pow(fill - AUTO_WIDTH_TARGET_FILL, 2) * 5_000 * weight;
}

function normalizedWrapPenalty(extraLines: number, coreLineCount: number, weight: number) {
  if (coreLineCount === 0) return 0;
  return (extraLines / coreLineCount) * 24 * weight;
}

function haveCompleteLineSets(candidates: AutoWidthCandidateMetrics[], fallback: AutoWidthCandidateMetrics) {
  const expectedWidthSet = new Set(getAutoWidthCandidates());
  const coarseWidths = getCoarseAutoWidthCandidates();
  const actualWidths = [...new Set(candidates.map((candidate) => candidate.canvasWidth))]
    .sort((left, right) => left - right);
  const actualWidthSet = new Set(actualWidths);
  if (
    actualWidths.length !== candidates.length ||
    actualWidths.some((width) => !expectedWidthSet.has(width)) ||
    coarseWidths.some((width) => !actualWidthSet.has(width))
  ) {
    return false;
  }

  const expected = [...new Set(fallback.lines.map((line) => line.key))].sort();
  if (expected.length === 0 || expected.length !== fallback.lines.length) return false;
  return candidates.every((candidate) => {
    const actual = [...new Set(candidate.lines.map((line) => line.key))].sort();
    return actual.length === candidate.lines.length &&
      actual.length === expected.length &&
      actual.every((key, index) => key === expected[index]);
  });
}

function nearestCandidateWidth(currentWidth: number, candidates: AutoWidthCandidateMetrics[]) {
  const widths = candidates.length > 0
    ? candidates.map((candidate) => candidate.canvasWidth)
    : getAutoWidthCandidates();
  return widths.reduce((nearest, width) =>
    Math.abs(width - currentWidth) < Math.abs(nearest - currentWidth) ? width : nearest
  );
}

function median(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

type TextUnit = {
  start: number;
  end: number;
  kind: "cjk" | "word";
  text: string;
};

type RectFragment = {
  top: number;
  left: number;
  right: number;
};

type UnitSpanFragment = RectFragment & {
  firstUnit: number;
  lastUnit: number;
};

type AutoWidthMeasurementTarget = {
  canvasWidth: number;
  contentWidth: number;
};

export function measureAutoWidthCandidates(host: HTMLElement): AutoWidthCandidateMetrics[] {
  const candidate = host.querySelector<HTMLElement>("[data-auto-width-candidate]");
  const targets = readMeasurementTargets(host);
  if (!candidate || targets.length === 0) return [];

  const lineElements = Array.from(candidate.querySelectorAll<HTMLElement>("[data-auto-width-line]"));
  const unitCache = new Map<string, TextUnit[]>();
  const lineEntries = lineElements.map((line) => {
    const textNode = findTextNode(line);
    const text = textNode?.data ?? line.textContent ?? "";
    let units = unitCache.get(text);
    if (!units) {
      units = segmentTextUnits(text);
      unitCache.set(text, units);
    }
    return { line, units };
  });

  const measureTarget = ({ canvasWidth, contentWidth }: AutoWidthMeasurementTarget): AutoWidthCandidateMetrics => {
    // Reusing this one lyric tree removes 36 complete React subtrees. The first
    // geometry read below synchronously lays out only this candidate width.
    candidate.dataset.autoWidthCandidate = String(canvasWidth);
    candidate.style.width = `${contentWidth}px`;

    return {
      canvasWidth,
      lines: lineEntries
        .map(({ line, units }) => measureAutoWidthLine(line, units))
        .filter((line): line is AutoWidthLineMetrics => line !== null)
    };
  };

  const targetByWidth = new Map(targets.map((target) => [target.canvasWidth, target]));
  const coarseWidths = getCoarseAutoWidthCandidates();
  const hasFullCoarseGrid = coarseWidths.every((width) => targetByWidth.has(width));
  if (!hasFullCoarseGrid) {
    return targets.map(measureTarget);
  }

  // Stage 1: measure coarse 80px grid (10 forced layouts instead of 37).
  const coarseResults = coarseWidths.map((width) => measureTarget(targetByWidth.get(width)!));
  const midpointWidth = coarseWidths[Math.floor(coarseWidths.length / 2)] ?? AUTO_WIDTH_MIN;
  const coarseDecision = chooseAutoWidth(coarseResults, midpointWidth);
  if (coarseDecision.reason !== "optimized") {
    return coarseResults;
  }

  // Stage 2: refine around the best coarse width at 20px step (~6 extra layouts).
  const refinementTargets = getRefinementAutoWidthCandidates(coarseDecision.width)
    .map((width) => targetByWidth.get(width))
    .filter((target): target is AutoWidthMeasurementTarget => target !== undefined);

  return [...coarseResults, ...refinementTargets.map(measureTarget)]
    .sort((left, right) => left.canvasWidth - right.canvasWidth);
}

/**
 * Recursively measures contiguous unit spans. Spans that fit on one visual row
 * are resolved by one Range query, while only spans crossing a wrap are split.
 * This preserves the legacy per-unit geometry exactly without querying every
 * grapheme/word separately.
 */
export function measureAutoWidthLine(
  element: HTMLElement,
  presegmentedUnits?: TextUnit[]
): AutoWidthLineMetrics | null {
  const kind = element.dataset.autoWidthLine as AutoWidthLineKind | undefined;
  const index = element.dataset.autoWidthLineIndex;
  const textNode = findTextNode(element);
  const text = textNode?.data ?? element.textContent ?? "";
  if (!kind || index === undefined || !textNode || !text.trim()) {
    return null;
  }

  const units = presegmentedUnits ?? segmentTextUnits(text);
  if (units.length === 0) return null;
  const fragments = measureUnitSpans(textNode, units);
  if (fragments.length === 0) return null;

  const visualLines = groupVisualLines(fragments);
  const availableWidth = Math.max(1, element.clientWidth);
  const fills = visualLines.map((line) => Math.min(1.5, (line.right - line.left) / availableWidth));
  const lastLine = visualLines[visualLines.length - 1];
  const lastLineFill = fills[fills.length - 1] ?? 0;
  const lastUnits = Array.from(lastLine.unitIndexes)
    .sort((left, right) => left - right)
    .map((unitIndex) => units[unitIndex]);
  const cjkCount = lastUnits.filter((unit) => unit.kind === "cjk").length;
  const wordUnits = lastUnits.filter((unit) => unit.kind === "word");
  const wordCharacterCount = wordUnits.reduce((total, unit) => total + unit.text.replace(/[^\p{L}\p{N}]/gu, "").length, 0);
  const severeOrphan = visualLines.length > 1 && lastLineFill <= 0.3 && (
    (cjkCount > 0 && lastUnits.length <= 2) ||
    (cjkCount === 0 && wordUnits.length > 0 && wordUnits.length <= 2 && wordCharacterCount <= 14)
  );
  const bounds = element.getBoundingClientRect();
  const horizontalOverflow = element.scrollWidth > element.clientWidth + 4 ||
    visualLines.some((line) => line.left < bounds.left - 4 || line.right > bounds.right + 4);

  return {
    key: `${kind}:${index}`,
    kind,
    logicalUnitCount: units.length,
    visualLineCount: visualLines.length,
    lastLineUnitCount: lastUnits.length,
    lastLineFill,
    maxLineFill: Math.max(...fills),
    averageLineFill: fills.reduce((total, fill) => total + fill, 0) / fills.length,
    severeOrphan,
    horizontalOverflow
  };
}

function readMeasurementTargets(host: HTMLElement): AutoWidthMeasurementTarget[] {
  const serialized = host.dataset.autoWidthMeasurementGrid;
  if (!serialized) return [];
  try {
    const parsed = JSON.parse(serialized) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((target): target is AutoWidthMeasurementTarget => {
        if (!target || typeof target !== "object") return false;
        const candidate = target as Partial<AutoWidthMeasurementTarget>;
        return Number.isFinite(candidate.canvasWidth) &&
          Number.isFinite(candidate.contentWidth) &&
          Number(candidate.contentWidth) > 0;
      })
      .map(({ canvasWidth, contentWidth }) => ({
        canvasWidth: Number(canvasWidth),
        contentWidth: Number(contentWidth)
      }))
      .sort((left, right) => left.canvasWidth - right.canvasWidth);
  } catch {
    return [];
  }
}

function findTextNode(element: HTMLElement) {
  return Array.from(element.childNodes).find((node): node is Text => node.nodeType === Node.TEXT_NODE);
}

function measureUnitSpans(textNode: Text, units: TextUnit[]) {
  const range = document.createRange();
  const fragments: UnitSpanFragment[] = [];

  const measureSpan = (firstUnit: number, lastUnit: number) => {
    range.setStart(textNode, units[firstUnit].start);
    range.setEnd(textNode, units[lastUnit].end);
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map(({ top, left, right }) => ({ top, left, right }));
    if (rects.length === 0) return;

    if (firstUnit === lastUnit || countVisualRows(rects) === 1) {
      fragments.push(...rects.map((rect) => ({ ...rect, firstUnit, lastUnit })));
      return;
    }

    const middle = Math.floor((firstUnit + lastUnit) / 2);
    measureSpan(firstUnit, middle);
    measureSpan(middle + 1, lastUnit);
  };

  measureSpan(0, units.length - 1);
  range.detach();
  return fragments;
}

function countVisualRows(fragments: RectFragment[]) {
  const tops: number[] = [];
  for (const fragment of fragments) {
    if (!tops.some((top) => Math.abs(top - fragment.top) <= 2)) {
      tops.push(fragment.top);
    }
  }
  return tops.length;
}

export function segmentTextUnits(text: string): TextUnit[] {
  const graphemes = getGraphemes(text);
  const units: TextUnit[] = [];
  let pendingWord: TextUnit | null = null;

  const flushWord = () => {
    if (pendingWord) units.push(pendingWord);
    pendingWord = null;
  };

  for (const grapheme of graphemes) {
    if (isCjk(grapheme.segment)) {
      flushWord();
      units.push({
        start: grapheme.index,
        end: grapheme.index + grapheme.segment.length,
        kind: "cjk",
        text: grapheme.segment
      });
      continue;
    }
    if (isWordCharacter(grapheme.segment)) {
      if (!pendingWord) {
        pendingWord = {
          start: grapheme.index,
          end: grapheme.index + grapheme.segment.length,
          kind: "word",
          text: grapheme.segment
        };
      } else {
        pendingWord.end = grapheme.index + grapheme.segment.length;
        pendingWord.text += grapheme.segment;
      }
      continue;
    }
    if (isWordJoiner(grapheme.segment) && pendingWord) {
      pendingWord.end = grapheme.index + grapheme.segment.length;
      pendingWord.text += grapheme.segment;
      continue;
    }
    flushWord();
    // Punctuation belongs to the preceding unit for orphan detection; whitespace
    // remains only a browser wrap opportunity and is not scored as content.
    if (!/^\s+$/u.test(grapheme.segment) && units.length > 0) {
      const previous = units[units.length - 1];
      previous.end = grapheme.index + grapheme.segment.length;
      previous.text += grapheme.segment;
    }
  }
  flushWord();
  return units;
}

function getGraphemes(text: string) {
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), ({ segment, index }) => ({ segment, index }));
  }

  const graphemes: Array<{ segment: string; index: number }> = [];
  let index = 0;
  for (const segment of Array.from(text)) {
    graphemes.push({ segment, index });
    index += segment.length;
  }
  return graphemes;
}

function groupVisualLines(fragments: UnitSpanFragment[]) {
  const lines: Array<RectFragment & { unitIndexes: Set<number> }> = [];
  // Subpixel font rendering can shift rect tops slightly within one visual row.
  for (const fragment of [...fragments].sort((left, right) => left.top - right.top || left.left - right.left)) {
    const line = lines.find((candidate) => Math.abs(candidate.top - fragment.top) <= 2);
    if (line) {
      line.left = Math.min(line.left, fragment.left);
      line.right = Math.max(line.right, fragment.right);
      addUnitSpan(line.unitIndexes, fragment.firstUnit, fragment.lastUnit);
    } else {
      const unitIndexes = new Set<number>();
      addUnitSpan(unitIndexes, fragment.firstUnit, fragment.lastUnit);
      lines.push({ top: fragment.top, left: fragment.left, right: fragment.right, unitIndexes });
    }
  }
  return lines;
}

function addUnitSpan(unitIndexes: Set<number>, firstUnit: number, lastUnit: number) {
  for (let index = firstUnit; index <= lastUnit; index += 1) {
    unitIndexes.add(index);
  }
}

function isCjk(value: string) {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value);
}

function isWordCharacter(value: string) {
  return /[\p{L}\p{N}]/u.test(value);
}

function isWordJoiner(value: string) {
  return /^[’'\-‐‑]$/u.test(value);
}
