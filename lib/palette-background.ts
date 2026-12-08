import type { BackgroundGridDensity, CardStyle, ExtractedPalette } from "@/lib/types";
import { rgbToOklab, mixOklab, relativeLuminanceLinear, type RgbColor } from "@/lib/color/oklab";
import { getInstrumentalDesign } from "@/lib/card-layout-engine";

export const BACKGROUND_GRID_SIZE_BY_DENSITY: Record<BackgroundGridDensity, number> = {
  sparse: 72,
  medium: 56,
  dense: 40
};

export function resolveBackgroundGridDensity(density?: BackgroundGridDensity): BackgroundGridDensity {
  return density ?? "medium";
}

export const MAX_GRADIENT_LAYOUT_SEED = 100_000;

/** Old documents and invalid runtime values use the default composition. */
export function normalizeGradientLayoutSeed(value: number | undefined) {
  return Number.isInteger(value) && value! >= 0 && value! <= MAX_GRADIENT_LAYOUT_SEED ? value! : 0;
}

/** Randomness is requested only by a user action, never during rendering. */
export function nextGradientLayoutSeed(current: number, random = Math.random()) {
  const candidate = 1 + Math.floor(Math.max(0, Math.min(0.999999999, random)) * MAX_GRADIENT_LAYOUT_SEED);
  return candidate === current ? candidate % MAX_GRADIENT_LAYOUT_SEED + 1 : candidate;
}

