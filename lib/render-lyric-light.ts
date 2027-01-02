import { shadeLyrics } from "@/lib/lyric-light";

const TEXT_GROUPS = "[data-card-lyrics], [data-card-song-info], [data-card-credits]";
const MAX_BACKGROUND_FIELD_CACHE = 6;

const backgroundFieldCache = new Map<string, HTMLCanvasElement>();

export function clearBackgroundFieldCache() {
  backgroundFieldCache.clear();
}

/**
 * Finds character wrap offsets using binary search per visual line (O(lines * log(chars)))
 * instead of scanning every character linearly with getBoundingClientRect.
 */
export function findWrappedLineBreaks(
  codeUnitOffsets: number[],
  measureCenterY: (startOffset: number, endOffset: number) => number,
  threshold: number
): number[] {
  const count = codeUnitOffsets.length - 1;
  if (count <= 1) return [];

  const breaks: number[] = [];
  let lineStartIdx = 0;

  while (lineStartIdx < count) {
    const lineY = measureCenterY(codeUnitOffsets[lineStartIdx], codeUnitOffsets[lineStartIdx + 1]);
    // Check if the final character is already on the same visual line.
    const lastY = measureCenterY(codeUnitOffsets[count - 1], codeUnitOffsets[count]);
    if (Math.abs(lastY - lineY) <= threshold) {
      break;
    }

    let lo = lineStartIdx + 1;
    let hi = count - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const midY = measureCenterY(codeUnitOffsets[mid], codeUnitOffsets[mid + 1]);
      if (Math.abs(midY - lineY) > threshold) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }

    breaks.push(codeUnitOffsets[lo]);
    lineStartIdx = lo;
  }

  return breaks;
}

function getCodeUnitOffsets(text: string): number[] {
  const offsets: number[] = [0];
  let offset = 0;
  for (const character of text) {
    offset += character.length;
    offsets.push(offset);
  }
  return offsets;
}

function opacityWithin(element: Element, group: HTMLElement) {
  let opacity = 1;
  for (let current: Element | null = element; current; current = current.parentElement) {
    opacity *= Number(getComputedStyle(current).opacity);
    if (current === group) break;
  }
  return opacity;
}

// A single authored line may wrap. Keep each visual run intact for shaping and kerning.
function drawLine(contexts: CanvasRenderingContext2D[], text: Text, group: HTMLElement, box: DOMRect) {
  const line = text.parentElement!;
  if (!text.data.trim()) return;
  const css = getComputedStyle(line);
  for (const ctx of contexts) {
    ctx.save();
    ctx.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    ctx.fillStyle = css.color;
    ctx.direction = css.direction === "rtl" ? "rtl" : "ltr";
    ctx.textAlign = "left";
    ctx.globalAlpha = opacityWithin(line, group);
    for (let parent: HTMLElement | null = line; parent && parent.tagName !== "ARTICLE"; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflow !== "hidden") continue;
      const clip = parent.getBoundingClientRect();
      ctx.beginPath();
      ctx.rect(clip.left - box.left, clip.top - box.top, clip.width, clip.height);
      ctx.clip();
    }
  }
  const range = document.createRange();
  let start = 0;
  const drawThrough = (end: number) => {
    range.setStart(text, start);
    range.setEnd(text, end);
    const rect = range.getBoundingClientRect();
    let run = range.toString();
    const metrics = contexts[0].measureText(run);
    const baseline = rect.top + (rect.height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
    if (css.textOverflow === "ellipsis" && line.scrollWidth > line.clientWidth) {
      const chars = Array.from(run);
      let lo = 0;
      let hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (contexts[0].measureText(chars.slice(0, mid).join("") + "…").width <= line.clientWidth) lo = mid;
        else hi = mid - 1;
      }
      run = chars.slice(0, lo).join("") + "…";
    }
    for (const ctx of contexts) ctx.fillText(run, rect.left - box.left, baseline - box.top);
    start = end;
  };
  range.selectNodeContents(text);
  if (range.getClientRects().length > 1) {
    const threshold = parseFloat(css.fontSize) / 2;
    const offsets = getCodeUnitOffsets(text.data);
    const breaks = findWrappedLineBreaks(
      offsets,
      (startOffset, endOffset) => {
        range.setStart(text, startOffset);
        range.setEnd(text, endOffset);
        const rect = range.getBoundingClientRect();
        return rect.top + rect.height / 2;
      },
      threshold
    );
    for (const breakOffset of breaks) {
      drawThrough(breakOffset);
    }
  }
  drawThrough(text.length);
  for (const ctx of contexts) ctx.restore();
}

