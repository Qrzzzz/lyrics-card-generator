import test from "node:test";
import assert from "node:assert/strict";
import { oklabDistance, rgbToOklab } from "../../lib/color/oklab";
import { analyzePalettePixels, analyzeCoverImage, DEFAULT_PALETTE, COVER_IMAGE_ANALYSIS_TIMEOUT_MS } from "../../lib/palette-extraction";
import { hexToRgb, mixColors, relativeLuminance, solidCandidates, resolveSolidColor, resolveCardTextColor, rgbToHsl, nextGradientLayoutSeed, normalizeGradientLayoutSeed, BACKGROUND_GRID_SIZE_BY_DENSITY, resolveBackgroundGridDensity, getInstrumentalCoverGeometry } from "../../lib/palette-background";
import { createRequire } from "node:module";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultState } from "../../components/editor/editor-defaults";
import { CardBackground } from "../../components/preview/CardBackground";
import { LyricCard } from "../../components/preview/LyricCard";
import { LandscapeSongMetadata } from "../../components/preview/LandscapeSongMetadata";
import { load } from "cheerio";
import { createEditorDraftSnapshot, restoreEditorDraft } from "../../lib/editor-draft";
import { FONT_SCHEME_PRESETS } from "../../lib/font-schemes";
import type { CardStyle, ExtractedPalette, CardRatio, CoverArtworkAnalysis, AppState, Locale } from "../../lib/types";
import { PaletteBackground } from "../../components/preview/PaletteBackground";
import { performance } from "node:perf_hooks";
import { colorDistanceOklab, createColorFieldMesh, createColorFieldPlan, isotropicAnchorDistance, sampleColorField, type ColorFieldPlan, type SpatialPaletteContract } from "../../lib/spatial-color-field";
import { getCardSize, AUTO_HEIGHT_MIN, PRESET_CARD_SIZES } from "../../lib/card-size";
import { createLandscapeLayoutPlan, DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, getLandscapeLyricsWidthCandidates, migrateLegacyLandscapeSize, normalizeLandscapeLayoutSettings } from "../../lib/landscape-plan";
import { normalizeCardStyle, FIXED_COVER_CROP_SCALE, FIXED_WHITE_TEXT_COLOR, normalizeInstrumentalLayout } from "../../lib/card-style-normalize";
import { resolveEditorThemeTokens } from "../../components/editor/resolveEditorThemeTokens";
import { LIGHT_ACRYLIC_CONTRAST_FLOOR, compositeHexColors, getContrastRatio } from "../../lib/color/contrast";
import { normalizeUserSettings } from "../../lib/settings/user-settings";
import { applyEditorStyleChange } from "../../lib/editor/apply-style-change";
import { createExportSnapshot } from "../../lib/export-transaction";
import { messages } from "../../lib/i18n";
import { hasCurrentLandscapePlan } from "../../lib/landscape-measurement-key";
import { DEFAULT_LYRIC_LINE_HEIGHT, LYRIC_LINE_HEIGHT_MAX, LYRIC_LINE_HEIGHT_MIN, LYRIC_LINE_HEIGHT_STEP, getPortraitLayout, getInstrumentalDesign, INSTRUMENTAL_CARD_SIZE } from "../../lib/card-layout-engine";
import { ensureAllLocalesLoaded } from "../../lib/locale-bundle";
import { getArtworkAspectRatio, isArtworkAnalysisSettled, resolveAdaptiveArtworkSize } from "../../lib/artwork-geometry";
import { AUTO_WIDTH_MAX, AUTO_WIDTH_MIN, AUTO_WIDTH_SETTLE_TOLERANCE, AUTO_WIDTH_STEP, AUTO_WIDTH_TARGET_FILL, chooseAutoWidth, getAutoWidthCandidates, selectCoreLineKeys, segmentTextUnits, type AutoWidthCandidateMetrics, type AutoWidthLineKind, type AutoWidthLineMetrics } from "../../lib/auto-width";
import { splitUsefulLines } from "../../components/preview/LandscapeLyricsContent";
import { __internalStepperLayout } from "../../components/editor/hooks/useBalancedStepperLayout";
import { __internalPreviewWorkbenchSplit, resolvePreviewWorkbenchSplit, resolvePreviewWorkbenchTrack } from "../../components/editor/hooks/useResizableSplit";
import { revokeReplacedBlobUrl } from "../../lib/object-url-lifecycle";
import { createClickSparkAnimationLoop } from "../../components/layout/click-spark-animation-loop";
import { readFileSync } from "node:fs";
import type { TargetAndTransition, Variants } from "framer-motion";
import { panelVariants, tabPanelVariants, stepPanelVariants, workbenchStepPanelVariants, sidebarPageVariants, reducedMotionTransition } from "../../lib/motion/tokens";

test("palette-extraction", async () => {
  type Rgba = [number, number, number, number];

  const colorful = fixture(18, 12, (x, y) => {
    if (x < 7) return [220, 55 + y * 2, 65, 255];
    if (x < 13) return [30, 150, 105 + y * 3, 255];
    return [45, 85, 220, 255];
  });
  const colorfulPalette = deterministic(colorful, 18, 12);
  assert.equal(colorfulPalette.kind, "colorful");
  assert.ok(colorfulPalette.analysis!.regions.length >= 3);
  assert.notEqual(colorfulPalette.analysis!.roles.base.regionId, colorfulPalette.analysis!.roles.subject.regionId);

  const lowSaturation = fixture(14, 10, (x) => [118 + x, 120 + x, 122 + x, 255]);
  const lowSaturationPalette = deterministic(lowSaturation, 14, 10);
  assert.ok(["neutral", "low-variance"].includes(lowSaturationPalette.kind));
  assert.ok(Math.max(...lowSaturationPalette.analysis!.regions.map((region) => region.chroma)) < 0.03);

  const monochrome = fixture(15, 9, (x) => {
    if (x < 5) return [20, 55, 110, 255];
    if (x < 10) return [48, 92, 155, 255];
    return [92, 137, 198, 255];
  });
  const monochromePalette = deterministic(monochrome, 15, 9);
  assert.equal(monochromePalette.kind, "monochrome");
  assert.ok(monochromePalette.hueVariance < 0.025);

  const localHighlight = fixture(20, 20, (x, y) => (
    x >= 16 && y >= 15 ? [250, 30, 35, 255] : [105, 110, 116, 255]
  ));
  const highlightPalette = deterministic(localHighlight, 20, 20);
  const highChromaRegion = [...highlightPalette.analysis!.regions].sort((a, b) => b.chroma - a.chroma)[0];
  assert.ok(highChromaRegion.visibleShare < 0.12, "small vivid area remains local instead of becoming dominant area");
  assert.ok(highChromaRegion.centroid.x > 0.75 && highChromaRegion.centroid.y > 0.7);
  assert.ok(
    highlightPalette.analysis!.roles.highlights.some((role) => role.regionId === highChromaRegion.id),
    "local vivid content is retained as a highlight role"
  );

  const transparent = fixture(12, 8, (x, y) => {
    if (x < 4) return [0, 0, 0, 0];
    if (x < 8) return [40, 110, 220, 96];
    return [235, 190, 35, y < 4 ? 255 : 180];
  });
  const transparentPalette = deterministic(transparent, 12, 8);
  assert.ok(transparentPalette.analysis!.visibleCoverage > 0.6 && transparentPalette.analysis!.visibleCoverage < 0.7);
  assert.ok(transparentPalette.analysis!.meanAlpha > 0.35 && transparentPalette.analysis!.meanAlpha < 0.5);
  assert.ok(transparentPalette.analysis!.regions.some((region) => region.meanAlpha < 0.5));
  assert.ok(transparentPalette.analysis!.regions.every((region) => region.cells.length > 0));

  const nonSquare = fixture(24, 6, (x) => x < 8 ? [230, 120, 30, 255] : [32, 72, 165, 255]);
  const nonSquarePalette = deterministic(nonSquare, 24, 6, { sourceWidth: 2400, sourceHeight: 600 });
  assert.deepEqual(
    [nonSquarePalette.analysis!.sourceWidth, nonSquarePalette.analysis!.sourceHeight, nonSquarePalette.analysis!.sampleWidth, nonSquarePalette.analysis!.sampleHeight],
    [2400, 600, 24, 6]
  );
  const horizontalAnchors = nonSquarePalette.analysis!.regions.map((region) => region.centroid.x);
  assert.ok(Math.min(...horizontalAnchors) < 0.2 && Math.max(...horizontalAnchors) > 0.6);
  assert.ok(nonSquarePalette.analysis!.regions.every((region) => region.bounds.height === 1));
  assert.ok(nonSquarePalette.analysis!.regions.some((region) => region.bounds.x === 0));
  assert.ok(nonSquarePalette.analysis!.regions.some((region) => region.bounds.x + region.bounds.width === 1));
  assert.deepEqual(nonSquarePalette.colors.slice(0, 3), [nonSquarePalette.primary, nonSquarePalette.secondary, nonSquarePalette.accent]);

  const changed = Uint8ClampedArray.from(nonSquare);
  changed[0] += 1;
  assert.notEqual(
    analyzePalettePixels(changed, 24, 6, { sourceWidth: 2400, sourceHeight: 600 }).analysis!.seed,
    nonSquarePalette.analysis!.seed,
    "one changed channel changes the content-derived seed"
  );
  assert.equal(analyzePalettePixels(changed, 24, 6, { sourceWidth: 2400, sourceHeight: 600 }).analysis!.compositionSeed,
    nonSquarePalette.analysis!.compositionSeed, "sub-quantization changes keep the composition seed stable");
  const resizedSource = analyzePalettePixels(nonSquare, 24, 6, { sourceWidth: 4800, sourceHeight: 1200 });
  assert.notEqual(resizedSource.analysis!.seed, nonSquarePalette.analysis!.seed);
  assert.equal(resizedSource.analysis!.compositionSeed, nonSquarePalette.analysis!.compositionSeed);
  assert.deepEqual(resizedSource.analysis!.regions, nonSquarePalette.analysis!.regions, "source resolution does not change clustering");

  const hiddenA = fixture(20, 20, (x) => x < 10 ? [40, 110, 220, 255] : [0, 0, 0, 0]);
  const hiddenB = fixture(20, 20, (x) => x < 10 ? [40, 110, 220, 255] : [255, 25, 180, 0]);
  const hiddenPaletteA = analyzePalettePixels(hiddenA, 20, 20);
  const hiddenPaletteB = analyzePalettePixels(hiddenB, 20, 20);
  assert.notEqual(hiddenPaletteA.analysis!.seed, hiddenPaletteB.analysis!.seed);
  assert.equal(hiddenPaletteA.analysis!.compositionSeed, hiddenPaletteB.analysis!.compositionSeed);
  assert.deepEqual(hiddenPaletteA.analysis!.regions, hiddenPaletteB.analysis!.regions);
  const faintNoise = analyzePalettePixels(fixture(96, 96, (x, y) => y * 96 + x < 100
    ? [80, 80, 80, 255] : [255, 0, 0, 1]), 96, 96);
  assert.deepEqual(faintNoise.analysis!.regions.map((region) => region.color), ["#505050"]);
  const translucentArtwork = analyzePalettePixels(fixture(10, 10, () => [40, 110, 220, 32]), 10, 10);
  assert.equal(translucentArtwork.analysis!.regions[0].color, "#286EDC", "intentional translucent artwork stays eligible");

  assert.equal(relativeLuminance("#000000"), 0);
  assert.equal(relativeLuminance("#FFFFFF"), 1);
  assert.ok(Math.abs(relativeLuminance("#808080") - 0.21586) < 0.001, "luminance is linear-light WCAG luminance");
  const perceptualMidpoint = mixColors("#000000", "#FFFFFF", 0.5);
  assert.notEqual(perceptualMidpoint, "#808080", "mixing is not direct gamma-encoded sRGB interpolation");
  const blackLab = rgbToOklab(hexToRgb("#000000"));
  const whiteLab = rgbToOklab(hexToRgb("#FFFFFF"));
  const midpointLab = rgbToOklab(hexToRgb(perceptualMidpoint));
  assert.ok(
    Math.abs(oklabDistance(blackLab, midpointLab) - oklabDistance(midpointLab, whiteLab)) < 0.01,
    "the mixed color is perceptually centered in OKLab"
  );

  console.log("Spatial perceptual palette extraction tests passed.");

  function deterministic(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    options: { sourceWidth?: number; sourceHeight?: number } = {}
  ) {
    const first = analyzePalettePixels(data, width, height, options);
    const second = analyzePalettePixels(data, width, height, options);
    assert.deepEqual(second, first, "same canonical pixels must produce exactly the same analysis");
    assert.match(first.analysis!.seed, /^[0-9A-F]{8}$/);
    assert.equal(first.analysis!.version, 1);
    return first;
  }

  function fixture(width: number, height: number, pixel: (x: number, y: number) => Rgba) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const rgba = pixel(x, y);
        data.set(rgba, (y * width + x) * 4);
      }
    }
    return data;
  }
});

test("palette-image-cache", async () => {
  // Exercise the decode/cache boundary without network, DOM timing or real image codecs.
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalNow = Date.now;
  const originalWarn = console.warn;
  let now = 1000;
  const loads = new Map<string, number>();
  class FixtureImage {
    naturalWidth = 2;
    naturalHeight = 2;
    crossOrigin = "";
    onload: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    set src(value: string) {
      const count = (loads.get(value) ?? 0) + 1;
      loads.set(value, count);
      queueMicrotask(() => {
        if (value === "fixture:retry" && count === 1) this.onerror?.(new Event("error"));
        else this.onload?.(new Event("load"));
      });
    }
  }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: FixtureImage });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    createElement: () => ({ width: 2, height: 2, getContext: () => ({
      drawImage: () => undefined,
      getImageData: () => ({ data: Uint8ClampedArray.from(Array.from({ length: 4 }, () => [30, 110, 210, 255]).flat()) })
    }) })
  } });
  Date.now = () => now;
  console.warn = () => undefined;

  async function main() {
    try {
      const [first, concurrent] = await Promise.all([analyzeCoverImage("fixture:one"), analyzeCoverImage("fixture:one")]);
      assert.equal(first, concurrent, "concurrent consumers share one decode");
      assert.equal(loads.get("fixture:one"), 1);
      assert.equal(await analyzeCoverImage("fixture:one"), first, "recent successful analysis is reused");
      now += 60001;
      assert.notEqual(await analyzeCoverImage("fixture:one"), first, "expired results are refreshed");
      assert.equal(loads.get("fixture:one"), 2);
      assert.equal((await analyzeCoverImage("fixture:retry")).palette, DEFAULT_PALETTE);
      assert.notEqual((await analyzeCoverImage("fixture:retry")).palette, DEFAULT_PALETTE, "failed analysis is retryable");
      assert.equal(loads.get("fixture:retry"), 2);
      for (let i = 0; i < 8; i++) await analyzeCoverImage(`fixture:bounded-${i}`);
      await analyzeCoverImage("fixture:one");
      assert.equal(loads.get("fixture:one"), 3, "the cache evicts old covers at its eight-result limit");
      console.log("Cover analysis cache: concurrent decode, expiry, failure retry and bounded eviction passed.");
    } finally {
      if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
      else Reflect.deleteProperty(globalThis, "Image");
      if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
      else Reflect.deleteProperty(globalThis, "document");
      Date.now = originalNow;
      console.warn = originalWarn;
    }
  }
  await main();
});

