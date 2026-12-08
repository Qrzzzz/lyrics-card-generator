import { normalizeSolidHex, resolveCardTextColor } from "@/lib/palette-background";
import { normalizeGradientLayoutSeed } from "@/lib/palette-background";
import { INSTRUMENTAL_CARD_SIZE } from "@/lib/card-layout-engine";
import { normalizeLyricLineHeight } from "@/lib/card-layout-engine";
import { normalizeLandscapeLayoutSettings } from "@/lib/landscape-plan";
import type { CardStyle } from "@/lib/types";

export const FIXED_COVER_CROP_SCALE = 1;
export const FIXED_WHITE_TEXT_COLOR = "#FFFFFF";

/** Restores persisted style data to the currently supported visual invariants. */
export function normalizeCardStyle(
  style: CardStyle,
  options: { preserveDerivedLandscapePlan?: boolean } = {}
): CardStyle {
  const layoutMode = style.layoutMode ?? "portrait";
  const normalizedStyle: CardStyle = {
    ...style,
    gradientLayoutSeed: normalizeGradientLayoutSeed(style.gradientLayoutSeed),
    textColorPreset: style.textColorMode === "custom" ? style.textColorPreset : "white",
    solidColor: normalizeSolidHex(style.solidColor),
    solidColorSource: style.solidColorSource === "user" ? "user" : "auto",
    coverCropScale: FIXED_COVER_CROP_SCALE,
    resolvedTextColor: resolveCardTextColor(style)
  };

  return normalizeAutomaticSizing(normalizeInstrumentalLayout({
    ...normalizedStyle,
    separatorStyle: normalizedStyle.separatorStyle === "line" ? "line" : "dot",
    ratio: layoutMode === "landscape" ? "custom" : normalizedStyle.ratio,
    showSongInfo: true,
    showCover: layoutMode === "landscape" ? true : normalizedStyle.showCover,
    landscapeLayout: normalizeLandscapeLayoutSettings(normalizedStyle.landscapeLayout),
    // A plan is derived from live DOM/font/artwork measurements. Persisted or
    // imported plans are never trusted; only render/export paths may retain one.
    landscapePlan: options.preserveDerivedLandscapePlan ? normalizedStyle.landscapePlan : undefined,
    lineHeight: normalizeLyricLineHeight(normalizedStyle.lineHeight)
  }));
}

export function normalizeAutomaticSizing(style: CardStyle): CardStyle {
  const supportsAutoWidth =
    (style.layoutMode ?? "portrait") === "portrait" &&
    style.ratio === "custom" &&
    style.contentMode === "lyrics";

  return {
    ...style,
    autoWidth: supportsAutoWidth && style.autoWidth === true,
    autoHeight: style.ratio === "custom" ? style.autoHeight === true : false
  };
}

export function normalizeInstrumentalLayout(style: CardStyle): CardStyle {
  if (style.contentMode !== "instrumental") {
    return style;
  }

  // Instrumental mode hides translation without deleting authored text. Its
  // fixed design reserves a compact extension and separate bottom credits.
  const instrumentalSize = INSTRUMENTAL_CARD_SIZE;

  return {
    ...style,
    layoutMode: "portrait",
    ratio: "custom",
    width: instrumentalSize.width,
    height: instrumentalSize.height,
    autoWidth: false,
    autoHeight: false,
    translationEnabled: false
  };
}