function makeMask(card: HTMLElement, pixelRatio: number) {
  const canvas = document.createElement("canvas");
  canvas.width = card.offsetWidth * pixelRatio;
  canvas.height = card.offsetHeight * pixelRatio;
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  ctx.scale(pixelRatio, pixelRatio);
  return ctx;
}

function drawMasks(card: HTMLElement, contexts: CanvasRenderingContext2D[]) {
  // An unscaled copy keeps native text layout independent of preview transforms.
  const shell = card.cloneNode(true) as HTMLElement;
  shell.removeAttribute("data-light-capture");
  shell.querySelectorAll("[data-lyric-light], [data-palette-field], [data-solid-background]").forEach((node) => node.remove());
  Object.assign(shell.style, { position: "fixed", visibility: "hidden", top: "0", left: "0" });
  document.body.append(shell);
  try {
    const box = shell.getBoundingClientRect();
    for (const group of shell.querySelectorAll<HTMLElement>(TEXT_GROUPS)) {
      const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        drawLine(contexts, node as Text, group, box);
      }
      for (const svg of group.querySelectorAll("svg")) {
        const path = svg.querySelector("path");
        if (!path) continue;
        const rect = svg.getBoundingClientRect();
        const shape = new Path2D(path.getAttribute("d")!);
        for (const ctx of contexts) {
          ctx.save();
          ctx.translate(rect.left - box.left, rect.top - box.top);
          ctx.scale(rect.width / svg.viewBox.baseVal.width, rect.height / svg.viewBox.baseVal.height);
          ctx.globalAlpha = opacityWithin(path, group);
          ctx.fillStyle = getComputedStyle(path).fill;
          ctx.fill(shape, "evenodd");
          ctx.restore();
        }
      }
    }
  } finally {
    shell.remove();
  }
  for (const ctx of contexts) ctx.restore();
}

function renderSolidBackgroundToCanvas(
  background: HTMLElement,
  fieldWidth: number,
  fieldHeight: number
): { key: string; render: (ctx: CanvasRenderingContext2D) => void } {
  const fill = background.style.backgroundColor || getComputedStyle(background).backgroundColor || "#111216";
  return {
    key: `solid|${fill}|${fieldWidth}x${fieldHeight}`,
    render: (ctx) => {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, fieldWidth, fieldHeight);
    }
  };
}