test("solid-background", async () => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  const require = createRequire(import.meta.url);
  const { normalizeEditorDraft } = require("../../dist-electron/electron/editor-draft");
  function stripes(colors: number[][]) {
    const data = new Uint8ClampedArray(40 * 40 * 4);
    for (let i = 0; i < 1600; i++) data.set(colors[Math.floor(i / (1600 / colors.length))], i * 4);
    return analyzePalettePixels(data, 40, 40);
  }
  const paleCover = stripes([...Array.from({ length: 9 }, () => [250, 249, 253, 255]), [190, 187, 223, 255]]);
  const paleGradient: CardStyle = { ...defaultState.style, backgroundMode: "palette", extractedPalette: paleCover,
    gradientLayoutSeed: 58710, textColorMode: "auto" };
  assert.equal(resolveCardTextColor(paleGradient), "#FFFFFF", "gradients default to white text even for pale artwork");
  assert.equal(resolveCardTextColor({ ...paleGradient, textColorMode: "custom", customTextColor: "#73508C" }), "#73508C",
    "automatic readability does not overwrite a custom text color");
  const darkCover = stripes([[20, 25, 42, 255], [35, 50, 78, 255]]);
  assert.equal(resolveCardTextColor({ ...paleGradient, extractedPalette: darkCover }), "#FFFFFF", "dark covers retain readable light text");
  const gradientHtml = load(renderToStaticMarkup(<LyricCard song={{ ...defaultState.song, title: "Light cover" }}
    lyricDocument={defaultState.lyricDocument} style={paleGradient} />));
  assert.ok(gradientHtml('[data-card-header] [style]').toArray().some(node =>
    gradientHtml(node).text() === "Light cover" && gradientHtml(node).attr("style")?.includes("color:#FFFFFF")),
    "the actual portrait renderer uses white text over the tone-mapped field");

  const colorful = stripes([[180, 30, 30, 255], [30, 130, 50, 255], [30, 40, 160, 255], [220, 180, 50, 255], [235, 235, 220, 255]]);
  const candidates = solidCandidates(colorful);
  assert.equal(candidates.source, "cover");
  assert.ok(candidates.colors.length >= 4 && candidates.colors.length <= 6);
  assert.deepEqual(candidates, solidCandidates(colorful));
  const gray = solidCandidates(stripes([[30, 30, 30, 255], [120, 120, 120, 255], [230, 230, 230, 255], [255, 0, 0, 0]]));
  assert.equal(gray.source, "cover");
  assert.ok(gray.colors.length <= 3);
  for (const c of gray.colors) assert.equal(c.slice(1, 3), c.slice(3, 5));
  assert.equal(solidCandidates(stripes([[255, 0, 0, 0]])).source, "preset");
  assert.equal(solidCandidates().source, "preset");
  assert.equal(solidCandidates(stripes([[90, 90, 90, 255], [92, 92, 92, 255]])).colors.length, 1);
  const noisy = new Uint8ClampedArray(40 * 40 * 4);
  for (let i = 0; i < 1600; i++) noisy.set(i < 8 ? [255, 0, 0, 255] : [70, 70, 70, 255], i * 4);
  assert.notEqual(solidCandidates(analyzePalettePixels(noisy, 40, 40)).colors[0], "#FF0000");
  const fragmented = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < 9216; i++) fragmented.set(i < 4516 ? [96, 96, 96, 255]
    : i < 6866 ? [28, 98, 148, 255] : [36, 116, 168, 255], i * 4);
  const fragmentedCandidates = solidCandidates(analyzePalettePixels(fragmented, 96, 96));
  assert.notEqual(fragmentedCandidates.colors[0], "#606060", "the merged 51% blue family outranks 49% gray");
  const tinyRelated = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < 9216; i++) tinyRelated.set(i < 160 ? [28, 98, 148, 255]
    : i < 320 ? [36, 116, 168, 255] : [96, 96, 96, 255], i * 4);
  assert.equal(solidCandidates(analyzePalettePixels(tinyRelated, 96, 96)).colors.length, 2,
    "related sub-2% clusters qualify after their combined coverage passes the floor");

  const style: CardStyle = { ...defaultState.style, backgroundMode: "solid", solidColor: "#FAFAFA", solidColorSource: "user", textColorMode: "auto", extractedPalette: colorful, showFineGrid: true, fontScheme: FONT_SCHEME_PRESETS["mona-sans"] };
  assert.equal(resolveCardTextColor(style), "#000000");
  assert.equal(resolveCardTextColor({ ...style, solidColor: "#121212" }), "#FFFFFF");
  assert.equal(resolveCardTextColor({ ...style, textColorMode: "custom", customTextColor: "#ABCDEF" }), "#ABCDEF");
  assert.equal(resolveSolidColor({ ...style, extractedPalette: stripes([[0, 0, 0, 255]]) }), "#FAFAFA");
  assert.notEqual(resolveSolidColor({ ...style, solidColorSource: "auto" }), "#FAFAFA");
  const html = renderToStaticMarkup(<CardBackground style={style} width={1080} height={1350} />);
  assert.match(html, /data-solid-background/);
  assert.doesNotMatch(html, /svg|filter|gradient|data-card-fine-grid/);
  const state = { ...defaultState, style };
  const snapshot = createEditorDraftSnapshot(state, { step: 2, exportFormat: "png", exportQuality: "high" });
  const normalized = normalizeEditorDraft(JSON.parse(JSON.stringify(snapshot)), (content: unknown) => content);
  assert.ok(normalized);
  const restored = restoreEditorDraft(defaultState, { recordId: "solid", snapshot: normalized });
  assert.equal(restored.style.backgroundMode, "solid");
  assert.equal(restored.style.solidColor, "#FAFAFA");
  assert.equal(restored.style.solidColorSource, "user");
  assert.equal(restored.style.fontScheme?.presetId, "mona-sans");
  assert.equal(restored.style.lyricFontSize, style.lyricFontSize);
  assert.deepEqual(restored.lyricDocument, state.lyricDocument);
  assert.equal(normalizeEditorDraft({ ...snapshot, style: { ...style, solidColor: "url(bad)" } }, (c: unknown) => c), null);
  console.log("Solid candidates, contrast, render isolation and desktop draft round-trip passed");
  for (const [solidColor, foreground] of [["#FFFFFF", "#000000"], ["#121212", "#FFFFFF"]]) {
    const instrumentalStyle: CardStyle={...style,contentMode:"instrumental",backgroundMode:"palette",textColorMode:"auto",solidColorSource:"user",solidColor};
    assert.equal(resolveCardTextColor(instrumentalStyle),foreground,"instrumental auto contrast uses its actual solid base even when lyric mode uses a palette");
    const html=renderToStaticMarkup(<CardBackground style={instrumentalStyle} width={1080} height={1512} />);
    assert.ok(html.includes("data-solid-background")); assert.ok(!html.includes("data-palette-field"));
  }

  // Exercise portrait title branches and the shared landscape metadata renderer.
  for (const layoutMode of ["portrait", "landscape"] as const) {
    for (const allowMultiLineTitle of [false, true]) {
      for (const [solidColor, foreground] of [["#FFFFFF", "#000000"], ["#121212", "#FFFFFF"]]) {
        for (const explicit of [false, true]) {
          const cardStyle = { ...style, layoutMode, allowMultiLineTitle, solidColor, showSongInfo: true };
          const song = { ...defaultState.song, title: allowMultiLineTitle ? "A long title that wraps across multiple lines of the card" : "Short title", explicit };
          const $ = load(renderToStaticMarkup(layoutMode === "landscape" ? <LandscapeSongMetadata
            song={song} textColor={resolveCardTextColor(cardStyle)} showAlbumName
          /> : <LyricCard
            song={song}
            lyricDocument={defaultState.lyricDocument}
            style={cardStyle}
          />));
          const badge = $('[role="img"][aria-label="Explicit"]');
          assert.equal(badge.length, Number(explicit));
          if (!explicit) continue;
          assert.equal(badge.find("path").attr("fill"), "currentColor");
          assert.equal(badge.find("path").attr("opacity"), "0.5");
          assert.equal(badge.find("svg").attr("aria-hidden"), "true");
          assert.match(badge.attr("style") ?? "", /width:0\.62em;height:0\.62em/);
          assert.ok(badge.parents().toArray().some((parent) =>
            ($(parent).attr("style") ?? "").includes(`color:${foreground}`)
          ), `${layoutMode} badge must inherit resolved ${foreground}`);
        }
      }
    }
  }
  console.log("Explicit foreground inheritance: light/dark, portrait/landscape, title modes and disabled passed");
});