export const SOLID_PRESETS = ["#202124", "#F2F0EB", "#777777", "#FFFFFF"];
export function normalizeSolidHex(value: string | undefined) {
  if (!value || !/^#[\da-f]{6}$/i.test(value)) return SOLID_PRESETS[0];
  return value.toUpperCase();
}
function lab(hex: string) {
  return rgbToOklab({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
}
/** Use real regions, not generated gradient roles. Coverage suppresses isolated noise. */
export function solidCandidates(palette?: ExtractedPalette): { colors: string[]; source: "cover" | "preset" } {
  const regions = (palette?.analysis?.regions ?? [])
    .filter((r) => r.meanAlpha > 0 && r.visibleShare > 0 && /^#[\da-f]{6}$/i.test(r.color))
    .map((r) => ({ color: r.color.toUpperCase(), weight: r.visibleShare }))
    .sort((a, b) => b.weight - a.weight || a.color.localeCompare(b.color));
  const merged: typeof regions = [];
  for (const region of regions) {
    const c = lab(region.color);
    const near = merged.find((r) => { const d = lab(r.color); return Math.hypot(c.l - d.l, c.a - d.a, c.b - d.b) < 0.065; });
    if (near) near.weight += region.weight;
    else merged.push({ ...region });
  }
  merged.sort((a, b) => b.weight - a.weight || a.color.localeCompare(b.color));
  // Apply the noise floor to the whole merged color, not its individual clusters.
  const colors = merged.filter((r) => r.weight >= 0.02).slice(0, 6).map((r) => r.color);
  return colors.length ? { colors, source: "cover" } : { colors: [...SOLID_PRESETS], source: "preset" };
}
export function resolveSolidColor(style: CardStyle) {
  return style.solidColorSource === "user" ? normalizeSolidHex(style.solidColor) : solidCandidates(style.extractedPalette).colors[0];
}
export function resolveCardTextColor(style: CardStyle) {
  if (style.textColorMode === "custom") return style.customTextColor;
  if (style.textColorMode !== "auto") return "#FFFFFF";
  if (style.backgroundMode !== "solid" && style.contentMode !== "instrumental") return "#FFFFFF";

  const luminance = relativeLuminance(resolveSolidColor(style));
  const blackContrast = (luminance + 0.05) / 0.05;
  const whiteContrast = 1.05 / (luminance + 0.05);
  return blackContrast >= whiteContrast ? "#000000" : "#FFFFFF";
}

export function getInstrumentalCoverGeometry(sourceWidth: number, sourceHeight: number, width: number, height: number) {
  const design = getInstrumentalDesign(width, height);
  const scale = width / Math.max(sourceWidth, sourceHeight);
  const artworkWidth = sourceWidth * scale;
  const artworkHeight = sourceHeight * scale;
  return {
    artworkX: (width - artworkWidth) / 2, artworkWidth, artworkHeight,
    sampleHeight: Math.min(artworkHeight, width) * design.edgeFraction,
    blurRadius: design.blurRadius,
    fadeStart: artworkHeight * design.clearFraction,
    fadeEnd: Math.min(height, artworkHeight + width * design.extensionFraction)
  };
}

const compositions = new Map<string, Promise<string>>();
export function prepareInstrumentalCoverBackground(input: { sourceUrl: string; width: number; height: number }) {
  const key = JSON.stringify(input);
  const cached = compositions.get(key);
  if (cached) return cached;
  const pending = loadCover(input.sourceUrl).then(image =>
    composeInstrumentalCoverBackground(image, input.width, input.height, 2).toDataURL("image/png"));
  compositions.set(key, pending);
  while (compositions.size > 4) compositions.delete(compositions.keys().next().value!);
  void pending.catch(() => { if (compositions.get(key) === pending) compositions.delete(key); });
  return pending;
}

/** Transparent cover overlay: the existing solid-colour resolver owns the base. */
export function composeInstrumentalCoverBackground(
  image: HTMLImageElement | HTMLCanvasElement, width: number, height: number, pixelRatio = 1
) {
  const sourceWidth = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
  const sourceHeight = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  const g = getInstrumentalCoverGeometry(sourceWidth, sourceHeight, width, height);
  const [artwork, artworkContext] = makeCanvas(width * pixelRatio, g.artworkHeight * pixelRatio);
  if (g.artworkX > 0) {
    // Preserve the complete portrait source. Fill only its side gaps softly.
    artworkContext.save(); artworkContext.beginPath();
    artworkContext.rect(0, 0, g.artworkX * pixelRatio, artwork.height);
    artworkContext.rect((g.artworkX + g.artworkWidth) * pixelRatio, 0, g.artworkX * pixelRatio, artwork.height);
    artworkContext.clip(); artworkContext.filter = `blur(${g.blurRadius * pixelRatio}px)`;
    const enlargedHeight = width * sourceHeight / sourceWidth;
    artworkContext.drawImage(image, -g.blurRadius * pixelRatio, (g.artworkHeight - enlargedHeight) / 2 * pixelRatio,
      (width + g.blurRadius * 2) * pixelRatio, enlargedHeight * pixelRatio);
    artworkContext.restore();
  }
  artworkContext.drawImage(image, g.artworkX * pixelRatio, 0, g.artworkWidth * pixelRatio, g.artworkHeight * pixelRatio);

  // Bound the expensive kernels independently of export resolution. Retain a
  // sharp high-resolution layer, and use two blur levels for gradual softening.
  const workWidth = Math.min(540, Math.ceil(width));
  const workScale = workWidth / width;
  const radius = g.blurRadius * workScale;
  const pad = Math.ceil(radius * 3 + 2);
  const workHeight = Math.ceil(height * workScale);
  const artHeight = g.artworkHeight * workScale;
  const band = Math.max(1, Math.round(g.sampleHeight * workScale));
  const [source, sourceContext] = makeCanvas(workWidth + pad * 2, workHeight + pad * 2);
  sourceContext.drawImage(artwork, pad, pad, workWidth, artHeight);
  sourceContext.save(); sourceContext.translate(pad, pad + artHeight + band); sourceContext.scale(1, -1);
  sourceContext.drawImage(artwork, 0, artwork.height - g.sampleHeight * pixelRatio,
    artwork.width, g.sampleHeight * pixelRatio, 0, 0, workWidth, band);
  sourceContext.restore();
  sourceContext.drawImage(artwork, 0, artwork.height - g.sampleHeight * pixelRatio, artwork.width, 1,
    pad, pad + artHeight + band, workWidth, Math.max(1, workHeight - artHeight - band + pad));
  sourceContext.drawImage(artwork, 0, 0, artwork.width, 1, pad, 0, workWidth, pad);
  sourceContext.drawImage(source, pad, 0, 1, source.height, 0, 0, pad, source.height);
  sourceContext.drawImage(source, pad + workWidth - 1, 0, 1, source.height, pad + workWidth, 0, pad, source.height);

  const [output, context] = makeCanvas(width * pixelRatio, height * pixelRatio);
  const transition = g.fadeEnd - g.fadeStart;
  for (const level of [{ radius, end: g.fadeEnd }, { radius: radius * 0.35, end: g.fadeStart + transition * 0.82 }]) {
    const [blurred, blurredContext] = makeCanvas(workWidth, workHeight);
    blurredContext.filter = `blur(${level.radius}px)`;
    blurredContext.drawImage(source, -pad, -pad);
    applyFade(blurred, g.fadeStart * workScale, level.end * workScale);
    context.drawImage(blurred, 0, 0, output.width, output.height);
  }
  applyFade(artwork, g.fadeStart * pixelRatio,
    Math.min(g.artworkHeight, g.fadeStart + transition * 0.58) * pixelRatio);
  context.drawImage(artwork, 0, 0);
  return output;
}

function applyFade(canvas: HTMLCanvasElement, start: number, end: number) {
  const context = canvas.getContext("2d")!;
  context.save(); context.globalCompositeOperation = "destination-in";
  const fade = context.createLinearGradient(0, start, 0, Math.max(start + 1, end));
  fade.addColorStop(0, "#000"); fade.addColorStop(0.25, "rgba(0,0,0,.84)");
  fade.addColorStop(0.5, "rgba(0,0,0,.5)"); fade.addColorStop(0.75, "rgba(0,0,0,.16)"); fade.addColorStop(1, "transparent");
  context.fillStyle = fade; context.fillRect(0, 0, canvas.width, canvas.height); context.restore();
}
function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.ceil(width)); canvas.height = Math.max(1, Math.ceil(height));
  const context = canvas.getContext("2d"); if (!context) throw new Error("Cover extension canvas unavailable");
  return [canvas, context];
}
function loadCover(sourceUrl: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const timer = window.setTimeout(() => finish(new Error("Cover extension timed out")), 10_000);
    const finish = (error?: Error) => { window.clearTimeout(timer); image.onload = null; image.onerror = null; if (error) reject(error); else resolve(image); };
    image.crossOrigin = "anonymous"; image.onload = () => finish(); image.onerror = () => finish(new Error("Cover extension image unavailable")); image.src = sourceUrl;
  });
}

