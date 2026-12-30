import { toCanvas } from "html-to-image";
import { shadeLyrics } from "@/lib/lyric-light";

const TEXT_GROUPS = "[data-card-lyrics], [data-card-song-info], [data-card-credits]";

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
      let lo = 0, hi = chars.length;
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
    let offset = 0, previous = 0;
    for (const character of text.data) {
      range.setStart(text, offset);
      range.setEnd(text, offset + character.length);
      const rect = range.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      if (offset && Math.abs(center - previous) > threshold) drawThrough(offset);
      previous = center;
      offset += character.length;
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
  shell.querySelectorAll("[data-lyric-light], [data-palette-field], [data-solid-background]").forEach(node => node.remove());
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

export async function renderLyricLight(card: HTMLElement, pixelRatio: number) {
  const background = card.querySelector<HTMLElement>("[data-palette-field], [data-solid-background]")!;
  const line = card.querySelector<HTMLElement>('[data-lyric-authored-line="lyric"]') ?? card;
  const em = parseFloat(getComputedStyle(line).fontSize);
  // Use identical 1x coverage for polarity and local contrast at every export scale.
  const analysis = makeMask(card, 1);
  const output = pixelRatio === 1 ? analysis : makeMask(card, pixelRatio);
  drawMasks(card, analysis === output ? [analysis] : [analysis, output]);
  const field = await toCanvas(background, {
    pixelRatio: 0.5, skipFonts: true,
    style: { position: "static" }
  });
  shadeLyrics(field, analysis.canvas, output, em / 2);
  return output.canvas;
}