test("spatial-color-field", async () => {
  const oceanPalette: ExtractedPalette = {
    colors: ["#123B5D", "#1C7C8C", "#D78C56", "#6C4C8B", "#D9D0B4", "#17313B"],
    primary: "#1C7C8C",
    secondary: "#123B5D",
    accent: "#D78C56",
    dark: "#10212A",
    light: "#D9D0B4",
    muted: "#526C70",
    averageLuminance: 0.32,
    averageSaturation: 0.49,
    hueVariance: 0.37,
    isLightCover: false,
    kind: "colorful"
  };
  const emberPalette: ExtractedPalette = {
    ...oceanPalette,
    colors: ["#4B1628", "#A6372D", "#E2A84A", "#2A1738", "#F2D7B6", "#6F3738"],
    primary: "#A6372D",
    secondary: "#4B1628",
    accent: "#E2A84A",
    dark: "#190F18",
    light: "#F2D7B6",
    muted: "#6F4B50",
    averageLuminance: 0.29,
    averageSaturation: 0.61,
    hueVariance: 0.44
  };
  const oceanSpatial: SpatialPaletteContract = {
    version: 1,
    coverSignature: "fixture:ocean-cover:sha256-71d9",
    regions: [
      { color: "#1C7C8C", weight: 0.38, centroid: { x: 0.22, y: 0.28 }, spread: { x: 0.2, y: 0.24 } },
      { color: "#D78C56", weight: 0.27, centroid: { x: 0.76, y: 0.36 }, spread: { x: 0.18, y: 0.14 } },
      { color: "#6C4C8B", weight: 0.21, centroid: { x: 0.58, y: 0.8 }, spread: { x: 0.26, y: 0.16 } }
    ]
  };

  // Checked-in equivalent of the issue #112 failure shape: a cover with 88%
  // cool blue mass and a small, high-chroma peach/orange accent.
  const dominantBluePalette: ExtractedPalette = {
    colors: ["#456B9B", "#8CA8CC", "#F0A27D", "#1D3157", "#F6C4A8", "#243A62"],
    primary: "#456B9B",
    secondary: "#8CA8CC",
    accent: "#F0A27D",
    dark: "#172844",
    light: "#DCE7F5",
    muted: "#657A98",
    averageLuminance: 0.39,
    averageSaturation: 0.42,
    hueVariance: 0.21,
    isLightCover: false,
    kind: "colorful"
  };
  const dominantBlueSpatial: SpatialPaletteContract = {
    version: 1,
    coverSignature: "fixture:issue-112:dominant-blue-small-warm-accent",
    regions: [
      { color: "#456B9B", weight: 0.54, centroid: { x: 0.46, y: 0.5 }, spread: { x: 0.82, y: 0.86 } },
      { color: "#1D3157", weight: 0.22, centroid: { x: 0.2, y: 0.44 }, spread: { x: 0.38, y: 0.72 } },
      { color: "#8CA8CC", weight: 0.12, centroid: { x: 0.7, y: 0.7 }, spread: { x: 0.46, y: 0.42 } },
      { color: "#F0A27D", weight: 0.08, centroid: { x: 0.74, y: 0.28 }, spread: { x: 0.2, y: 0.18 } },
      { color: "#F6C4A8", weight: 0.04, centroid: { x: 0.82, y: 0.2 }, spread: { x: 0.1, y: 0.08 } }
    ]
  };

  const cases = [
    ["1:1", 1080, 1080, "square"],
    ["4:5", 1080, 1350, "portrait"],
    ["9:16", 1080, 1920, "portrait"],
    ["16:9", 1920, 1080, "landscape"],
    ["21:9", 2520, 1080, "ultrawide"],
    ["auto-height", 1080, 6400, "tall"]
  ] as const;

  const plans = new Map<string, ColorFieldPlan>();
  for (const [name, width, height, topology] of cases) {
    const first = createColorFieldPlan({ width, height, palette: oceanPalette, spatialPalette: oceanSpatial });
    const second = createColorFieldPlan({ width, height, palette: oceanPalette, spatialPalette: oceanSpatial });
    const mesh = createColorFieldMesh(first);

    assert.deepEqual(first, second, `${name} is completely deterministic`);
    assert.deepEqual(mesh, createColorFieldMesh(second), `${name} mesh is completely deterministic`);
    assert.equal(first.topology, topology, `${name} selects an aspect-specific topology`);
    assert.ok(first.anchors.length >= 8 && first.anchors.length <= 16, `${name} keeps a bounded anchor budget`);
    assert.ok(mesh.cells.length <= 520, `${name} keeps the SVG carrier under its hard node budget`);
    assert.ok(mesh.columns >= 7 && mesh.rows >= 7, `${name} retains two-dimensional field sampling`);
    assertPlanConstraints(first, name);
    assertContinuousSampling(first, name);
    plans.set(name, first);
  }

  const normalizedLayouts = [...plans.values()].map((plan) =>
    plan.anchors.map((anchor) => `${anchor.x.toFixed(3)},${anchor.y.toFixed(3)}`).join("|")
  );
  assert.equal(new Set(normalizedLayouts).size, cases.length, "ratios are recomposed instead of stretching one template");

  const dominantBlueResults = cases.slice(0, 5).map(([name, width, height]) => {
    const plan = createColorFieldPlan({ width, height, palette: dominantBluePalette, spatialPalette: dominantBlueSpatial });
    assertFamilyBudgets(plan, name);
    const shares = sampleHueFamilyShares(plan, 96);
    const sourceWarmShare = plan.families.find((family) => family.id.endsWith("-warm"))?.weight ?? 0;
    assert.ok(shares.cool > shares.warm, `${name} keeps the dominant cool family ahead of the warm accent (${JSON.stringify(shares)})`);
    assert.ok(
      shares.warm <= sourceWarmShare * 2.25,
      `${name} caps the ${sourceWarmShare.toFixed(3)} warm accent expansion (${shares.warm.toFixed(3)})`
    );
    return { name, plan, shares };
  });
  const warmShares = dominantBlueResults.map(({ shares }) => shares.warm);
  assert.ok(
    Math.max(...warmShares) - Math.min(...warmShares) <= 0.12,
    `source-family roles stay stable across preset ratios (${warmShares.map((share) => share.toFixed(3)).join(", ")})`
  );
  const dominantBlueSquare = dominantBlueResults[0].plan;
  const dominantBlueSquare2x = createColorFieldPlan({
    width: 2160,
    height: 2160,
    palette: dominantBluePalette,
    spatialPalette: dominantBlueSpatial
  });
  assert.equal(dominantBlueSquare.seed, dominantBlueSquare2x.seed, "same-ratio resolutions share one semantic seed");
  assert.deepEqual(dominantBlueSquare.families, dominantBlueSquare2x.families, "same-ratio resolutions preserve family budgets");
  assert.deepEqual(dominantBlueSquare.anchors, dominantBlueSquare2x.anchors, "same-ratio resolutions preserve anchor roles and geometry");

  for (const invalid of [-1, 0.5, 100001, Infinity, NaN, undefined]) assert.equal(normalizeGradientLayoutSeed(invalid), 0);
  assert.equal(normalizeGradientLayoutSeed(100000), 100000);
  assert.equal(nextGradientLayoutSeed(1, 0), 2, "shuffle always changes the current seed");
  assert.equal(nextGradientLayoutSeed(0, 0), 1);
  const unchangedPalette = JSON.stringify(dominantBluePalette);
  for (const [name, width, height] of cases) {
    const original = createColorFieldPlan({ width, height, palette: dominantBluePalette, spatialPalette: dominantBlueSpatial });
    assert.deepEqual(original, createColorFieldPlan({ width, height, palette: dominantBluePalette, spatialPalette: dominantBlueSpatial, layoutSeed: 0 }));
    const layouts = new Set<string>();
    for (const layoutSeed of [1, 2, 17, 99999, 100000]) {
      const options = { width, height, palette: dominantBluePalette, spatialPalette: dominantBlueSpatial, layoutSeed };
      const variant = createColorFieldPlan(options);
      assert.deepEqual(variant, createColorFieldPlan(options), `${name}/${layoutSeed} reproduces the same layout`);
      assert.deepEqual(variant.anchors, createColorFieldPlan({ ...options, width: width * 2, height: height * 2 }).anchors);
      assert.equal(variant.baseColor, original.baseColor);
      assert.deepEqual(variant.families, original.families);
      assert.deepEqual(variant.anchors.map(({ color, energy, familyId }) => ({ color, energy, familyId })),
        original.anchors.map(({ color, energy, familyId }) => ({ color, energy, familyId })), `${name}/${layoutSeed} changes geometry without changing colors or energy`);
      assertFamilyBudgets(variant, `${name}/${layoutSeed}`);
      assertPlanConstraints(variant, `${name}/${layoutSeed}`);
      layouts.add(variant.anchors.map(({ x, y }) => `${x.toFixed(4)},${y.toFixed(4)}`).join("|"));
      if (name !== "auto-height") {
        const shares = sampleHueFamilyShares(variant, 64);
        assert.ok(shares.cool > shares.warm && shares.warm <= 0.12 * 2.25,
          `${name}/${layoutSeed} keeps the warm accent local (${JSON.stringify(shares)})`);
      }
    }
    assert.equal(layouts.size, 5, `${name} provides five distinct compositions`);
  }
  assert.equal(JSON.stringify(dominantBluePalette), unchangedPalette, "layout variations do not mutate the extracted palette");
  for (const [name, width, height] of cases) {
    for (let index = 1; index <= 32; index += 1) {
      const layoutSeed = index * 331;
      const plan = createColorFieldPlan({ width, height, palette: DEFAULT_PALETTE, layoutSeed });
      assertPlanConstraints(plan, `fallback/${name}/${layoutSeed}`);
    }
  }
  const invisiblePixels = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 128; i++) invisiblePixels.set([30, 120, 190, 255], i * 4);
  const alteredInvisiblePixels = Uint8ClampedArray.from(invisiblePixels);
  for (let i = 128; i < 256; i++) alteredInvisiblePixels.set([220, 10, 80, 0], i * 4);
  assert.deepEqual(createColorFieldPlan({ width: 1080, height: 1350, palette: analyzePalettePixels(invisiblePixels, 16, 16), layoutSeed: 17 }),
    createColorFieldPlan({ width: 1080, height: 1350, palette: analyzePalettePixels(alteredInvisiblePixels, 16, 16), layoutSeed: 17 }),
    "hidden RGB changes do not recompose either default or selected layouts");

  const oceanSquare = plans.get("1:1")!;
  const emberSquare = createColorFieldPlan({ width: 1080, height: 1080, palette: emberPalette });
  assert.notEqual(oceanSquare.seed, emberSquare.seed, "different covers/palettes receive different composition seeds");
  assert.notDeepEqual(
    oceanSquare.anchors.map(({ x, y, color }) => ({ x, y, color })),
    emberSquare.anchors.map(({ x, y, color }) => ({ x, y, color })),
    "different covers/palettes produce visibly different anchor compositions"
  );
  const alternateSignature = createColorFieldPlan({
    width: 1080,
    height: 1080,
    palette: oceanPalette,
    spatialPalette: { ...oceanSpatial, coverSignature: "fixture:ocean-cover:sha256-different" }
  });
  assert.notEqual(oceanSquare.seed, alternateSignature.seed, "cover identity disambiguates equal aggregate palettes");
  assert.notDeepEqual(oceanSquare.anchors, alternateSignature.anchors);
  const paletteWithEmbeddedAnalysis: ExtractedPalette = {
    ...oceanPalette,
    analysis: {
      version: 1,
      seed: oceanSpatial.coverSignature,
      sourceWidth: 1200,
      sourceHeight: 1200,
      sampleWidth: 80,
      sampleHeight: 80,
      visibleCoverage: 1,
      meanAlpha: 1,
      regions: oceanSpatial.regions.map((region, index) => ({
        id: `region-${index}`,
        color: region.color,
        area: region.weight,
        visibleShare: region.weight,
        meanAlpha: 1,
        relativeLuminance: relativeLuminance(region.color),
        perceptualLightness: 0.5,
        chroma: 0.1,
        hue: 200,
        salience: region.weight,
        centroid: region.centroid,
        bounds: {
          x: Math.max(0, region.centroid.x - (region.spread?.x ?? 0) / 2),
          y: Math.max(0, region.centroid.y - (region.spread?.y ?? 0) / 2),
          width: region.spread?.x ?? 0,
          height: region.spread?.y ?? 0
        },
        cells: []
      })),
      roles: {
        base: { role: "base", color: oceanPalette.dark, source: "perceptual-mix", anchor: { x: 0.5, y: 0.5 } },
        subject: { role: "subject", color: oceanPalette.primary, source: "region", regionId: "region-0", anchor: oceanSpatial.regions[0].centroid },
        transition: { role: "transition", color: oceanPalette.secondary!, source: "region", regionId: "region-1", anchor: oceanSpatial.regions[1].centroid },
        highlights: [{ role: "highlight", color: oceanPalette.accent!, source: "region", regionId: "region-2", anchor: oceanSpatial.regions[2].centroid }]
      }
    }
  };
  const embeddedAnalysisPlan = createColorFieldPlan({ width: 1080, height: 1080, palette: paletteWithEmbeddedAnalysis });
  assert.deepEqual(
    embeddedAnalysisPlan,
    oceanSquare,
    "the production ExtractedPalette.analysis contract feeds the same deterministic spatial field as the explicit adapter"
  );
  const movedSpatialRegion = createColorFieldPlan({
    width: 1080,
    height: 1080,
    palette: oceanPalette,
    spatialPalette: {
      ...oceanSpatial,
      regions: oceanSpatial.regions.map((region, index) =>
        index === 0
          ? {
            ...region,
            color: "#E48D4C",
            centroid: { x: 0.82, y: 0.7 },
            spread: { x: 0.64, y: 0.08 },
            weight: 0.7
          }
          : region
      )
    }
  });
  assert.equal(oceanSquare.seed, movedSpatialRegion.seed, "geometry changes do not masquerade as cover identity changes");
  assert.notDeepEqual(
    oceanSquare.anchors,
    movedSpatialRegion.anchors,
    "the adapter consumes upstream centroid, weight, spread, and preferred-color features"
  );

  // All cover types use the same tone and contrast rules. The nearest example
  // to the reported cover is a neutral field with a small lavender region.
  const coverCases = [
    { name: "white and lavender", colors: [[250, 249, 253], [190, 187, 223]], mainShare: 0.9, hue: [240, 300] },
    { name: "ivory and peach", colors: [[247, 235, 222], [222, 129, 96]], mainShare: 0.85, hue: [0, 60] },
    { name: "charcoal and blue", colors: [[14, 18, 27], [44, 87, 152]], mainShare: 0.7, hue: [190, 270] },
    { name: "saturated red", colors: [[233, 39, 47], [141, 20, 44]], mainShare: 0.7, hue: [330, 365] },
    { name: "muted gray and teal", colors: [[130, 126, 124], [143, 177, 191], [252, 252, 252]], mainShare: 0.55 },
    { name: "grayscale", colors: [[246, 246, 246], [22, 22, 22]], mainShare: 0.65, hue: [190, 260] },
    { name: "pure white", colors: [[255, 255, 255], [255, 255, 255]], mainShare: 1, hue: [190, 260] },
    { name: "pure black", colors: [[0, 0, 0], [0, 0, 0]], mainShare: 1, hue: [190, 260] },
    { name: "multicolor", colors: [[50, 91, 224], [243, 171, 59], [56, 196, 126]], mainShare: 0.55 }
  ];
  const observedMidtones = new Map<string, number>();
  for (const { name, colors, mainShare, hue } of coverCases) {
    const pixels = new Uint8ClampedArray(40 * 40 * 4);
    for (let index = 0; index < 1600; index++) {
      const x = index % 40 / 40;
      const color = x < mainShare ? colors[0] : colors[1 + Math.min(colors.length - 2, Math.floor((x - mainShare) / (1 - mainShare) * (colors.length - 1)))];
      pixels.set([...color, 255], index * 4);
    }
    const palette = analyzePalettePixels(pixels, 40, 40);
    for (const [width, height] of [[980, 1247], [1920, 1080]]) {
      for (const layoutSeed of [0, 58710, 99]) {
        const plan = createColorFieldPlan({ width, height, palette, layoutSeed });
        const samples = Array.from({ length: 81 }, (_, i) => sampleColorField(plan, (i % 9) / 8, Math.floor(i / 9) / 8));
        const luminances = samples.map(relativeLuminance);
        const max = Math.max(...luminances);
        const min = Math.min(...luminances);
        assert.ok(1.05 / (max + 0.05) >= 4.5, `${name}: white lyrics remain readable throughout the field`);
        assert.ok(max - min > 0.012, `${name}: field retains visible light and shade`);
        if (["ivory and peach", "grayscale", "muted gray and teal"].includes(name)) {
          const interior = samples.filter((_, i) => i % 9 >= 1 && i % 9 <= 7 && Math.floor(i / 9) >= 1 && Math.floor(i / 9) <= 7);
          const separation = Math.max(...interior.flatMap(color => interior.map(other => colorDistanceOklab(color, other))));
          assert.ok(separation > 0.07, `${name}: interior tones stay distinct after blending (${separation.toFixed(3)})`);
        }
        observedMidtones.set(name, relativeLuminance(samples[40]));
        if (hue) {
          const midtone = rgbToHsl(hexToRgb(samples[40]));
          const angle = midtone.h < hue[0] && hue[1] >= 360 ? midtone.h + 360 : midtone.h;
          assert.ok(midtone.s > 0.12 && angle >= hue[0] && angle <= hue[1], `${name}: representative hue stays visible (${samples[40]})`);
        }
      }
    }
  }
  assert.ok(observedMidtones.get("pure white")! > observedMidtones.get("pure black")! + 0.07,
    "bright and dark monochrome covers retain distinct exposure");

  const benchmarkStart = performance.now();
  let generatedCellCount = 0;
  for (let index = 0; index < 24; index += 1) {
    for (const [, width, height] of cases) {
      const plan = createColorFieldPlan({ width, height, palette: oceanPalette, spatialPalette: oceanSpatial });
      generatedCellCount += createColorFieldMesh(plan).cells.length;
    }
  }
  const benchmarkMs = performance.now() - benchmarkStart;
  // Wall-clock speed depends on runner load. Keep the measurement diagnostic;
  // geometry, cell budgets, and composition invariants above remain blocking.
  console.log(
    `Spatial color field tests passed: ${cases.length} geometries, issue #112 warm shares ${warmShares.map((share) => share.toFixed(3)).join("/")}, ${generatedCellCount} benchmark cells in ${benchmarkMs.toFixed(1)}ms.`
  );

  function assertPlanConstraints(plan: ColorFieldPlan, name: string) {
    const edgeNames = new Set(plan.anchors.map((anchor) => anchor.edge).filter(Boolean));
    assert.deepEqual(edgeNames, new Set(["top", "right", "bottom", "left"]), `${name} covers every edge`);

    const energy = plan.anchors.reduce((sum, anchor) => sum + anchor.energy, 0);
    assert.ok(Math.abs(energy - 1) < 1e-12, `${name} normalizes total energy`);
    assert.ok(Math.max(...plan.anchors.map((anchor) => anchor.energy)) < 0.2, `${name} prevents one dominant hotspot`);

    let nearestSpacing = Number.POSITIVE_INFINITY;
    let nearbyPairs = 0;
    let nearParallelPairs = 0;
    plan.anchors.forEach((anchor, index) => {
      let overlapCount = 0;
      plan.anchors.forEach((other, otherIndex) => {
        if (index === otherIndex) return;
        const distance = isotropicAnchorDistance(anchor, other, plan.aspect);
        nearestSpacing = Math.min(nearestSpacing, distance);
        if (supportsOverlap(anchor, other, plan.aspect, distance)) overlapCount += 1;
        if (otherIndex > index && distance < 1.45) {
          nearbyPairs += 1;
          if (angleDistance(anchor.angle, other.angle) < 12) nearParallelPairs += 1;
          if (distance < 0.82 && (anchor.familyId === null || other.familyId === null || anchor.familyId !== other.familyId)) {
            const colorDistance = colorDistanceOklab(anchor.color, other.color);
            assert.ok(
              colorDistance > 0.025,
              `${name} separates nearest ${anchor.color}/${other.color} anchors (${colorDistance.toFixed(4)} at ${distance.toFixed(3)})`
            );
          }
        }
      });
      assert.ok(overlapCount >= 2, `${name} keeps every support connected so it cannot form an isolated closed island`);
    });
    assert.ok(nearestSpacing >= 0.27, `${name} enforces useful isotropic anchor spacing`);
    assert.ok(nearParallelPairs / Math.max(1, nearbyPairs) < 0.18, `${name} suppresses parallel local flows`);

    const horizontalEnergy = [0, 0];
    const verticalEnergy = [0, 0];
    plan.anchors.forEach((anchor) => {
      horizontalEnergy[anchor.x < 0.5 ? 0 : 1] += anchor.energy;
      verticalEnergy[anchor.y < 0.5 ? 0 : 1] += anchor.energy;
    });
    assert.ok(Math.min(...horizontalEnergy) > 0.16, `${name} balances energy across left/right`);
    assert.ok(Math.min(...verticalEnergy) > 0.16, `${name} balances energy across top/bottom`);

    const interior = plan.anchors.filter((anchor) => anchor.edge === null);
    const shortAxis = interior.map((anchor) => plan.aspect >= 1 ? anchor.y : anchor.x);
    let alternatingRun = 0;
    let longestAlternatingRun = 0;
    let previousSign = 0;
    for (let index = 1; index < shortAxis.length; index += 1) {
      const sign = Math.sign(shortAxis[index] - shortAxis[index - 1]);
      alternatingRun = sign !== 0 && previousSign !== 0 && sign !== previousSign ? alternatingRun + 1 : 0;
      longestAlternatingRun = Math.max(longestAlternatingRun, alternatingRun);
      previousSign = sign;
    }
    assert.ok(longestAlternatingRun < 3, `${name} breaks repeated S-curve alternation`);
  }

  function assertFamilyBudgets(plan: ColorFieldPlan, name: string) {
    assert.ok(plan.families.length >= 2, `${name} exposes source-derived color families`);
    for (const family of plan.families) {
      const anchors = plan.anchors.filter((anchor) => anchor.familyId === family.id);
      const countShare = anchors.length / plan.anchors.length;
      const energyShare = anchors.reduce((sum, anchor) => sum + anchor.energy, 0);
      assert.ok(
        Math.abs(countShare - family.weight) <= 1 / plan.anchors.length + 1e-12,
        `${name}/${family.id} keeps anchor count within one slot of source share`
      );
      assert.ok(
        Math.abs(energyShare - family.weight) < 1e-12,
        `${name}/${family.id} preserves exact represented source energy`
      );
    }
    assert.ok(
      plan.anchors.filter((anchor) => anchor.edge !== null).every((anchor) => anchor.familyId !== null),
      `${name} gives every edge anchor a source-derived family preference`
    );
  }

  function sampleHueFamilyShares(plan: ColorFieldPlan, resolution: number) {
    const counts = { cool: 0, warm: 0, neutral: 0, green: 0 };
    for (let row = 0; row < resolution; row += 1) {
      for (let column = 0; column < resolution; column += 1) {
        const { h, s } = rgbToHsl(hexToRgb(sampleColorField(
          plan,
          (column + 0.5) / resolution,
          (row + 0.5) / resolution
        )));
        if (s < 0.12) counts.neutral += 1;
        else if (h < 100 || h >= 300) counts.warm += 1;
        else if (h >= 150 && h < 300) counts.cool += 1;
        else counts.green += 1;
      }
    }
    const total = resolution * resolution;
    return {
      cool: counts.cool / total,
      warm: counts.warm / total,
      neutral: counts.neutral / total,
      green: counts.green / total
    };
  }

  function assertContinuousSampling(plan: ColorFieldPlan, name: string) {
    const columns = Math.ceil(18 * Math.max(1, plan.aspect));
    const rows = Math.ceil(18 * Math.max(1, 1 / plan.aspect));
    let largestNeighborDelta = 0;
    let isolatedLuminanceExtrema = 0;
    const luminanceGrid = Array.from({ length: rows + 1 }, (_, row) =>
      Array.from({ length: columns + 1 }, (_, column) =>
        relativeLuminance(sampleColorField(plan, column / columns, row / rows))
      )
    );
    for (let row = 0; row <= rows; row += 1) {
      for (let column = 0; column <= columns; column += 1) {
        const color = sampleColorField(plan, column / columns, row / rows);
        if (column < columns) {
          largestNeighborDelta = Math.max(
            largestNeighborDelta,
            colorDistanceOklab(color, sampleColorField(plan, (column + 1) / columns, row / rows))
          );
        }
        if (row < rows) {
          largestNeighborDelta = Math.max(
            largestNeighborDelta,
            colorDistanceOklab(color, sampleColorField(plan, column / columns, (row + 1) / rows))
          );
        }
        if (row > 0 && row < rows && column > 0 && column < columns) {
          const current = luminanceGrid[row][column];
          const neighbors = [
            luminanceGrid[row - 1][column],
            luminanceGrid[row + 1][column],
            luminanceGrid[row][column - 1],
            luminanceGrid[row][column + 1]
          ];
          const isPeak = neighbors.every((value) => current - value > 0.006);
          const isBasin = neighbors.every((value) => value - current > 0.006);
          if (isPeak || isBasin) isolatedLuminanceExtrema += 1;
        }
      }
    }
    assert.ok(largestNeighborDelta < 0.095, `${name} has no contour-sized jump (${largestNeighborDelta.toFixed(4)})`);
    assert.equal(isolatedLuminanceExtrema, 0, `${name} has no isolated luminance peak/basin that can close a contour`);
  }

  function angleDistance(first: number, second: number) {
    const difference = Math.abs(first - second) % 180;
    return Math.min(difference, 180 - difference);
  }

  function supportsOverlap(
    first: ColorFieldPlan["anchors"][number],
    second: ColorFieldPlan["anchors"][number],
    aspect: number,
    distance: number
  ) {
    const dx = (second.x - first.x) * Math.max(1, aspect);
    const dy = (second.y - first.y) * Math.max(1, 1 / aspect);
    const direction = (Math.atan2(dy, dx) * 180) / Math.PI;
    return distance <= directionalRadius(first, direction) + directionalRadius(second, direction + 180);
  }

  function directionalRadius(anchor: ColorFieldPlan["anchors"][number], direction: number) {
    const radians = ((direction - anchor.angle) * Math.PI) / 180;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    return 1 / Math.sqrt(
      (cosine * cosine) / (anchor.radiusMajor * anchor.radiusMajor) +
      (sine * sine) / (anchor.radiusMinor * anchor.radiusMinor)
    );
  }

  // Verify multiple simultaneously mounted PaletteBackground instances (e.g. visible preview + off-screen ExportCardHost)
  // emit unique SVG filter IDs and each <g filter="url(#...)"> references its own <filter id="...">.
  {
    Object.assign(globalThis, { React });
    const sharedProps = {
      width: 1080,
      height: 1350,
      layoutSeed: 7,
      palette: DEFAULT_PALETTE
    };
    const markup = renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(PaletteBackground, sharedProps),
        React.createElement(PaletteBackground, sharedProps)
      )
    );
    const filterIds = Array.from(markup.matchAll(/<filter[^>]*\sid="([^"]+)"/g), (match) => match[1]);
    const filterRefs = Array.from(markup.matchAll(/<g[^>]*\sfilter="url\(#([^)]+)\)"/g), (match) => match[1]);
    assert.equal(filterIds.length, 2, "two mounted PaletteBackground instances emit two SVG filter elements");
    assert.equal(new Set(filterIds).size, 2, "identical PaletteBackground props must not collide on SVG filter id");
    assert.deepEqual(filterRefs, filterIds, "each <g> filter url(#...) must match its paired <filter id>");
    for (const id of filterIds) {
      assert.match(id, /^palette-field-soften-[0-9a-f]+-[a-zA-Z0-9_-]+$/, "filter id keeps safe SVG/CSS identifier syntax");
    }
  }
});