function renderPaletteBackgroundToCanvas(
  background: HTMLElement,
  fieldWidth: number,
  fieldHeight: number
): { key: string; render: (ctx: CanvasRenderingContext2D) => void } {
  const svg = background.querySelector("svg");
  if (!svg) {
    return renderSolidBackgroundToCanvas(background, fieldWidth, fieldHeight);
  }

  const viewBoxParts = (svg.getAttribute("viewBox") ?? "").trim().split(/\s+/).map(Number);
  const viewWidth = Number.isFinite(viewBoxParts[2]) && viewBoxParts[2] > 0 ? viewBoxParts[2] : fieldWidth;
  const viewHeight = Number.isFinite(viewBoxParts[3]) && viewBoxParts[3] > 0 ? viewBoxParts[3] : fieldHeight;

  const baseRect = svg.querySelector<SVGRectElement>(":scope > rect");
  const baseColor = baseRect?.getAttribute("fill") ?? "#111216";
  const blurNode = svg.querySelector("feGaussianBlur");
  const stdDeviation = Number.parseFloat(blurNode?.getAttribute("stdDeviation") ?? "0") || 0;
  const cellRects = Array.from(svg.querySelectorAll<SVGRectElement>("g rect"));

  const topology = background.dataset.paletteField ?? "";
  const fieldSeed = background.dataset.paletteFieldSeed ?? "";
  const layoutSeed = background.dataset.gradientLayoutSeed ?? "";
  const firstFill = cellRects[0]?.getAttribute("fill") ?? "";
  const midFill = cellRects[Math.floor(cellRects.length / 2)]?.getAttribute("fill") ?? "";
  const lastFill = cellRects[cellRects.length - 1]?.getAttribute("fill") ?? "";
  const key = `palette|${topology}|${fieldSeed}|${layoutSeed}|${baseColor}|${firstFill}|${midFill}|${lastFill}|${cellRects.length}|${fieldWidth}x${fieldHeight}`;

  return {
    key,
    render: (ctx) => {
      const scaleX = fieldWidth / viewWidth;
      const scaleY = fieldHeight / viewHeight;
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, fieldWidth, fieldHeight);

      ctx.save();
      const blurPx = stdDeviation * ((scaleX + scaleY) * 0.5);
      ctx.filter = blurPx > 0 ? `blur(${blurPx}px)` : "none";
      for (let index = 0; index < cellRects.length; index += 1) {
        const cell = cellRects[index];
        const x = Number.parseFloat(cell.getAttribute("x") ?? "0") * scaleX;
        const y = Number.parseFloat(cell.getAttribute("y") ?? "0") * scaleY;
        const w = Number.parseFloat(cell.getAttribute("width") ?? "0") * scaleX;
        const h = Number.parseFloat(cell.getAttribute("height") ?? "0") * scaleY;
        ctx.fillStyle = cell.getAttribute("fill") ?? baseColor;
        ctx.fillRect(x, y, w, h);
      }
      ctx.restore();
    }
  };
}

function getCachedBackgroundField(background: HTMLElement, width: number, height: number): HTMLCanvasElement {
  const fieldWidth = Math.max(1, Math.round(width * 0.5));
  const fieldHeight = Math.max(1, Math.round(height * 0.5));
  const descriptor = background.hasAttribute("data-palette-field")
    ? renderPaletteBackgroundToCanvas(background, fieldWidth, fieldHeight)
    : renderSolidBackgroundToCanvas(background, fieldWidth, fieldHeight);

  let cached = backgroundFieldCache.get(descriptor.key);
  if (cached) {
    // Refresh LRU order.
    backgroundFieldCache.delete(descriptor.key);
    backgroundFieldCache.set(descriptor.key, cached);
  } else {
    cached = document.createElement("canvas");
    cached.width = fieldWidth;
    cached.height = fieldHeight;
    const cachedCtx = cached.getContext("2d")!;
    descriptor.render(cachedCtx);
    if (backgroundFieldCache.size >= MAX_BACKGROUND_FIELD_CACHE) {
      const oldestKey = backgroundFieldCache.keys().next().value;
      if (oldestKey !== undefined) backgroundFieldCache.delete(oldestKey);
    }
    backgroundFieldCache.set(descriptor.key, cached);
  }

  // shadeLyrics mutates the working background canvas in place, so copy from the cached surface.
  const working = document.createElement("canvas");
  working.width = fieldWidth;
  working.height = fieldHeight;
  const workingCtx = working.getContext("2d", { willReadFrequently: true })!;
  workingCtx.drawImage(cached, 0, 0);
  return working;
}

export async function renderLyricLight(card: HTMLElement, pixelRatio: number) {
  const background = card.querySelector<HTMLElement>("[data-palette-field], [data-solid-background]")!;
  const line = card.querySelector<HTMLElement>('[data-lyric-authored-line="lyric"]') ?? card;
  const em = parseFloat(getComputedStyle(line).fontSize);
  // Use identical 1x coverage for polarity and local contrast at every export scale.
  const analysis = makeMask(card, 1);
  const output = pixelRatio === 1 ? analysis : makeMask(card, pixelRatio);
  drawMasks(card, analysis === output ? [analysis] : [analysis, output]);
  const field = getCachedBackgroundField(background, card.offsetWidth, card.offsetHeight);
  shadeLyrics(field, analysis.canvas, output, em / 2);
  return output.canvas;
}
