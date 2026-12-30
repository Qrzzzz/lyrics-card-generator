import { linearChannelToSrgb, srgbChannelToLinear } from "@/lib/color/oklab";

const linear = Float64Array.from({ length: 256 }, (_, i) => srgbChannelToLinear(i));
const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// 暗背景保留有色高光，亮背景用同色相深墨。所有色相共用同一套参数。
export function inkFor(r: number, g: number, b: number, bright: boolean) {
  const lo = Math.min(r, g, b);
  const span = Math.max(r, g, b) - lo;
  const chroma = Math.min(1, span / 80);
  const normalized = (x: number) => (x - lo) / Math.max(1, span);
  if (!bright) {
    const dark = (x: number) => 0.012 + chroma * (0.024 * normalized(x) - 0.008);
    return [dark(r), dark(g), dark(b)];
  }
  // 让中间通道也带有高光。中性背景的通道差越小，染色越弱。
  const base = (x: number) => 0.87 + chroma * (0.13 - 0.57 * (1 - normalized(x)) ** 2);
  const R = base(r), G = base(g), B = base(b);
  // 沿相对亮度的梯度补光，给紫红色保留少量明度差，避免三个通道一起到顶。
  const target = 0.87 + chroma * (0.01 - 0.055 * normalized(r) * normalized(b));
  const lift = Math.max(0, target - luminance(R, G, B)) / 0.562;
  return [Math.min(1, R + 0.2126 * lift), Math.min(1, G + 0.7152 * lift), Math.min(1, B + 0.0722 * lift)];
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
  const ctx = background.getContext("2d")!;
  const image = ctx.getImageData(0, 0, width, height);
  const pixels = image.data;
  const inkMap = ctx.createImageData(width, height);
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
  let sum = 0, area = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = alpha[i + 3];
    if (!a) continue;
    area += a;
    sum += a * luminance(linear[tone[i]], linear[tone[i + 1]], linear[tone[i + 2]]);
  }
  // 整段只选一次明暗方向，避免同一笔画变成一半黑一半白。
  const bright = sum <= 0.207 * area;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = alpha[i + 3] / 255;
    const coverage = Math.min(1, halo[i + 3] / 85);
    const contact = Math.min(1, edge[i + 3] / 108);
    if (!coverage && !contact && !a) {
      pixels[i + 3] = 0;
      continue;
    }
    const ink = inkFor(tone[i], tone[i + 1], tone[i + 2], bright);
    const y = luminance(linear[pixels[i]], linear[pixels[i + 1]], linear[pixels[i + 2]]);
    const f = luminance(ink[0], ink[1], ink[2]);
    // 以 6:1 为局部调光目标，只在需要的位置压暗或提亮底图。
    const limit = bright ? (f + 0.05) / 6 - 0.05 : (f + 0.05) * 6 - 0.05;
    const change = bright ? Math.max(0, y - limit) / Math.max(y, 1e-6)
                          : Math.max(0, limit - y) / Math.max(1 - y, 1e-6);
    const soft = coverage * (2 - coverage) * Math.min(0.27, change);
    const strength = soft + (change - soft) * contact * contact * (3 - 2 * contact);
    for (let j = 0; j < 3; j++) {
      const bg = linear[pixels[i + j]];
      const adjusted = bg + strength * ((bright ? 0 : 1) - bg);
      pixels[i + j] = Math.round(linearChannelToSrgb(adjusted));
      inkMap.data[i + j] = Math.round(linearChannelToSrgb(ink[j]));
    }
    pixels[i + 3] = strength > 0 ? 255 : 0;
    inkMap.data[i + 3] = 255;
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