test("background-composition", async () => {
  // Keep the palette/ratio/content/grid fixture matrix on the production renderer.
  // The retired readability simulator cannot stand in for actual card output.
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
  type RatioFixture = {
    id: string;
    layoutMode: "portrait" | "landscape";
    ratio: CardRatio;
    width: number;
    height: number;
  };

  const ratioFixtures: RatioFixture[] = [
    { id: "1:1", layoutMode: "portrait", ratio: "1:1", width: 1080, height: 1080 },
    { id: "4:5", layoutMode: "portrait", ratio: "4:5", width: 1080, height: 1350 },
    { id: "9:16", layoutMode: "portrait", ratio: "9:16", width: 1080, height: 1920 },
    { id: "16:9", layoutMode: "landscape", ratio: "16:9", width: 1920, height: 1080 },
    { id: "21:9", layoutMode: "landscape", ratio: "21:9", width: 2520, height: 1080 },
    { id: "super-long", layoutMode: "portrait", ratio: "custom", width: 1080, height: 4200 }
  ];

  const paletteFixtures: Array<{
    id: string;
    palette: ExtractedPalette;
    artwork: CoverArtworkAnalysis;
  }> = [
    {
      id: "colorful",
      palette: DEFAULT_PALETTE,
      artwork: artwork(false)
    },
    {
      id: "low-saturation",
      palette: palette({
        colors: ["#667085", "#7B8493", "#9AA0A8", "#242A32", "#E5E7EB", "#6B7280"],
        primary: "#667085",
        secondary: "#7B8493",
        accent: "#9AA0A8",
        dark: "#242A32",
        light: "#E5E7EB",
        muted: "#6B7280",
        averageLuminance: 0.31,
        averageSaturation: 0.09,
        hueVariance: 0.05,
        kind: "low-variance"
      }),
      artwork: artwork(false)
    },
    {
      id: "monochrome",
      palette: palette({
        colors: ["#575757", "#777777", "#A0A0A0", "#171717", "#EEEEEE", "#686868"],
        primary: "#575757",
        secondary: "#777777",
        accent: "#A0A0A0",
        dark: "#171717",
        light: "#EEEEEE",
        muted: "#686868",
        averageLuminance: 0.27,
        averageSaturation: 0,
        hueVariance: 0,
        kind: "monochrome"
      }),
      artwork: artwork(false)
    },
    {
      id: "local-high-saturation",
      palette: palette({
        colors: ["#FF2D95", "#17406D", "#23D5AB", "#11162A", "#F7F7F0", "#525B72"],
        primary: "#FF2D95",
        secondary: "#17406D",
        accent: "#23D5AB",
        dark: "#11162A",
        light: "#F7F7F0",
        muted: "#525B72",
        averageLuminance: 0.29,
        averageSaturation: 0.64,
        hueVariance: 0.48,
        kind: "colorful"
      }),
      artwork: artwork(false)
    },
    {
      id: "transparent-cover",
      palette: palette({
        colors: ["#4F46E5", "#0EA5E9", "#F59E0B", "#111827", "#F8FAFC", "#64748B"],
        primary: "#4F46E5",
        secondary: "#0EA5E9",
        accent: "#F59E0B",
        dark: "#111827",
        light: "#F8FAFC",
        muted: "#64748B",
        averageLuminance: 0.34,
        averageSaturation: 0.55,
        hueVariance: 0.37,
        kind: "colorful"
      }),
      artwork: artwork(true)
    }
  ];

  const song = {
    source: "apple" as const,
    title: "Card Layout Fixture",
    artist: "Palette Matrix",
    album: "Renderer Fixture",
    explicit: false,
    originalCoverUrl: "fixture://cover",
    coverUrl: "fixture://cover",
    proxiedCoverUrl: "fixture://cover",
    originalUrl: "fixture://song"
  };

  let matrixCases = 0;
  for (const paletteFixture of paletteFixtures) {
    for (const ratioFixture of ratioFixtures) {
      for (const contentMode of ["lyrics", "instrumental"] as const) {
        for (const showFineGrid of [false, true]) {
          let style = createStyle(ratioFixture, paletteFixture.palette, contentMode, showFineGrid);
          if (style.layoutMode === "landscape") {
            const landscapePlan = createLandscapeLayoutPlan({
              measurementKey: ratioFixture.id + "-" + contentMode + "-" + showFineGrid,
              settings: { autoLyricsWidth: false, lyricsWidth: ratioFixture.width > 2000 ? 1200 : 880,
                autoHeight: false, requestedHeight: ratioFixture.height },
              left: { coverWidth: 480, coverHeight: 480, metadataWidth: 480, metadataHeight: 250,
                accessoriesWidth: 480, accessoriesHeight: 72 },
              lyricsCandidates: [{ lyricsWidth: ratioFixture.width > 2000 ? 1200 : 880, naturalHeight: 680,
                lines: [{ key: "lyric:0", kind: "lyric", visualLineCount: 1, lastLineFill: 0.7,
                  averageLineFill: 0.7, severeOrphan: false, horizontalOverflow: false }] }]
            });
            assert.ok(landscapePlan, ratioFixture.id + " produces a measured landscape plan");
            style = { ...style, ratio: "custom", landscapePlan };
          }
          const label = paletteFixture.id + "/" + ratioFixture.id + "/" + contentMode + "/grid-" + showFineGrid;
          const size = getCardSize(style);
          const $ = load(renderToStaticMarkup(createElement(LyricCard, {
            song, lyricDocument: defaultState.lyricDocument, style, coverArtwork: paletteFixture.artwork
          })));
          const card = $('[data-export-card="true"]');
          assert.equal(card.length, 1, label + " renders one export card");
          assert.equal(cssNumber(card.attr("style"), "width"), size.width, label + " preserves canvas width");
          assert.equal(cssNumber(card.attr("style"), "height"), size.height, label + " preserves canvas height");
          assert.equal($('[data-card-fine-grid="true"]').length, Number(showFineGrid && contentMode === "lyrics"), label + " obeys the mode's grid contract");
          assert.equal($('[data-local-readability-layer="true"]').length, 0, label + " uses the current per-glyph depth");
          const safe = $('[data-card-safe]').attr("style");
          const left = cssNumber(safe, "left"), top = cssNumber(safe, "top");
          const width = cssNumber(safe, "width"), height = cssNumber(safe, "height");
          assert.ok(left >= 0 && top >= 0 && width > 0 && height > 0, label + " has a nonempty safe region");
          assert.ok(left + width <= size.width && top + height <= size.height, label + " keeps safe bounds in the canvas");
          if (contentMode === "instrumental") {
            assert.equal($('[data-palette-field]').length, 0, label + " has a stable solid bottom");
            assert.ok($('[data-solid-background]').attr("style")?.includes(resolveSolidColor(style)), label + " reuses the existing colour recommendation");
          } else {
            const field = createColorFieldPlan({ width: size.width, height: size.height, palette: paletteFixture.palette });
            assert.equal($('[data-palette-field]').attr("data-palette-field"), field.topology, label + " uses the production palette topology");
            assert.equal($('[data-palette-field]').attr("data-palette-field-seed"), String(field.seed), label + " keeps deterministic palette output");
          }
          matrixCases++;
        }
      }
    }
  }
  console.log(JSON.stringify({ ok: true, matrixCases, palettes: paletteFixtures.length, ratios: ratioFixtures.length,
    contentModes: 2, fineGridStates: 2, renderer: "LyricCard" }, null, 2));

  function cssNumber(style: string | undefined, property: string) {
    const value = style?.split(";").find((declaration) => declaration.startsWith(property + ":"))?.split(":")[1];
    const number = Number.parseFloat(value ?? "");
    assert.ok(Number.isFinite(number), property + " must be a finite rendered dimension");
    return number;
  }

  function createStyle(
    fixture: RatioFixture,
    extractedPalette: ExtractedPalette,
    contentMode: "lyrics" | "instrumental",
    showFineGrid: boolean
  ): CardStyle {
    return normalizeCardStyle({
      ...defaultState.style,
      layoutMode: fixture.layoutMode,
      ratio: fixture.ratio,
      width: fixture.width,
      height: fixture.height,
      autoWidth: false,
      autoHeight: false,
      contentMode,
      extractedPalette,
      showFineGrid,
      showCover: true,
      showSongInfo: true,
      showAlbumName: true,
      showGeneratedWatermark: true,
      showSharedBy: true,
      sharedByText: "Fixture",
    });
  }

  function artwork(hasTransparency: boolean): CoverArtworkAnalysis {
    return {
      sourceUrl: "fixture://cover",
      naturalWidth: 1200,
      naturalHeight: 802,
      aspectRatio: 1200 / 802,
      hasTransparency,
      status: "ready"
    };
  }

  function palette(input: Omit<ExtractedPalette, "isLightCover">): ExtractedPalette {
    return { ...input, isLightCover: input.averageLuminance > 0.5 };
  }
});

