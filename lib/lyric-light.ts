import { linearChannelToSrgb, srgbChannelToLinear } from "@/lib/color/oklab";

const linear = Float64Array.from({ length: 256 }, (_, i) => srgbChannelToLinear(i));
const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Allocation-free ink computation used inside the per-pixel shading loop.
 * Writes linear RGB channels directly into `out[0..2]`.
 */
export function computeInkInto(
  r: number,
  g: number,
  b: number,
  bright: boolean,
  out: Float64Array | number[]
) {
  const lo = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const hi = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const span = hi - lo;
  const chroma = span >= 80 ? 1 : span / 80;
  const invSpan = 1 / (span > 1 ? span : 1);
  const nr = (r - lo) * invSpan;
  const ng = (g - lo) * invSpan;
  const nb = (b - lo) * invSpan;

  if (!bright) {
    out[0] = 0.012 + chroma * (0.024 * nr - 0.008);
    out[1] = 0.012 + chroma * (0.024 * ng - 0.008);
    out[2] = 0.012 + chroma * (0.024 * nb - 0.008);
    return;
  }

  // 让中间通道也带有高光。中性背景的通道差越小，染色越弱。
  const dr = 1 - nr;
  const dg = 1 - ng;
  const db = 1 - nb;
  const R = 0.87 + chroma * (0.13 - 0.57 * dr * dr);
  const G = 0.87 + chroma * (0.13 - 0.57 * dg * dg);
  const B = 0.87 + chroma * (0.13 - 0.57 * db * db);
  // 沿相对亮度的梯度补光，给紫红色保留少量明度差，避免三个通道一起到顶。
  const target = 0.87 + chroma * (0.01 - 0.055 * nr * nb);
  const lum = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const lift = target > lum ? (target - lum) / 0.562 : 0;
  const outR = R + 0.2126 * lift;
  const outG = G + 0.7152 * lift;
  const outB = B + 0.0722 * lift;
  out[0] = outR < 1 ? outR : 1;
  out[1] = outG < 1 ? outG : 1;
  out[2] = outB < 1 ? outB : 1;
}

// 暗背景保留有色高光，亮背景用同色相深墨。所有色相共用同一套参数。
export function inkFor(r: number, g: number, b: number, bright: boolean): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  computeInkInto(r, g, b, bright, out);
  return out;
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true })!;
}

// The colour field is smooth. Only the glyph mask needs the full output resolution.
export function shadeLyrics(background: HTMLCanvasElement, mask: HTMLCanvasElement, output: CanvasRenderingContext2D, em: number) {
  const { width, height } = background;
  const ctx = background.getContext("2d", { willReadFrequently: true }) ?? background.getContext("2d")!;
  const image = ctx.getImageData(0, 0, width, height);
  const pixels = image.data;
  const inkMap = ctx.createImageData(width, height);
  const inkData = inkMap.data;
  const sample = surface(width, height);
  function read(canvas: HTMLCanvasElement, radius: number) {
    sample.clearRect(0, 0, width, height);
    sample.filter = radius ? "blur(" + radius + "px)" : "none";
    sample.drawImage(canvas, 0, 0, width, height);
    return sample.getImageData(0, 0, width, height).data;
  }
  const tone = read(background, Math.max(1, em * 0.045));
  const alpha = read(mask, 0);
  const halo = read(mask, em * 0.30);
  const edge = read(mask, Math.max(1, em * 0.038));
  let sum = 0;
  let area = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = alpha[i + 3];
    if (!a) continue;
    area += a;
    sum += a * luminance(linear[tone[i]], linear[tone[i + 1]], linear[tone[i + 2]]);
  }
  // 整段只选一次明暗方向，避免同一笔画变成一半黑一半白。
  const bright = sum <= 0.207 * area;
  const targetBg = bright ? 0 : 1;
  const ink = new Float64Array(3);

  for (let i = 0; i < pixels.length; i += 4) {
    const a = alpha[i + 3];
    const haloA = halo[i + 3];
    const edgeA = edge[i + 3];
    if (!a && !haloA && !edgeA) {
      pixels[i + 3] = 0;
      continue;
    }
    const coverage = haloA >= 85 ? 1 : haloA / 85;
    const contact = edgeA >= 108 ? 1 : edgeA / 108;
    computeInkInto(tone[i], tone[i + 1], tone[i + 2], bright, ink);

    const bgR = linear[pixels[i]];
    const bgG = linear[pixels[i + 1]];
    const bgB = linear[pixels[i + 2]];
    const y = luminance(bgR, bgG, bgB);
    const f = luminance(ink[0], ink[1], ink[2]);
    // 以 6:1 为局部调光目标，只在需要的位置压暗或提亮底图。
    const limit = bright ? (f + 0.05) / 6 - 0.05 : (f + 0.05) * 6 - 0.05;
    const change = bright
      ? (y > limit ? (y - limit) / (y > 1e-6 ? y : 1e-6) : 0)
      : (limit > y ? (limit - y) / (1 - y > 1e-6 ? 1 - y : 1e-6) : 0);
    const cappedChange = change < 0.27 ? change : 0.27;
    const soft = coverage * (2 - coverage) * cappedChange;
    const strength = soft + (change - soft) * contact * contact * (3 - 2 * contact);

    pixels[i] = Math.round(linearChannelToSrgb(bgR + strength * (targetBg - bgR)));
    pixels[i + 1] = Math.round(linearChannelToSrgb(bgG + strength * (targetBg - bgG)));
    pixels[i + 2] = Math.round(linearChannelToSrgb(bgB + strength * (targetBg - bgB)));
    pixels[i + 3] = strength > 0 ? 255 : 0;

    inkData[i] = Math.round(linearChannelToSrgb(ink[0]));
    inkData[i + 1] = Math.round(linearChannelToSrgb(ink[1]));
    inkData[i + 2] = Math.round(linearChannelToSrgb(ink[2]));
    inkData[i + 3] = 255;
  }

  // Reuse the native-resolution mask to preserve antialiasing and translation opacity.
  ctx.putImageData(inkMap, 0, 0);
  output.globalCompositeOperation = "source-in";
  output.drawImage(background, 0, 0, output.canvas.width, output.canvas.height);
  ctx.putImageData(image, 0, 0);
  output.globalCompositeOperation = "destination-over";
  output.drawImage(background, 0, 0, output.canvas.width, output.canvas.height);
  output.globalCompositeOperation = "source-over";
}