export type { RgbColor } from "@/lib/color/oklab";

export const DEFAULT_PALETTE: ExtractedPalette = {
  colors: ["#7C3AED", "#2563EB", "#F97316", "#111827", "#F8F4EA", "#64748B"],
  primary: "#7C3AED",
  secondary: "#2563EB",
  accent: "#F97316",
  dark: "#111827",
  light: "#F8F4EA",
  muted: "#64748B",
  averageLuminance: 0.18,
  averageSaturation: 0.58,
  hueVariance: 0.32,
  isLightCover: false,
  kind: "colorful"
};

export type HslColor = {
  h: number;
  s: number;
  l: number;
};

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHex(hex);
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16)
  };
}

export function rgbToHex({ r, g, b }: RgbColor) {
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l: lightness };
  }

  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue = 0;

  if (max === red) {
    hue = (green - blue) / delta + (green < blue ? 6 : 0);
  } else if (max === green) {
    hue = (blue - red) / delta + 2;
  } else {
    hue = (red - green) / delta + 4;
  }

  return { h: hue * 60, s: saturation, l: lightness };
}

export function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const hue = ((h % 360) + 360) % 360;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - chroma / 2;
  let red = 0;
  let green = 0;
  let blue = 0;

  if (hue < 60) {
    red = chroma;
    green = x;
  } else if (hue < 120) {
    red = x;
    green = chroma;
  } else if (hue < 180) {
    green = chroma;
    blue = x;
  } else if (hue < 240) {
    green = x;
    blue = chroma;
  } else if (hue < 300) {
    red = x;
    blue = chroma;
  } else {
    red = chroma;
    blue = x;
  }

  return {
    r: (red + m) * 255,
    g: (green + m) * 255,
    b: (blue + m) * 255
  };
}

export function adjustLightness(color: string, lightness: number, saturationScale = 1) {
  const hsl = rgbToHsl(hexToRgb(color));
  return rgbToHex(
    hslToRgb({
      h: hsl.h,
      s: clamp01(hsl.s * saturationScale),
      l: clamp01(lightness)
    })
  );
}

export function relativeLuminance(color: string | RgbColor) {
  const rgb = typeof color === "string" ? hexToRgb(color) : color;
  return relativeLuminanceLinear(rgb);
}

export function mixColors(color: string, target: string, amount: number) {
  const from = hexToRgb(color);
  const to = hexToRgb(target);
  const weight = clamp01(amount);

  return rgbToHex(mixOklab(from, to, weight));
}

export function withAlpha(color: string, alpha: number) {
  const { r, g, b } = hexToRgb(color);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha)})`;
}

export function normalizeHex(hex: string) {
  const trimmed = hex.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase();
  }

  return "#111827";
}

export function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function toHex(value: number) {
  return Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0").toUpperCase();
}