test("light-acrylic-contrast", async () => {
  const backdropMatrix = [
    { name: "black", color: "#000000" },
    { name: "white", color: "#FFFFFF" },
    { name: "red", color: "#FF0000" },
    { name: "green", color: "#00FF00" },
    { name: "blue", color: "#0000FF" },
    { name: "dark gray", color: "#1F2937" },
    { name: "mid gray", color: "#64748B" },
    { name: "light", color: "#E2E8F0" }
  ] as const;

  // Acrylic surfaces are composited against representative desktop backdrops
  // before contrast is measured; checking token colors alone would overstate it.
  for (const backdrop of backdropMatrix) {
    const windowBase = compositeHexColors(
      LIGHT_ACRYLIC_CONTRAST_FLOOR.windowBase.color,
      backdrop.color,
      LIGHT_ACRYLIC_CONTRAST_FLOOR.windowBase.opacity
    );
    const panel = compositeHexColors(
      LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.panel.color,
      windowBase,
      LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.panel.opacity
    );
    const surfaces = {
      window: windowBase,
      panel,
      input: compositeHexColors(
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.input.color,
        panel,
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.input.opacity
      ),
      button: compositeHexColors(
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.button.color,
        panel,
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.button.opacity
      ),
      elevated: compositeHexColors(
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.elevated.color,
        windowBase,
        LIGHT_ACRYLIC_CONTRAST_FLOOR.surfaces.elevated.opacity
      )
    };

    for (const [surfaceName, surfaceColor] of Object.entries(surfaces)) {
      for (const [textName, textColor] of Object.entries(LIGHT_ACRYLIC_CONTRAST_FLOOR.text)) {
        assert.ok(
          getContrastRatio(textColor, surfaceColor) >= 4.5,
          `${textName} text meets 4.5:1 on ${backdrop.name} ${surfaceName} (${textColor} on ${surfaceColor})`
        );
      }
    }

    for (const controlName of ["input", "button"] as const) {
      const surfaceColor = surfaces[controlName];
      const boundaryColor = compositeHexColors(
        LIGHT_ACRYLIC_CONTRAST_FLOOR.controlBorder.color,
        surfaceColor,
        LIGHT_ACRYLIC_CONTRAST_FLOOR.controlBorder.opacity
      );
      assert.ok(
        getContrastRatio(boundaryColor, surfaceColor) >= 3,
        `${controlName} boundary meets 3:1 on ${backdrop.name} (${boundaryColor} on ${surfaceColor})`
      );
    }
  }

  // All RGB backgrounds are bounded by black/white; saturated primaries catch channel assumptions.
  // Theme accents can also be arbitrary, including black and white.
  for (const accent of ["#000000", "#FFFFFF", "#EF4444", "#EAB308", "#22C55E", "#3B82F6", "#7C3AED"]) {
    for (const surface of [
      compositeHexColors(accent, "#F1F5F9", 0.16),
      compositeHexColors(accent, "#E2E8F0", 0.12)
    ]) {
      for (const color of Object.values(LIGHT_ACRYLIC_CONTRAST_FLOOR.text)) {
        assert.ok(getContrastRatio(color, surface) >= 4.5, "selected and hovered text stays readable for every accent");
      }
    }
  }

  for (const [foreground, background] of [["#166534", "#F0FDF4"], ["#92400E", "#FFFBEB"], ["#9F1239", "#FFF1F2"]]) {
    assert.ok(getContrastRatio(foreground, compositeHexColors(background, "#000000", 0.98)) >= 4.5, "notification tones remain readable");
  }

  const lightAcrylicTokens = resolveEditorThemeTokens({
    userSettings: normalizeUserSettings({ uiTheme: "light-acrylic" })
  });
  assert.ok(getContrastRatio(lightAcrylicTokens.uiTextTokens.primary, "#F8FAFC") >= 4.5);

  const darkAcrylicTokens = resolveEditorThemeTokens({
    userSettings: normalizeUserSettings({ uiTheme: "dark-acrylic" })
  });
  assert.equal(darkAcrylicTokens.uiTextTokens.primary, "#FFFFFF", "dark acrylic keeps its light foreground");

  // Filled actions and switch icons must remain legible for custom/album accents,
  // including yellow, white and black, independently of the surrounding theme.
  for (const uiTheme of ["dark", "light", "dark-acrylic", "light-acrylic"] as const) {
    for (const accent of ["#000000", "#FFFFFF", "#EF4444", "#F97316", "#EAB308", "#22C55E", "#3B82F6", "#7C3AED"]) {
      for (const uiAccentMode of ["custom", "album-dynamic"] as const) {
        const tokens = resolveEditorThemeTokens({
          userSettings: normalizeUserSettings({ uiTheme, uiAccentMode, uiCustomAccentColor: accent }),
          palette: { ...DEFAULT_PALETTE, primary: accent }
        });
        const foreground = tokens.resolvedThemeTokens["--control-on-accent"];
        assert.ok(getContrastRatio(foreground, tokens.themeAccent) >= 4.5, `${uiTheme} ${accent}: filled action text`);
        const hoverColor = tokens.resolvedThemeTokens["--control-accent-hover"];
        assert.ok(getContrastRatio(foreground, hoverColor) >= 4.5, `${uiTheme} ${accent}: hovered action text`);
      }
    }
  }

  console.log(JSON.stringify({ ok: true, backdropCases: backdropMatrix.length, checkedSurfaces: 5 }, null, 2));
});

test("v34-layout-grid", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  const baseStyle: CardStyle = {
    backgroundMode: "palette",
    layoutMode: "portrait",
    ratio: "custom",
    width: 1040,
    height: 1400,
    autoWidth: false,
    autoHeight: true,
    font: "sans-heavy",
    customFontEnabled: false,
    customFontFamily: "",
    lyricFontSize: 60,
    lineHeight: 1.8,
    align: "center",
    textColorMode: "auto",
    textColorPreset: "white",
    customTextColor: "#FFFFFF",
    resolvedTextColor: "#FFFFFF",
    translationEnabled: true,
    translationText: "translation",
    translationScale: 0.75,
    allowMultiLineTitle: false,
    contentMode: "lyrics",
    instrumentalText: "Instrumental Track",
    showCover: true,
    showSongInfo: true,
    showAlbumName: true,
    showGeneratedWatermark: true,
    showSharedBy: true,
    sharedByText: "Shared by Test",
    showWatermark: true,
    showFineGrid: false,
    fineGridDensity: "medium",
    coverCropScale: 1,
    watermark: "Qrzzzz/lyrics-card-generator"
  };

  // Instrumental presentation extends downward, but authored translation must survive.
  const normalizedInstrumental = normalizeInstrumentalLayout({
    ...baseStyle,
    contentMode: "instrumental",
    layoutMode: "landscape",
    ratio: "16:9",
    width: 1920,
    height: 1080,
    autoHeight: true
  });

  assert.equal(normalizedInstrumental.contentMode, "instrumental");
  assert.equal(normalizedInstrumental.layoutMode, "portrait");
  assert.equal(normalizedInstrumental.ratio, "custom");
  assert.equal(normalizedInstrumental.width, 1080);
  assert.equal(normalizedInstrumental.height, 1512);
  assert.equal(normalizedInstrumental.autoHeight, false);
  assert.equal(normalizedInstrumental.translationEnabled, false);
  assert.equal(normalizedInstrumental.translationText, "translation");

  const lyricsLandscape = normalizeInstrumentalLayout({
    ...baseStyle,
    contentMode: "lyrics",
    layoutMode: "landscape",
    ratio: "16:9",
    width: 1920,
    height: 1080,
    autoHeight: false
  });

  assert.equal(lyricsLandscape.layoutMode, "landscape");
  assert.equal(lyricsLandscape.ratio, "16:9");
  assert.equal(lyricsLandscape.width, 1920);
  assert.equal(lyricsLandscape.height, 1080);

  assert.equal(defaultState.style.showFineGrid, false);
  assert.equal(defaultState.style.fineGridDensity, "medium");
  assert.equal(defaultState.style.showAlbumName, true);
  assert.equal(defaultState.style.layoutMode, "portrait");
  assert.equal(defaultState.style.ratio, "custom");
  assert.equal(defaultState.style.autoWidth, true, "new portrait custom cards enable automatic width");
  assert.equal(defaultState.style.autoHeight, true);
  assert.equal(defaultState.style.landscapeLayout?.autoLyricsWidth, true);
  assert.equal(defaultState.style.landscapeLayout?.autoHeight, true);
  assert.equal(defaultState.lastPortraitSize?.autoWidth, true, "new portrait history keeps automatic width enabled");
  assert.equal(defaultState.lastPortraitCustomSize?.autoWidth, true, "new custom history keeps automatic width enabled");
  assert.equal(defaultState.style.textColorMode, "auto");
  assert.equal(defaultState.style.textColorPreset, "white");
  assert.equal(defaultState.style.resolvedTextColor, FIXED_WHITE_TEXT_COLOR);
  assert.equal(defaultState.style.coverCropScale, FIXED_COVER_CROP_SCALE);

  const portraitStart: AppState = {
    ...defaultState,
    style: {
      ...defaultState.style,
      layoutMode: "portrait",
      ratio: "custom",
      width: 1040,
      height: 1080,
      autoHeight: true
    },
    lastPortraitSize: {
      ratio: "custom",
      width: 1040,
      height: 1080,
      autoHeight: true
    },
    lastLandscapeSize: undefined
  };
  const landscapeDefault = applyEditorStyleChange(portraitStart, {
    ...portraitStart.style,
    layoutMode: "landscape"
  });
  assert.deepEqual(
    {
      layoutMode: landscapeDefault.style.layoutMode,
      ratio: landscapeDefault.style.ratio,
      width: landscapeDefault.style.width,
      height: landscapeDefault.style.height,
      autoHeight: landscapeDefault.style.autoHeight
    },
    {
      layoutMode: "landscape",
      ratio: "custom",
      width: PRESET_CARD_SIZES["16:9"].width,
      height: PRESET_CARD_SIZES["16:9"].height,
      autoHeight: true
    }
  );

  const portraitRestored = applyEditorStyleChange(landscapeDefault, {
    ...landscapeDefault.style,
    layoutMode: "portrait"
  });
  assert.deepEqual(
    {
      layoutMode: portraitRestored.style.layoutMode,
      ratio: portraitRestored.style.ratio,
      width: portraitRestored.style.width,
      height: portraitRestored.style.height,
      autoHeight: portraitRestored.style.autoHeight
    },
    {
      layoutMode: "portrait",
      ratio: "custom",
      width: 1040,
      height: 1080,
      autoHeight: true
    }
  );
  assert.deepEqual(getCardSize(portraitRestored.style), { width: 1040, height: 1080 });
  assert.notDeepEqual(getCardSize(portraitRestored.style), PRESET_CARD_SIZES["4:5"]);

  const landscapeRestored = applyEditorStyleChange(portraitRestored, {
    ...portraitRestored.style,
    layoutMode: "landscape"
  });
  assert.equal(landscapeRestored.style.ratio, "custom");
  assert.deepEqual(getCardSize(landscapeRestored.style), PRESET_CARD_SIZES["16:9"]);

  const landscapeWide = applyEditorStyleChange(landscapeRestored, {
    ...landscapeRestored.style,
    ratio: "21:9",
    width: PRESET_CARD_SIZES["21:9"].width,
    height: PRESET_CARD_SIZES["21:9"].height,
    autoHeight: false
  });
  const portraitAfterWide = applyEditorStyleChange(landscapeWide, {
    ...landscapeWide.style,
    layoutMode: "portrait"
  });
  const landscapeWideRestored = applyEditorStyleChange(portraitAfterWide, {
    ...portraitAfterWide.style,
    layoutMode: "landscape"
  });
  assert.equal(landscapeWideRestored.style.layoutMode, "landscape");
  assert.equal(landscapeWideRestored.style.ratio, "custom", "obsolete landscape presets normalize to free layout");
  assert.equal(landscapeWideRestored.style.landscapeLayout?.autoLyricsWidth, true);

  const portraitWithoutHistory = applyEditorStyleChange(
    { ...landscapeWide, lastPortraitSize: undefined },
    { ...landscapeWide.style, layoutMode: "portrait" }
  );
  assert.equal(portraitWithoutHistory.style.autoWidth, true, "missing portrait history uses the new automatic-width default");
  assert.deepEqual(
    {
      layoutMode: portraitWithoutHistory.style.layoutMode,
      ratio: portraitWithoutHistory.style.ratio,
      width: portraitWithoutHistory.style.width,
      height: portraitWithoutHistory.style.height,
      autoHeight: portraitWithoutHistory.style.autoHeight
    },
    {
      layoutMode: "portrait",
      ratio: "custom",
      width: 1040,
      height: 1080,
      autoHeight: true
    }
  );

  const legacyPortraitWithoutAutoWidth = applyEditorStyleChange(
    {
      ...landscapeWide,
      lastPortraitSize: {
        ratio: "custom",
        width: 980,
        height: 1200,
        autoHeight: true
      }
    },
    { ...landscapeWide.style, layoutMode: "portrait" }
  );
  assert.equal(
    legacyPortraitWithoutAutoWidth.style.autoWidth,
    false,
    "legacy portrait history without the field remains manual"
  );

  const invalidPortraitRatioSize = getCardSize({
    ...portraitRestored.style,
    ratio: "16:9",
    width: 1000,
    height: 1200
  });
  assert.deepEqual(invalidPortraitRatioSize, { width: 1000, height: 1200 });
  assert.notDeepEqual(invalidPortraitRatioSize, PRESET_CARD_SIZES["4:5"]);

  const legacyInvalidPortraitState: AppState = {
    ...portraitRestored,
    style: {
      ...portraitRestored.style,
      ratio: "16:9",
      width: PRESET_CARD_SIZES["16:9"].width,
      height: PRESET_CARD_SIZES["16:9"].height,
      autoHeight: false
    }
  };
  const canonicalPortraitState = applyEditorStyleChange(legacyInvalidPortraitState, {
    ...legacyInvalidPortraitState.style,
    lyricFontSize: legacyInvalidPortraitState.style.lyricFontSize + 1
  });
  assert.deepEqual(
    {
      layoutMode: canonicalPortraitState.style.layoutMode,
      ratio: canonicalPortraitState.style.ratio,
      width: canonicalPortraitState.style.width,
      height: canonicalPortraitState.style.height,
      autoHeight: canonicalPortraitState.style.autoHeight
    },
    {
      layoutMode: "portrait",
      ratio: "custom",
      width: 1040,
      height: 1080,
      autoHeight: true
    }
  );
  assert.deepEqual(getCardSize(canonicalPortraitState.style), { width: 1040, height: 1080 });
  assert.notDeepEqual(getCardSize(canonicalPortraitState.style), PRESET_CARD_SIZES["4:5"]);
  assert.equal(
    getCardSize({ ...baseStyle, height: 200, autoHeight: true }).height,
    AUTO_HEIGHT_MIN,
    "automatic height may compact below the manual canvas minimum"
  );
  assert.equal(
    getCardSize({ ...baseStyle, height: 200, autoHeight: false }).height,
    720,
    "manual canvas height retains its existing minimum"
  );

  const normalizedLegacyAuto = normalizeCardStyle({
    ...baseStyle,
    textColorMode: "auto",
    textColorPreset: "black",
    resolvedTextColor: "#111111",
    coverCropScale: 1.72
  });
  assert.equal(normalizedLegacyAuto.textColorMode, "auto");
  assert.equal(normalizedLegacyAuto.textColorPreset, "white");
  assert.equal(normalizedLegacyAuto.resolvedTextColor, FIXED_WHITE_TEXT_COLOR);
  assert.equal(normalizedLegacyAuto.coverCropScale, FIXED_COVER_CROP_SCALE);

  const normalizedLegacyPreset = normalizeCardStyle({
    ...baseStyle,
    textColorMode: "preset",
    textColorPreset: "softGold",
    resolvedTextColor: "#E7D7A1"
  });
  assert.equal(normalizedLegacyPreset.textColorPreset, "white");
  assert.equal(normalizedLegacyPreset.resolvedTextColor, FIXED_WHITE_TEXT_COLOR);

  const normalizedCustomColor = normalizeCardStyle({
    ...baseStyle,
    textColorMode: "custom",
    customTextColor: "#AABBCC",
    resolvedTextColor: "#000000",
    coverCropScale: 1.5
  });
  assert.equal(normalizedCustomColor.textColorMode, "custom");
  assert.equal(normalizedCustomColor.customTextColor, "#AABBCC");
  assert.equal(normalizedCustomColor.resolvedTextColor, "#AABBCC");
  assert.equal(normalizedCustomColor.coverCropScale, FIXED_COVER_CROP_SCALE);

  const staleLandscapePlan = {
    version: 1 as const,
    measurementKey: "stale-persisted-measurement",
    canvas: { width: 10, height: 10 },
    safeRect: { x: 0, y: 0, width: 10, height: 10 },
    leftColumnRect: { x: 0, y: 0, width: 4, height: 10 },
    coverRect: { x: 0, y: 0, width: 4, height: 4 },
    metadataRect: { x: 0, y: 4, width: 4, height: 2 },
    lyricsRect: { x: 6, y: 0, width: 4, height: 10 },
    lyricsNaturalHeight: 10,
    leftScale: 1,
    flexibleGap: 0,
    score: 0
  };
  const migratedLegacyLandscape = normalizeCardStyle({
    ...baseStyle,
    layoutMode: "landscape",
    ratio: "21:9",
    showCover: false,
    showSongInfo: false,
    landscapePlan: staleLandscapePlan
  });
  assert.equal(migratedLegacyLandscape.ratio, "custom", "legacy landscape ratios migrate to free layout");
  assert.equal(migratedLegacyLandscape.showCover, true, "landscape cover is mandatory after migration");
  assert.equal(migratedLegacyLandscape.showSongInfo, true, "song information is mandatory after migration");
  assert.equal(migratedLegacyLandscape.landscapePlan, undefined, "persisted derived plans are discarded");
  assert.equal(
    normalizeCardStyle({ ...baseStyle, showSongInfo: false }).showSongInfo,
    true,
    "portrait legacy state also migrates hidden song information to visible"
  );
  assert.equal(
    normalizeCardStyle({ ...baseStyle, showCover: false }).showCover,
    false,
    "portrait retains its independent cover visibility setting"
  );
  assert.equal(
    normalizeCardStyle(
      { ...baseStyle, layoutMode: "landscape", landscapePlan: staleLandscapePlan },
      { preserveDerivedLandscapePlan: true }
    ).landscapePlan?.measurementKey,
    staleLandscapePlan.measurementKey,
    "only the live render path may explicitly retain a derived plan"
  );
  const rawStalePlanState: AppState = {
    ...defaultState,
    style: {
      ...defaultState.style,
      layoutMode: "landscape",
      ratio: "custom",
      landscapePlan: staleLandscapePlan
    }
  };
  assert.equal(hasCurrentLandscapePlan(rawStalePlanState), false, "stale plans never reach preview/export render state");
  assert.throws(
    () => createExportSnapshot(rawStalePlanState, 2, 1),
    /measurement is stale/,
    "immutable export snapshots reject a plan from different content"
  );

  assert.equal(defaultState.style.lineHeight, DEFAULT_LYRIC_LINE_HEIGHT, "new documents use the 1.8 line-height default");
  assert.equal(defaultState.style.allowMultiLineTitle, false, "new documents keep title wrapping opt-in");
  assert.equal(LYRIC_LINE_HEIGHT_MIN, 1.5);
  assert.equal(LYRIC_LINE_HEIGHT_MAX, 2.1);
  assert.equal(LYRIC_LINE_HEIGHT_STEP, 0.05);
  assert.equal(
    normalizeCardStyle({ ...baseStyle, lineHeight: 1.1 }).lineHeight,
    LYRIC_LINE_HEIGHT_MIN,
    "legacy line heights clamp to the new lower bound"
  );
  assert.equal(
    normalizeCardStyle({ ...baseStyle, lineHeight: 2.4 }).lineHeight,
    LYRIC_LINE_HEIGHT_MAX,
    "oversized line heights clamp to the new upper bound"
  );
  assert.equal(
    normalizeCardStyle({ ...baseStyle, lineHeight: 1.83 }).lineHeight,
    1.85,
    "legacy off-step line heights snap to the nearest supported step"
  );
  assert.equal(
    normalizeCardStyle({ ...baseStyle, lineHeight: Number.NaN }).lineHeight,
    DEFAULT_LYRIC_LINE_HEIGHT,
    "invalid line heights recover to the default"
  );

  const expectedTextDesignTitles: Record<Locale, string> = {
    zh: "文字与排版",
    "zh-TW": "文字與排版",
    en: "Text & typography",
    fr: "Texte et typographie",
    ja: "文字と組版",
    es: "Texto y tipografía"
  };
  for (const [locale, title] of Object.entries(expectedTextDesignTitles) as Array<[Locale, string]>) {
    assert.equal(messages[locale]["step.fontScheme"], title, `${locale} text-design step title`);
    assert.ok(messages[locale].fontSchemeDescription.trim(), `${locale} text-design description`);
    assert.ok(messages[locale].pureWhite.trim(), `${locale} white color label`);
  }

  assert.deepEqual(BACKGROUND_GRID_SIZE_BY_DENSITY, {
    sparse: 72,
    medium: 56,
    dense: 40
  });
  assert.equal(resolveBackgroundGridDensity(undefined), "medium");
  assert.equal(resolveBackgroundGridDensity("sparse"), "sparse");

  console.log(JSON.stringify({ ok: true, v34LayoutGridTests: 81 }, null, 2));

  }
  await runWithLoadedLocales();
});

