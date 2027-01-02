export type UsedFontSpec = {
  family: string;
  weight: number;
  style: string;
};

export type FontFaceDescriptor = {
  family: string;
  weightRange: [number, number];
  weightRaw: string;
  style: string;
  display: string;
  srcUrl: string;
  format: string;
};

export type LoadedFontFaceLike = {
  family: string;
  weight: string;
  style: string;
  status: string;
};

const FONT_MIME_BY_EXTENSION: Record<string, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  otf: "font/otf",
  ttf: "font/ttf"
};

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong"
]);

export function normalizeFontFamilyName(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseFontFamilyList(fontFamily: string): string[] {
  if (!fontFamily) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < fontFamily.length; index += 1) {
    const ch = fontFamily[index];
    if (quote) {
      if (ch === "\\" && index + 1 < fontFamily.length) {
        current += fontFamily[index + 1];
        index += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ",") {
      const normalized = normalizeFontFamilyName(current);
      const key = normalized.toLowerCase();
      if (normalized && !GENERIC_FAMILIES.has(key) && !seen.has(key)) {
        seen.add(key);
        results.push(normalized);
      }
      current = "";
      continue;
    }
    current += ch;
  }

  const tail = normalizeFontFamilyName(current);
  const tailKey = tail.toLowerCase();
  if (tail && !GENERIC_FAMILIES.has(tailKey) && !seen.has(tailKey)) {
    results.push(tail);
  }
  return results;
}

export function parseSingleFontWeight(weightValue: string | undefined): number {
  const normalized = (weightValue ?? "").trim().toLowerCase();
  if (!normalized || normalized === "normal") return 400;
  if (normalized === "bold") return 700;
  const parsed = Number.parseInt(normalized, 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return 400;
}

export function parseFontWeightRange(weightValue: string | undefined): [number, number] {
  const normalized = (weightValue ?? "").trim().toLowerCase();
  if (!normalized) return [400, 400];
  const parts = normalized.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const low = parseSingleFontWeight(parts[0]);
    const high = parseSingleFontWeight(parts[1]);
    return low <= high ? [low, high] : [high, low];
  }
  const single = parseSingleFontWeight(parts[0]);
  return [single, single];
}

function normalizeFontStyle(styleValue: string | undefined): string {
  const normalized = (styleValue ?? "").trim().toLowerCase();
  if (!normalized || normalized === "normal") return "normal";
  if (normalized.startsWith("italic")) return "italic";
  if (normalized.startsWith("oblique")) return "oblique";
  return normalized;
}

function weightDistance(weight: number, range: [number, number]): number {
  if (weight >= range[0] && weight <= range[1]) return 0;
  return weight < range[0] ? range[0] - weight : weight - range[1];
}

export function collectUsedFontSpecs(
  node: HTMLElement,
  getStyle: (element: Element) => Pick<CSSStyleDeclaration, "fontFamily" | "fontWeight" | "fontStyle"> = (el) =>
    window.getComputedStyle(el)
): UsedFontSpec[] {
  const specs: UsedFontSpec[] = [];
  const seen = new Set<string>();

  const recordElement = (element: Element) => {
    const style = getStyle(element);
    const families = parseFontFamilyList(style.fontFamily);
    if (families.length === 0) return;
    const weight = parseSingleFontWeight(style.fontWeight);
    const fontStyle = normalizeFontStyle(style.fontStyle);
    for (const family of families) {
      const key = `${family.toLowerCase()}|${weight}|${fontStyle}`;
      if (seen.has(key)) continue;
      seen.add(key);
      specs.push({ family, weight, style: fontStyle });
    }
  };

  recordElement(node);
  if (typeof node.querySelectorAll === "function") {
    const descendants = node.querySelectorAll("*");
    for (let index = 0; index < descendants.length; index += 1) {
      const element = descendants[index];
      if (element.hasAttribute?.("data-lyric-light")) continue;
      recordElement(element);
    }
  }

  return specs;
}

function isFaceExplicitlyUnloaded(
  descriptor: FontFaceDescriptor,
  loadedFaces: LoadedFontFaceLike[] | undefined
): boolean {
  if (!loadedFaces || loadedFaces.length === 0) return false;
  const targetFamily = descriptor.family.toLowerCase();
  const matchingFaces = loadedFaces.filter(
    (face) =>
      normalizeFontFamilyName(face.family).toLowerCase() === targetFamily &&
      normalizeFontStyle(face.style) === descriptor.style
  );
  if (matchingFaces.length === 0) return false;

  const overlapping = matchingFaces.filter((face) => {
    const [low, high] = parseFontWeightRange(face.weight);
    return low <= descriptor.weightRange[1] && high >= descriptor.weightRange[0];
  });
  if (overlapping.length === 0) return false;
  return overlapping.every((face) => face.status === "unloaded");
}

export function selectMatchingFontFaceRules(
  rules: FontFaceDescriptor[],
  usedSpecs: UsedFontSpec[],
  loadedFaces?: LoadedFontFaceLike[]
): FontFaceDescriptor[] {
  if (rules.length === 0 || usedSpecs.length === 0) return [];

  const rulesByFamily = new Map<string, FontFaceDescriptor[]>();
  for (const rule of rules) {
    const key = rule.family.toLowerCase();
    const list = rulesByFamily.get(key) ?? [];
    list.push(rule);
    rulesByFamily.set(key, list);
  }

  const selected: FontFaceDescriptor[] = [];
  const seen = new Set<string>();

  for (const spec of usedSpecs) {
    const familyRules = rulesByFamily.get(spec.family.toLowerCase());
    if (!familyRules || familyRules.length === 0) continue;

    const styleMatches = familyRules.filter((rule) => rule.style === spec.style);
    const candidates = styleMatches.length > 0 ? styleMatches : familyRules;

    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const distance = weightDistance(spec.weight, candidate.weightRange);
      if (distance < bestDistance) bestDistance = distance;
    }

    for (const candidate of candidates) {
      if (weightDistance(spec.weight, candidate.weightRange) !== bestDistance) continue;
      if (isFaceExplicitlyUnloaded(candidate, loadedFaces)) continue;
      const dedupeKey = `${candidate.family.toLowerCase()}|${candidate.weightRaw}|${candidate.style}|${candidate.srcUrl}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      selected.push(candidate);
    }
  }

  return selected;
}

export function parseFontFaceSrc(srcValue: string): { url: string; format: string } | null {
  const urlMatch = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(srcValue);
  if (!urlMatch?.[1]) return null;
  const formatMatch = /format\(\s*["']?([^"')]+)["']?\s*\)/i.exec(srcValue);
  return {
    url: urlMatch[1].trim(),
    format: formatMatch?.[1]?.trim() ?? ""
  };
}

function collectDocumentFontFaceRules(doc: Document): FontFaceDescriptor[] {
  const descriptors: FontFaceDescriptor[] = [];
  const sheets = Array.from(doc.styleSheets ?? []);

  for (const sheet of sheets) {
    let cssRules: CSSRuleList;
    try {
      cssRules = sheet.cssRules;
    } catch {
      // Cross-origin stylesheets cannot be read; ignore them safely.
      continue;
    }

    for (let index = 0; index < cssRules.length; index += 1) {
      const rule = cssRules[index];
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
      const style = (rule as CSSFontFaceRule).style;
      const family = normalizeFontFamilyName(style.getPropertyValue("font-family"));
      const src = parseFontFaceSrc(style.getPropertyValue("src"));
      if (!family || !src || src.url.startsWith("data:")) continue;

      const weightRaw = style.getPropertyValue("font-weight").trim();
      descriptors.push({
        family,
        weightRange: parseFontWeightRange(weightRaw),
        weightRaw,
        style: normalizeFontStyle(style.getPropertyValue("font-style")),
        display: style.getPropertyValue("font-display").trim(),
        srcUrl: src.url,
        format: src.format
      });
    }
  }

  return descriptors;
}

function inferFontMimeType(url: string, contentType: string | null): string {
  const normalizedType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (normalizedType && normalizedType !== "application/octet-stream") {
    return normalizedType;
  }
  const pathname = url.split("?", 1)[0]?.split("#", 1)[0] ?? "";
  const extension = pathname.split(".").pop()?.toLowerCase() ?? "";
  return FONT_MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function resolveAbsoluteUrl(srcUrl: string, baseUrl?: string): string {
  if (!baseUrl) return srcUrl;
  try {
    return new URL(srcUrl, baseUrl).href;
  } catch {
    return srcUrl;
  }
}

export function createFontEmbedCache(fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  const dataUriByUrl = new Map<string, Promise<string>>();

  async function loadFontDataUri(resolvedUrl: string): Promise<string> {
    const existing = dataUriByUrl.get(resolvedUrl);
    if (existing) return existing;

    const pending = (async () => {
      const response = await fetchImpl(resolvedUrl, { cache: "force-cache" });
      if (!response.ok) {
        throw new Error(`Failed to fetch font (${response.status}): ${resolvedUrl}`);
      }
      const buffer = await response.arrayBuffer();
      const mimeType = inferFontMimeType(resolvedUrl, response.headers?.get("content-type") ?? null);
      return `data:${mimeType};base64,${arrayBufferToBase64(buffer)}`;
    })().catch((error) => {
      dataUriByUrl.delete(resolvedUrl);
      throw error;
    });

    dataUriByUrl.set(resolvedUrl, pending);
    return pending;
  }

  async function buildCss(rules: FontFaceDescriptor[], baseUrl?: string): Promise<string> {
    if (rules.length === 0) return "";
    const blocks = await Promise.all(
      rules.map(async (rule) => {
        const resolvedUrl = resolveAbsoluteUrl(rule.srcUrl, baseUrl);
        const dataUri = await loadFontDataUri(resolvedUrl);
        const formatSuffix = rule.format ? ` format("${rule.format}")` : "";
        const declarations = [
          `font-family: "${rule.family.replace(/["\\]/g, "\\$&")}"`,
          `src: url("${dataUri}")${formatSuffix}`,
          `font-style: ${rule.style}`,
          ...(rule.weightRaw ? [`font-weight: ${rule.weightRaw}`] : []),
          ...(rule.display ? [`font-display: ${rule.display}`] : [])
        ];
        return `@font-face { ${declarations.join("; ")}; }`;
      })
    );
    return blocks.join("\n");
  }

  return {
    buildCss,
    clear: () => dataUriByUrl.clear(),
    size: () => dataUriByUrl.size
  };
}

const defaultFontEmbedCache = createFontEmbedCache();

export async function buildExportFontEmbedCSS(node: HTMLElement): Promise<string | undefined> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return undefined;
  }
  try {
    const allRules = collectDocumentFontFaceRules(document);
    const usedSpecs = collectUsedFontSpecs(node);
    const loadedFaces =
      document.fonts && document.fonts.status === "loaded"
        ? Array.from(document.fonts).map((face) => ({
            family: face.family,
            weight: face.weight,
            style: face.style,
            status: face.status
          }))
        : undefined;
    const matchedRules = selectMatchingFontFaceRules(allRules, usedSpecs, loadedFaces);
    return await defaultFontEmbedCache.buildCss(matchedRules, window.location.href);
  } catch (error) {
    console.warn("[Lyrics Card Generator] Falling back to default font embedding", error);
    return undefined;
  }
}