test("artwork-geometry", async () => {
  const sourceUrl = "https://example.test/artwork.png";
  const square = artwork(1200, 1200);
  const horizontal = artwork(1200, 802);
  const vertical = artwork(879, 1200);

  for (const [width, height] of [[1200, 1200], [1200, 802], [879, 1200]]) {
    for (const canvasHeight of [1350, 1680]) {
      const extension = getInstrumentalCoverGeometry(width, height, 1080, canvasHeight);
      assert.equal(extension.fadeStart, extension.artworkHeight * 0.88, "softening starts near the lower edge inside the cover");
      assert.ok(extension.fadeEnd > extension.artworkHeight && extension.fadeEnd <= canvasHeight);
      assert.ok(extension.fadeStart < extension.fadeEnd);
      assert.ok(extension.artworkX >= 0 && extension.artworkX + extension.artworkWidth <= 1080);
      assert.ok(Math.abs(extension.artworkWidth / extension.artworkHeight - width / height) < 1e-12,
        "the complete cover retains its natural aspect ratio");
      assert.ok(extension.sampleHeight <= extension.artworkHeight * 0.10);
      assert.ok(extension.blurRadius >= 64, "the boundary has a large soft blur");
    }
  }
  const instrumentalRect = { x: 0, y: 0, ...INSTRUMENTAL_CARD_SIZE };
  const instrumentalDesign = getInstrumentalDesign(1080, 1512);
  assert.equal(instrumentalDesign.titleSize * 5, 1080 / 2, "five CJK advances occupy half the card width");
  assert.ok(instrumentalDesign.infoTop < 1080 * instrumentalDesign.clearFraction, "the title starts before the softening region");
  const instrumentalLayout = getPortraitLayout(instrumentalRect,
    { ...defaultState.style, contentMode: "instrumental" });
  assert.deepEqual(instrumentalLayout.safeRect, instrumentalRect);
  assert.deepEqual(instrumentalLayout.lyricsRect, instrumentalRect);

  assert.deepEqual(resolveAdaptiveArtworkSize({ baseSize: 196, aspectRatio: 1 }), {
    width: 196,
    height: 196,
    aspectRatio: 1,
    constrained: false
  });
  assert.deepEqual(resolveAdaptiveArtworkSize({ baseSize: 196, aspectRatio: 1200 / 802 }), {
    width: 293,
    height: 196,
    aspectRatio: 1200 / 802,
    constrained: false
  });
  assert.deepEqual(resolveAdaptiveArtworkSize({ baseSize: 196, aspectRatio: 879 / 1200 }), {
    width: 196,
    height: 268,
    aspectRatio: 879 / 1200,
    constrained: false
  });

  const extremeHorizontal = resolveAdaptiveArtworkSize({
    baseSize: 196,
    aspectRatio: 10,
    maxWidth: 500,
    maxHeight: 400
  });
  assert.deepEqual(extremeHorizontal, {
    width: 500,
    height: 50,
    aspectRatio: 10,
    constrained: true
  });
  const extremeVertical = resolveAdaptiveArtworkSize({
    baseSize: 196,
    aspectRatio: 0.1,
    maxWidth: 500,
    maxHeight: 400
  });
  assert.deepEqual(extremeVertical, {
    width: 40,
    height: 400,
    aspectRatio: 0.1,
    constrained: true
  });

  assert.equal(getArtworkAspectRatio(sourceUrl, horizontal), 1200 / 802);
  assert.equal(getArtworkAspectRatio("https://example.test/replacement.png", horizontal), 1);
  assert.equal(isArtworkAnalysisSettled(sourceUrl, undefined), false);
  assert.equal(isArtworkAnalysisSettled(sourceUrl, horizontal), true);
  assert.equal(isArtworkAnalysisSettled("", undefined), true);
  assert.ok(
    COVER_IMAGE_ANALYSIS_TIMEOUT_MS > 0 && COVER_IMAGE_ANALYSIS_TIMEOUT_MS < 10000,
    "cover analysis must settle before the default export transaction timeout"
  );

  const portraitStyle = {
    ...defaultState.style,
    layoutMode: "portrait" as const,
    contentMode: "lyrics" as const,
    showCover: true,
    showSongInfo: true
  };
  const portraitSize = { width: 1040, height: 1080 };
  const portraitSquare = getPortraitLayout(portraitSize, portraitStyle, defaultState.song, {
    sourceUrl,
    analysis: square
  });
  const portraitHorizontal = getPortraitLayout(portraitSize, portraitStyle, defaultState.song, {
    sourceUrl,
    analysis: horizontal
  });
  const portraitVertical = getPortraitLayout(portraitSize, portraitStyle, defaultState.song, {
    sourceUrl,
    analysis: vertical
  });
  assert.deepEqual(dimensions(portraitSquare.coverRect), { width: 196, height: 196 });
  assert.deepEqual(dimensions(portraitHorizontal.coverRect), { width: 293, height: 196 });
  assert.deepEqual(dimensions(portraitVertical.coverRect), { width: 196, height: 268 });
  assert.ok(portraitVertical.headerRect!.height >= portraitVertical.coverRect!.height);
  assert.ok(portraitVertical.lyricsRect.y > portraitVertical.coverRect!.y + portraitVertical.coverRect!.height);

  const landscapeSquare = landscapePlan(resolveAdaptiveArtworkSize({ baseSize: 480, aspectRatio: 1, maxWidth: 480, maxHeight: 480 }));
  const landscapeHorizontal = landscapePlan(resolveAdaptiveArtworkSize({ baseSize: 480, aspectRatio: horizontal.aspectRatio, maxWidth: 480, maxHeight: 480 }));
  const landscapeVertical = landscapePlan(resolveAdaptiveArtworkSize({ baseSize: 480, aspectRatio: vertical.aspectRatio, maxWidth: 480, maxHeight: 480 }));
  assert.equal(landscapeSquare.coverRect.width, landscapeSquare.coverRect.height);
  assert.ok(landscapeHorizontal.coverRect.width > landscapeHorizontal.coverRect.height);
  assert.ok(landscapeVertical.coverRect.height > landscapeVertical.coverRect.width);
  assert.ok(landscapeHorizontal.lyricsRect.x > landscapeHorizontal.coverRect.x + landscapeHorizontal.coverRect.width);
  assert.ok(landscapeVertical.canvas.height >= landscapeVertical.coverRect.height + 168);

  console.log("Adaptive artwork geometry tests passed.");

  function artwork(naturalWidth: number, naturalHeight: number): CoverArtworkAnalysis {
    return {
      sourceUrl,
      naturalWidth,
      naturalHeight,
      aspectRatio: naturalWidth / naturalHeight,
      hasTransparency: false,
      status: "ready"
    };
  }

  function dimensions(rect: { width: number; height: number } | undefined) {
    assert.ok(rect);
    return { width: rect.width, height: rect.height };
  }

  function landscapePlan(cover: { width: number; height: number }) {
    const plan = createLandscapeLayoutPlan({
      measurementKey: `cover-${cover.width}x${cover.height}`,
      settings: { autoLyricsWidth: false, lyricsWidth: 880, autoHeight: true, requestedHeight: 1080 },
      left: { coverWidth: cover.width, coverHeight: cover.height, metadataWidth: 480, metadataHeight: 220, accessoriesWidth: 480, accessoriesHeight: 0 },
      lyricsCandidates: [{ lyricsWidth: 880, naturalHeight: 720, lines: [{ key: "lyric:0", kind: "lyric", visualLineCount: 1, lastLineFill: 0.7, averageLineFill: 0.7, severeOrphan: false, horizontalOverflow: false }] }]
    });
    assert.ok(plan);
    return plan;
  }
});

test("auto-width", async () => {
  // Candidate widths form a bounded discrete search; settling tolerance must not
  // hide a complete step or make the chosen width depend on transient jitter.
  const widths = getAutoWidthCandidates();
  assert.equal(widths[0], AUTO_WIDTH_MIN);
  assert.equal(widths.at(-1), AUTO_WIDTH_MAX);
  assert.ok(widths.every((width, index) => index === 0 || width - widths[index - 1] === AUTO_WIDTH_STEP));
  assert.ok(AUTO_WIDTH_SETTLE_TOLERANCE < AUTO_WIDTH_STEP, "settling cannot swallow a complete candidate step");
  assert.equal(AUTO_WIDTH_TARGET_FILL, 0.625);

  assert.equal(segmentTextUnits("不让最后两个字落单。").length, 9, "CJK is measured by grapheme with punctuation attached");
  assert.equal(segmentTextUnits("leave no short word behind").length, 5, "western text is measured by words");
  assert.deepEqual(
    segmentTextUnits("今晚 stay with me").map((unit) => unit.kind),
    ["cjk", "cjk", "word", "word", "word"],
    "mixed-language text is segmented per run instead of by application locale"
  );

  const coreKeys = selectCoreLineKeys([
    line("lyric:0", "lyric", 2),
    line("lyric:1", "lyric", 12),
    line("lyric:2", "lyric", 13),
    line("lyric:3", "lyric", 14),
    line("lyric:4", "lyric", 36)
  ]);
  assert.equal(coreKeys.has("lyric:0"), false, "very short ad-libs are not core width samples");
  assert.equal(coreKeys.has("lyric:4"), false, "isolated long lines are not core width samples");

  {
    const decision = chooseAutoWidth(widths.map((width) => {
      if (width === 1040) return candidate(width, [
        line("lyric:0", "lyric", 14, { severeOrphan: true, visualLineCount: 2, lastLineUnitCount: 1, lastLineFill: 0.08 }),
        line("lyric:1", "lyric", 13),
        line("lyric:2", "lyric", 15),
        line("translation:0", "translation", 8, { severeOrphan: true, visualLineCount: 2, lastLineUnitCount: 1, lastLineFill: 0.12 }),
        line("translation:1", "translation", 7),
        line("translation:2", "translation", 8)
      ]);
      if (width === 1080) return candidate(width, standardLines());
      if (width === 1440) {
        return candidate(width, standardLines().map((item) => ({
          ...item,
          maxLineFill: 0.36,
          averageLineFill: 0.36
        })));
      }
      return candidate(width, standardLines().map((item) => ({ ...item, horizontalOverflow: true })));
    }), 1040);
    assert.equal(decision.width, 1080, "a small widening resolves body and translation orphans");
  }

  {
    const normal = standardLines();
    const longTranslation = line("translation:9", "translation", 44, {
      visualLineCount: 4,
      lastLineUnitCount: 8,
      lastLineFill: 0.5,
      maxLineFill: 0.96,
      averageLineFill: 0.82
    });
    const decision = chooseAutoWidth(widths.map((width) => {
      if (width === 1040) return candidate(width, [...normal, longTranslation]);
      if (width === 1200) {
        return candidate(width, [
          ...normal.map((item) => ({ ...item, maxLineFill: 0.62, averageLineFill: 0.62 })),
          { ...longTranslation, visualLineCount: 3 }
        ]);
      }
      if (width === 1440) {
        return candidate(width, [
          ...normal.map((item) => ({ ...item, maxLineFill: 0.44, averageLineFill: 0.44 })),
          { ...longTranslation, visualLineCount: 2 }
        ]);
      }
      return candidate(width, [...normal, longTranslation].map((item) => ({ ...item, horizontalOverflow: true })));
    }), 1040);
    assert.notEqual(decision.width, 1440, "one long translation cannot stretch the whole card to its maximum");
  }

  {
    const decision = chooseAutoWidth(widths.map((width) => candidate(
      width,
      [line("lyric:0", "lyric", 12), line("lyric:1", "lyric", 13)]
    )), 1040);
    assert.equal(decision.confidence, "low");
    assert.equal(decision.width, 1040, "too little content keeps the current width");
  }

  {
    const intrinsicLineWidth = 420;
    const candidates = widths.map((width) => {
      const fill = intrinsicLineWidth / portraitLyricsWidth(width);
      return candidate(width, Array.from({ length: 6 }, (_, index) => line(`lyric:${index}`, "lyric", 7, {
        lastLineFill: fill,
        maxLineFill: fill,
        averageLineFill: fill
      })));
    });
    const decisions = [AUTO_WIDTH_MIN, 1040, AUTO_WIDTH_MAX].map((anchor) => chooseAutoWidth(candidates, anchor));
    assert.deepEqual(
      decisions.map((decision) => decision.width),
      [800, 800, 800],
      "content metrics, not the enabling width, determine the recommendation"
    );
  }

  {
    const intrinsicWidths = [180, 260, 340, 520];
    const permutations = [
      intrinsicWidths,
      [180, 260, 520, 340],
      [180, 340, 520, 260]
    ];
    const decisions = permutations.map((orderedWidths) => chooseAutoWidth(
      widths.map((width) => candidate(width, orderedWidths.map((intrinsicWidth, index) => {
        const fill = intrinsicWidth / portraitLyricsWidth(width);
        return line(`lyric:${index}`, "lyric", 10, {
          lastLineFill: fill,
          maxLineFill: fill,
          averageLineFill: fill
        });
      }))),
      1040
    ).width);
    assert.equal(new Set(decisions).size, 1, `line ordering cannot change the statistical median: ${decisions}`);
  }

  {
    const completeLines = [
      line("lyric:0", "lyric", 8),
      line("lyric:1", "lyric", 9),
      line("lyric:2", "lyric", 10)
    ];
    const incompleteLines = widths.map((width) => candidate(
      width,
      width === 740 ? completeLines.slice(0, 2) : completeLines
    ));
    assert.equal(
      chooseAutoWidth(incompleteLines, 720).reason,
      "measurement-failed",
      "a candidate with a missing measured line cannot win by undercounting penalties"
    );

    const missingCandidate = widths
      .filter((width) => width !== 1000)
      .map((width) => candidate(width, completeLines));
    assert.equal(
      chooseAutoWidth(missingCandidate, 1040).reason,
      "measurement-failed",
      "a missing candidate width cannot produce a high-confidence recommendation"
    );

    const duplicateCandidate = [
      ...widths.map((width) => candidate(width, completeLines)),
      candidate(1000, completeLines)
    ];
    assert.equal(
      chooseAutoWidth(duplicateCandidate, 1040).reason,
      "measurement-failed",
      "a duplicate candidate width cannot produce a high-confidence recommendation"
    );
  }

  {
    const autoPortrait = {
      ...defaultState,
      style: { ...defaultState.style, autoWidth: true, width: 1080 },
      lastPortraitSize: { ...defaultState.lastPortraitSize!, autoWidth: true, width: 1080 },
      lastPortraitCustomSize: { ...defaultState.lastPortraitCustomSize!, autoWidth: true, width: 1080 }
    };
    const landscape = applyEditorStyleChange(autoPortrait, { ...autoPortrait.style, layoutMode: "landscape" });
    assert.equal(landscape.style.autoWidth, false);
    const portrait = applyEditorStyleChange(landscape, { ...landscape.style, layoutMode: "portrait" });
    assert.equal(portrait.style.autoWidth, true);
    assert.equal(portrait.style.width, 1080, "portrait history restores the calculated width");

    const fixed = applyEditorStyleChange(portrait, { ...portrait.style, ratio: "1:1", autoWidth: true });
    assert.equal(fixed.style.autoWidth, false, "fixed ratios cannot retain an active auto width");
    const custom = applyEditorStyleChange(fixed, { ...fixed.style, ratio: "custom" });
    assert.equal(custom.style.autoWidth, true, "returning to custom portrait restores auto width");
    assert.equal(custom.style.width, 1080);

    const instrumental = applyEditorStyleChange(custom, { ...custom.style, contentMode: "instrumental" });
    assert.equal(instrumental.style.autoWidth, false);
    const lyrics = applyEditorStyleChange(instrumental, { ...instrumental.style, contentMode: "lyrics" });
    assert.equal(lyrics.style.autoWidth, true, "leaving instrumental mode restores the lyric canvas");
    assert.equal(lyrics.style.ratio, "custom");
  }

  assert.equal(
    normalizeCardStyle({ ...defaultState.style, autoWidth: true, ratio: "1:1" }).autoWidth,
    false,
    "legacy or imported unsupported states are normalized"
  );

  console.log(JSON.stringify({ ok: true, candidateCount: widths.length }, null, 2));

  function standardLines(): AutoWidthLineMetrics[] {
    return [
      line("lyric:0", "lyric", 14),
      line("lyric:1", "lyric", 13),
      line("lyric:2", "lyric", 15),
      line("translation:0", "translation", 8),
      line("translation:1", "translation", 7),
      line("translation:2", "translation", 8)
    ];
  }

  function candidate(canvasWidth: number, lines: AutoWidthLineMetrics[]): AutoWidthCandidateMetrics {
    return { canvasWidth, lines };
  }

  function line(
    key: string,
    kind: AutoWidthLineKind,
    logicalUnitCount: number,
    overrides: Partial<AutoWidthLineMetrics> = {}
  ): AutoWidthLineMetrics {
    return {
      key,
      kind,
      logicalUnitCount,
      visualLineCount: 1,
      lastLineUnitCount: logicalUnitCount,
      lastLineFill: 0.74,
      maxLineFill: 0.74,
      averageLineFill: 0.74,
      severeOrphan: false,
      horizontalOverflow: false,
      ...overrides
    };
  }

  function portraitLyricsWidth(canvasWidth: number) {
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    const padding = clamp(Math.round(canvasWidth * 0.042), 28, 54) +
      clamp(Math.round(canvasWidth * 0.02), 14, 26);
    const safeWidth = canvasWidth - padding * 2;
    return clamp(Math.round(safeWidth * 0.96), Math.min(520, safeWidth), safeWidth);
  }
});

test("landscape-plan", async () => {
  const left = {
    coverWidth: 480,
    coverHeight: 320,
    metadataWidth: 480,
    metadataHeight: 230,
    accessoriesWidth: 480,
    accessoriesHeight: 72
  };

  function measured(lyricsWidth: number, naturalHeight: number, visualLineCount = 1) {
    return {
      lyricsWidth,
      naturalHeight,
      canDistributeRows: true,
      lines: [{
        key: `lyric:${lyricsWidth}`,
        kind: "lyric" as const,
        visualLineCount,
        lastLineFill: visualLineCount > 1 ? 0.62 : 0.72,
        averageLineFill: 0.72,
        severeOrphan: false,
        horizontalOverflow: false
      }]
    };
  }

  const automatic = createLandscapeLayoutPlan({
    measurementKey: "automatic",
    settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS,
    left,
    lyricsCandidates: [measured(520, 1700, 3), measured(800, 980, 1), measured(1120, 820, 1)]
  });
  assert(automatic);
  assert.equal(automatic.lyricsRect.width, 800, "near-scoring candidates prefer a compact safe width");
  assert.equal(automatic.lyricsRect.height, 980, "right column uses its DOM-measured natural height");
  assert.equal(automatic.canvas.height >= automatic.lyricsRect.height + 168, true, "canvas contains measured lyrics plus margins");

  const manual = createLandscapeLayoutPlan({
    measurementKey: "manual",
    settings: {
      autoLyricsWidth: false,
      lyricsWidth: 710,
      autoHeight: false,
      requestedHeight: 900
    },
    left,
    lyricsCandidates: [measured(710, 1450, 2)]
  });
  assert(manual);
  assert.equal(manual.lyricsRect.width, 710);
  assert.equal(manual.canvas.height >= 1450 + 168, true, "manual height is a floor, never a crop cap");

  const shortLyrics = createLandscapeLayoutPlan({
    measurementKey: "short",
    settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS,
    left,
    lyricsCandidates: [measured(880, 180)]
  });
  assert(shortLyrics);
  assert.equal(shortLyrics.lyricsRect.y, shortLyrics.coverRect.y, "short lyrics align to cover top");
  assert.equal(shortLyrics.accessoriesPlacement, "right");
  assert.equal(shortLyrics.leftScale >= 0.62 && shortLyrics.leftScale <= 1.28, true);
  const shortWideCover = createLandscapeLayoutPlan({ measurementKey: "short-wide-cover", settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS,
    left: { ...left, coverWidth: 480, coverHeight: 321 }, lyricsCandidates: [measured(880, 180)] })!;
  assert.ok(Math.abs(shortWideCover.coverRect.width / shortWideCover.coverRect.height - 480 / 321) < 0.00001,
    "compact artwork preserves its measured aspect ratio without independent rounding");

  const tallCover = createLandscapeLayoutPlan({
    measurementKey: "tall-cover",
    settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS,
    left: { ...left, coverWidth: 120, coverHeight: 640 },
    lyricsCandidates: [measured(880, 600)]
  });
  assert(tallCover);
  assert.equal(tallCover.accessoriesRect?.x, tallCover.coverRect.x, "credits share the cover left edge even for narrow artwork");
  assert.equal(tallCover.accessoriesRect?.width, tallCover.coverRect.width, "credits share the cover right edge even for narrow artwork");
  assert.equal(
    Math.abs(tallCover.coverRect.width / tallCover.coverRect.height - 120 / 640) < 0.002,
    true,
    "artwork ratio stays exact within final integer-pixel rounding"
  );

  const extraHeight = createLandscapeLayoutPlan({
    measurementKey: "extra-height",
    settings: { ...DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, autoHeight: false, requestedHeight: 2200 },
    left,
    lyricsCandidates: [measured(880, 420)]
  });
  assert(extraHeight);
  assert.ok(extraHeight.leftScale < 0.78, "manual canvas height does not enlarge a compact left column");
  assert.equal(extraHeight.flexibleGap > 0, true, "excess height leaves room between metadata and credits");

  for (const plan of [automatic, manual, shortLyrics, tallCover, extraHeight]) {
    assert(plan.accessoriesRect);
    assert.equal(plan.lyricsRect.y, plan.coverRect.y);
    if (plan.accessoriesPlacement === "right") {
      assert.equal(plan.accessoriesRect.x, plan.lyricsRect.x);
      assert.ok(Math.abs(plan.accessoriesRect.y + plan.accessoriesRect.height -
        plan.metadataRect.y - plan.metadataRect.height) <= 1);
      assert.ok(plan.accessoriesRect.y > plan.lyricsRect.y + plan.lyricsRect.height);
      continue;
    }
    assert.ok(Math.abs(plan.accessoriesRect.y + plan.accessoriesRect.height -
      plan.lyricsRect.y - plan.lyricsRect.height) <= 1, "credits and lyrics share their bottom edge");
    assert.ok(plan.accessoriesRect.y >= plan.metadataRect.y + plan.metadataRect.height,
      "bottom alignment cannot overlap metadata even with short lyrics");
  }
  const noCredits = createLandscapeLayoutPlan({
    measurementKey: "no-credits", settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS,
    left: { ...left, accessoriesHeight: 0 }, lyricsCandidates: [measured(880, 180)]
  });
  assert(noCredits);
  assert.equal(noCredits.accessoriesRect, undefined);
  assert.equal(noCredits.lyricsRect.height, 180, "no credits must not stretch very short lyrics");
  assert.equal(noCredits.canvas.height, shortLyrics.canvas.height, "moving or hiding credits removes their left-column space");

  for (const height of [90, 180, 310, 440, 640, 980]) {
    const candidate = { ...measured(880, height), rightAccessoriesHeight: 60, inkTop: 18, inkBottom: 12 };
    const auto = createLandscapeLayoutPlan({ measurementKey: "matrix", settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, left, lyricsCandidates: [candidate] })!;
    const fixed = createLandscapeLayoutPlan({ measurementKey: "matrix-fixed", settings: { ...DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, autoHeight: false, requestedHeight: 2500 }, left, lyricsCandidates: [candidate] })!;
    assert.equal(auto.accessoriesPlacement, fixed.accessoriesPlacement, "manual height never triggers relocation");
    assert.equal(auto.lyricsInkTop, 18);
    assert.equal(auto.lyricsInkBottom, 12);
    assert.ok(auto.accessoriesRect!.y >= auto.safeRect.y);
  }
  const longCredit = createLandscapeLayoutPlan({ measurementKey: "long-credit", settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, left,
    lyricsCandidates: [{ ...measured(520, 180), rightAccessoriesHeight: 500 }] })!;
  assert.equal(longCredit.accessoriesPlacement, "left", "long credit must fit before relocating");
  assert.equal(longCredit.lyricsRect.height, 180, "a long credit must not create excessive lyric gaps");
  assert.ok(longCredit.accessoriesRect!.y >= longCredit.metadataRect.y + longCredit.metadataRect.height);
  const multiRowCompact = createLandscapeLayoutPlan({ measurementKey: "multi-row-compact", settings: DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, left,
    lyricsCandidates: [{ ...measured(880, 300), rowCount: 4 }] })!;
  assert.equal(multiRowCompact.accessoriesPlacement, "left");
  assert.ok(Math.abs(multiRowCompact.accessoriesRect!.y + multiRowCompact.accessoriesRect!.height -
    multiRowCompact.lyricsRect.y - multiRowCompact.lyricsRect.height) <= 1,
  "several short rows can share modest extra space to match a tall metadata column");

  assert.deepEqual(
    normalizeLandscapeLayoutSettings({ autoLyricsWidth: false, lyricsWidth: 1, autoHeight: false, requestedHeight: 99 }),
    { autoLyricsWidth: false, lyricsWidth: 520, autoHeight: false, requestedHeight: 720 }
  );
  assert.equal(getLandscapeLyricsWidthCandidates(DEFAULT_LANDSCAPE_LAYOUT_SETTINGS).at(0), 520);
  assert.equal(getLandscapeLyricsWidthCandidates(DEFAULT_LANDSCAPE_LAYOUT_SETTINGS).at(-1), 1280);
  assert.deepEqual(
    migrateLegacyLandscapeSize({ ratio: "16:9", width: 1920, height: 1080, autoWidth: false, autoHeight: false }),
    { ...DEFAULT_LANDSCAPE_LAYOUT_SETTINGS, requestedHeight: 1080 },
    "legacy presets migrate to new free-layout defaults"
  );
  assert.deepEqual(
    splitUsefulLines("\nOriginal one\n\nOriginal three\n"),
    ["Original one", "", "Original three"],
    "internal blank rows remain available for bilingual alignment"
  );

  console.log("Landscape plan tests passed.");
});

test("stepper-layout", async () => {
  const { chooseStepperLayout } = __internalStepperLayout;

  // The stepper chooses whole balanced rows instead of shrinking every label to
  // fit an arbitrary column count.
  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 960,
      itemWidths: [100, 80, 72, 112, 104, 72],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 96,
      compactMinItemWidth: 76
    }),
    { columns: 6, compact: false },
    "wide container should use one balanced row"
  );

  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 520,
      itemWidths: [100, 80, 72, 112, 104, 72],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 96,
      compactMinItemWidth: 76
    }),
    { columns: 3, compact: false },
    "medium container should use 3 + 3"
  );

  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 220,
      itemWidths: [100, 80, 72, 112, 104, 72],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 96,
      compactMinItemWidth: 76
    }),
    { columns: 2, compact: true },
    "narrow container should use compact 2 + 2 + 2"
  );

  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 360,
      itemWidths: [190, 176, 164, 184, 188, 172],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 96,
      compactMinItemWidth: 76
    }),
    { columns: 2, compact: true },
    "compact fallback should prefer 2 + 2 + 2 over a heavily truncated 3 + 3"
  );

  const equalWorkbench = resolvePreviewWorkbenchSplit({ viewportWidth: 1216, requestedRatio: 0.5 });
  assert.equal(equalWorkbench.ratio, 0.5, "the preview workbench defaults to an equal split");
  assert.ok(
    Math.abs(equalWorkbench.settingsWidth - equalWorkbench.previewWidth) < 0.001,
    "the default split gives settings and preview the same usable width"
  );

  const wideWorkbench = resolvePreviewWorkbenchSplit({
    viewportWidth: 1216,
    requestedRatio: __internalPreviewWorkbenchSplit.MAX_SETTINGS_RATIO
  });
  assert.ok(
    Math.abs(wideWorkbench.ratio - 2 / 3) < 0.0001 && wideWorkbench.previewWidth > 398,
    "a 1280-class window can expand settings to two thirds while preserving the preview"
  );

  const expandedStepFiveTrack = resolvePreviewWorkbenchTrack(wideWorkbench, false);
  const balancedStepSixTrack = resolvePreviewWorkbenchTrack(wideWorkbench, true);
  assert.ok(
    expandedStepFiveTrack.previewWidth < balancedStepSixTrack.previewWidth &&
      Math.abs(balancedStepSixTrack.previewWidth - wideWorkbench.usableWidth / 2) < 0.001 &&
      Math.abs(balancedStepSixTrack.previewWidth - balancedStepSixTrack.exportWidth) < 0.001 &&
      Math.abs(balancedStepSixTrack.offset + balancedStepSixTrack.editorWidth + wideWorkbench.gap) < 0.001,
    "step six grows any narrower step-five preview to an equal half-width split and pans by the matching track width"
  );

  const constrainedWorkbench = resolvePreviewWorkbenchSplit({
    viewportWidth: 960,
    requestedRatio: __internalPreviewWorkbenchSplit.MAX_SETTINGS_RATIO
  });
  assert.ok(
    Math.abs(constrainedWorkbench.previewWidth - __internalPreviewWorkbenchSplit.MIN_PREVIEW_WIDTH) < 0.001 &&
      constrainedWorkbench.ratio < 2 / 3,
    "the smallest side-by-side window caps settings before the preview becomes too narrow"
  );

  const originalRevokeObjectUrl = URL.revokeObjectURL;
  const revokedObjectUrls: string[] = [];
  URL.revokeObjectURL = (url) => {
    revokedObjectUrls.push(url);
  };
  try {
    assert.equal(revokeReplacedBlobUrl("https://example.com/cover.png", ""), false);
    assert.equal(revokeReplacedBlobUrl("blob:kept", "blob:kept"), false);
    assert.equal(revokeReplacedBlobUrl("blob:committed", "blob:draft", "blob:committed"), false);
    assert.equal(revokeReplacedBlobUrl("blob:discarded", "blob:next"), true);
    assert.deepEqual(revokedObjectUrls, ["blob:discarded"]);
  } finally {
    URL.revokeObjectURL = originalRevokeObjectUrl;
  }

  // Compact chrome still wraps to 3x2 or 2x3 when labels cannot fit cleanly in 6 columns.
  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 760,
      itemWidths: [120, 92, 148, 152, 144, 88],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 84,
      compactMinItemWidth: 68
    }),
    { columns: 3, compact: false },
    "compact chrome with long labels on a 760px container should wrap to 3 + 3 instead of forcing 6 columns"
  );

  assert.deepEqual(
    chooseStepperLayout({
      containerWidth: 300,
      itemWidths: [140, 120, 155, 160, 150, 110],
      stepCount: 6,
      gapPx: 8,
      comfortableMinItemWidth: 84,
      compactMinItemWidth: 68
    }),
    { columns: 2, compact: true },
    "compact chrome on narrow containers should fall back to compact 2 + 2 + 2"
  );

  console.log("Stepper layout and object-URL lifecycle tests passed");
});

test("click-spark-animation", async () => {
  type AnimationHarness = ReturnType<typeof createAnimationHarness>;

  function createAnimationHarness(frameResults: boolean[] = []) {
    let enabled = true;
    let reducedMotion = false;
    let nextFrameId = 1;
    let requestCount = 0;
    let drawCount = 0;
    let resetCount = 0;
    const canceledFrameIds: number[] = [];
    const callbacks = new Map<number, FrameRequestCallback>();

    const runtime = createClickSparkAnimationLoop({
      requestFrame(callback) {
        const frameId = nextFrameId;
        nextFrameId += 1;
        requestCount += 1;
        callbacks.set(frameId, callback);
        return frameId;
      },
      cancelFrame(frameId) {
        canceledFrameIds.push(frameId);
        callbacks.delete(frameId);
      },
      canAnimate() {
        return enabled && !reducedMotion;
      },
      drawFrame() {
        const result = frameResults[drawCount] ?? false;
        drawCount += 1;
        return result;
      },
      resetFrame() {
        resetCount += 1;
      }
    });

    return {
      runtime,
      setEnabled(value: boolean) {
        enabled = value;
      },
      setReducedMotion(value: boolean) {
        reducedMotion = value;
      },
      runNextFrame(timestamp = 0) {
        const next = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
        assert.ok(next, "expected a queued animation frame");
        const [frameId, callback] = next;
        callbacks.delete(frameId);
        callback(timestamp);
      },
      captureNextCallback() {
        const next = callbacks.values().next().value as FrameRequestCallback | undefined;
        assert.ok(next, "expected a queued animation frame callback");
        return next;
      },
      get pendingFrameCount() {
        return callbacks.size;
      },
      get requestCount() {
        return requestCount;
      },
      get drawCount() {
        return drawCount;
      },
      get resetCount() {
        return resetCount;
      },
      get canceledFrameIds() {
        return canceledFrameIds;
      }
    };
  }

  function assertIdle(harness: AnimationHarness) {
    assert.equal(harness.pendingFrameCount, 0);
    assert.equal(harness.requestCount, 0);
    assert.equal(harness.drawCount, 0);
    assert.equal(harness.resetCount, 0);
  }

  {
    const harness = createAnimationHarness();
    assertIdle(harness);
  }

  {
    const harness = createAnimationHarness([true, false, false]);
    harness.runtime.start();
    assert.equal(harness.pendingFrameCount, 1, "a click should start one animation frame");
    assert.equal(harness.requestCount, 1);

    harness.runtime.start();
    assert.equal(harness.requestCount, 1, "repeated clicks must share the active frame loop");

    harness.runNextFrame(16);
    assert.equal(harness.drawCount, 1);
    assert.equal(harness.pendingFrameCount, 1, "active sparks should schedule the next frame");

    harness.runNextFrame(536);
    assert.equal(harness.drawCount, 2);
    assert.equal(harness.pendingFrameCount, 0, "the final frame should stop scheduling");
    assert.equal(harness.runtime.isRunning(), false);

    harness.runtime.start();
    assert.equal(harness.pendingFrameCount, 1, "a later click should restart a completed loop");
    assert.equal(harness.requestCount, 3);
    harness.runNextFrame(552);
    assert.equal(harness.pendingFrameCount, 0);
  }

  {
    const harness = createAnimationHarness([true]);
    harness.setEnabled(false);
    harness.runtime.start();
    assertIdle(harness);

    harness.setEnabled(true);
    harness.runtime.start();
    const staleCallback = harness.captureNextCallback();
    harness.setEnabled(false);
    harness.runtime.stop(true);
    assert.equal(harness.pendingFrameCount, 0);
    assert.equal(harness.canceledFrameIds.length, 1, "disabling should cancel the queued frame");
    assert.equal(harness.resetCount, 1, "disabling should clear retained sparks and pixels once");

    harness.setEnabled(true);
    harness.runtime.start();
    staleCallback(16);
    assert.equal(harness.drawCount, 0, "a stale callback must not draw after settings are re-enabled");
    assert.equal(harness.pendingFrameCount, 1, "a stale callback must not disturb the newly started loop");
    harness.runNextFrame(32);
    assert.equal(harness.drawCount, 1);
  }

  {
    const harness = createAnimationHarness([true]);
    harness.setReducedMotion(true);
    harness.runtime.start();
    assertIdle(harness);

    harness.setReducedMotion(false);
    harness.runtime.start();
    harness.setReducedMotion(true);
    harness.runtime.stop(true);
    assert.equal(harness.pendingFrameCount, 0);
    assert.equal(harness.drawCount, 0, "reduced motion should prevent drawing");
    assert.equal(harness.canceledFrameIds.length, 1);
  }

  {
    const harness = createAnimationHarness([true]);
    harness.runtime.start();
    const staleCallback = harness.captureNextCallback();
    harness.runtime.dispose();
    assert.equal(harness.pendingFrameCount, 0);
    assert.equal(harness.canceledFrameIds.length, 1, "unmount should cancel the queued frame");

    staleCallback(16);
    harness.runtime.start();
    assert.equal(harness.drawCount, 0, "an unmounted loop must ignore stale callbacks");
    assert.equal(harness.pendingFrameCount, 0, "an unmounted loop must never restart");
  }

  console.log(JSON.stringify({ ok: true, clickSparkAnimationChecks: 36 }, null, 2));
});

test("motion-system", async () => {
  // Raster capture must not inherit animated wrapper geometry. Rendered focus,
  // reduced motion, visibility and toast behavior are covered by browser suites.
  for (const file of ["LyricCard", "LandscapeLyricCard", "PaletteBackground"]) {
    assert.doesNotMatch(readFileSync(`components/preview/${file}.tsx`, "utf8"), /from\s+["']framer-motion["']/);
  }

  function state(variants: Variants, key: string, direction: 1 | -1): TargetAndTransition {
    const value = variants[key];
    const resolved = typeof value === "function" ? value(direction, {}, {}) : value;
    assert.ok(typeof resolved === "object" && resolved !== null, `${key} resolves to an animation target`);
    return resolved;
  }

  for (const factory of [panelVariants, tabPanelVariants, stepPanelVariants, workbenchStepPanelVariants, sidebarPageVariants]) {
    for (const direction of [1, -1] as const) {
      const reduced = factory(true);
      for (const key of ["initial", "animate", "exit"]) {
        const target = state(reduced, key, direction);
        for (const axis of ["x", "y"] as const) {
          assert.ok(target[axis] === undefined || Number.parseFloat(String(target[axis])) === 0,
            `${factory.name} removes ${axis} travel when reduced motion is enabled`);
        }
      }
      assert.equal(state(factory(false), "animate", direction).opacity, 1, "entered panels are visible");
      assert.equal(state(reduced, "animate", direction).opacity, 1, "reduced-motion panels remain visible");
    }
  }
  assert.equal(reducedMotionTransition.duration, 0, "reduced motion completes without animation delay");
  for (const factory of [stepPanelVariants, workbenchStepPanelVariants, sidebarPageVariants]) {
    const forward = state(factory(false), "initial", 1);
    const backward = state(factory(false), "initial", -1);
    assert.ok(Number.parseFloat(String(forward.x)) > 0 && Number.parseFloat(String(backward.x)) < 0,
      `${factory.name} follows navigation direction without pinning its distance`);
  }
  console.log("Motion behavior tests passed");
});
