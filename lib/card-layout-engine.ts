import type { CardLayoutMode, CardStyle, CoverArtworkAnalysis, SongInfo, SongSource } from "@/lib/types";
import { getArtworkAspectRatio, resolveAdaptiveArtworkSize } from "@/lib/artwork-geometry";

export type LayoutMode = CardLayoutMode;

export type CardLayoutConfig = {
  canvas: {
    defaultWidth: number;
    defaultHeight: number;
    minWidth: number;
    maxWidth: number;
    minHeight: number;
    maxHeight: number;
  };
  padding: {
    outerX: number;
    outerY: number;
    contentX: number;
    contentY: number;
  };
  frame: {
    radius: number;
    paddingX: number;
    paddingY: number;
    borderWidth: number;
    shadowStrength: "none" | "soft" | "medium" | "strong";
  };
  header: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  cover: {
    x: number;
    y: number;
    size: number;
  };
  songInfo: {
    x: number;
    y: number;
    width: number;
  };
  lyrics: {
    x: number;
    y: number;
    width: number;
    maxHeight: number;
  };
  footer: {
    topRowBottom: number;
    generatedBottom: number;
    sideInset: number;
    generatedWidth: number;
  };
};

export const portraitLayoutConfig: CardLayoutConfig = {
  canvas: {
    defaultWidth: 1080,
    defaultHeight: 1350,
    minWidth: 720,
    maxWidth: 1440,
    minHeight: 720,
    maxHeight: 3200
  },
  padding: {
    outerX: 72,
    outerY: 72,
    contentX: 54,
    contentY: 54
  },
  frame: {
    radius: 48,
    paddingX: 54,
    paddingY: 54,
    borderWidth: 1,
    shadowStrength: "strong"
  },
  header: {
    x: 0,
    y: 0,
    width: 900,
    height: 150
  },
  cover: {
    x: 0,
    y: 0,
    size: 124
  },
  songInfo: {
    x: 0,
    y: 0,
    width: 780
  },
  lyrics: {
    x: 0,
    y: 0,
    width: 900,
    maxHeight: 900
  },
  footer: {
    topRowBottom: 96,
    generatedBottom: 48,
    sideInset: 54,
    generatedWidth: 760
  }
};

export const CARD_ARTWORK_DROP_SHADOW = "drop-shadow(0 8px 16px rgba(0,0,0,0.16))";
export const CARD_ARTWORK_BOX_SHADOW = "0 10px 24px rgba(0,0,0,0.16)";

const LIGHT_TEXT_SHADOW = "0 2px 8px rgba(0,0,0,0.20)";
const DARK_TEXT_SHADOW = "0 1px 4px rgba(255,255,255,0.12)";

export function resolveCardContentTextShadow(textColor: string) {
  return isDarkColor(textColor) ? DARK_TEXT_SHADOW : LIGHT_TEXT_SHADOW;
}

/** Keep metadata readable over intact artwork without a veil over the cover. */
export function resolveCardCoverTextShadow(textColor: string) {
  return isDarkColor(textColor)
    ? "0 1px 3px rgba(255,255,255,0.72), 0 2px 10px rgba(255,255,255,0.36)"
    : "0 1px 3px rgba(0,0,0,0.72), 0 2px 10px rgba(0,0,0,0.36)";
}

function isDarkColor(hex: string) {
  const normalized = hex.replace("#", "");
  if (normalized.length !== 6) return false;
  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.42;
}

/** Shared design contract for the shipping card and the editable design demo. */
export const INSTRUMENTAL_CARD_SIZE = { width: 1080, height: 1512 } as const;
export const INSTRUMENTAL_TYPOGRAPHY = {
  artistSize: 60, albumSize: 44, sharedBySize: 36, projectSize: 32, footerGap: 14
} as const;

export function getInstrumentalDesign(width: number, height: number) {
  const scale = width / 1080;
  return {
    inset: 64 * scale,
    titleSize: width / 10,
    artistSize: INSTRUMENTAL_TYPOGRAPHY.artistSize * scale,
    albumSize: INSTRUMENTAL_TYPOGRAPHY.albumSize * scale,
    sharedBySize: INSTRUMENTAL_TYPOGRAPHY.sharedBySize * scale,
    projectSize: INSTRUMENTAL_TYPOGRAPHY.projectSize * scale,
    footerGap: INSTRUMENTAL_TYPOGRAPHY.footerGap * scale,
    infoTop: width * 0.75,
    infoBottom: Math.min(width * 1.24, height - 112 * scale),
    footerBottom: 64 * scale,
    clearFraction: 0.88,
    extensionFraction: 0.18,
    edgeFraction: 0.10,
    blurRadius: width * 0.08
  };
}

export const LYRIC_LINE_HEIGHT_MIN = 1.5;
export const LYRIC_LINE_HEIGHT_MAX = 2.1;
export const LYRIC_LINE_HEIGHT_STEP = 0.05;
export const DEFAULT_LYRIC_LINE_HEIGHT = 1.8;

export function normalizeLyricLineHeight(value: number) {
  if (!Number.isFinite(value)) {
    return DEFAULT_LYRIC_LINE_HEIGHT;
  }
  const clamped = Math.min(LYRIC_LINE_HEIGHT_MAX, Math.max(LYRIC_LINE_HEIGHT_MIN, value));
  const stepsFromMinimum = Math.round((clamped - LYRIC_LINE_HEIGHT_MIN) / LYRIC_LINE_HEIGHT_STEP);
  return Number((LYRIC_LINE_HEIGHT_MIN + stepsFromMinimum * LYRIC_LINE_HEIGHT_STEP).toFixed(2));
}

/** Keep authored lines at the selected height, with half the leading on soft wraps. */
export function getLyricLineSpacing(lineHeight: number, fontSize: number) {
  const authoredLineHeight = normalizeLyricLineHeight(lineHeight);
  const wrapLineHeight = 1 + (authoredLineHeight - 1) / 2;
  return {
    wrapLineHeight,
    // Padding preserves the single-line height and the existing row/paragraph gaps.
    edgePadding: fontSize * (authoredLineHeight - wrapLineHeight) / 2
  };
}

/** Vertical ink bounds, excluding the leading around the first and last lines. */
export function measureTextInkInsets(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const scale = element.offsetWidth > 0 ? box.width / element.offsetWidth : 1;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return { top: 0, bottom: 0 };
  let top = Infinity;
  let bottom = -Infinity;
  for (const mark of element.querySelectorAll<HTMLElement>("[data-lyric-separator] > span")) {
    const rect = mark.getBoundingClientRect();
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent) continue;
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") continue;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const value = node.textContent ?? "";
    let offset = 0;
    for (const character of value) {
      range.setStart(node, offset);
      offset += character.length;
      range.setEnd(node, offset);
      if (!character.trim()) continue;
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const metrics = context.measureText(character);
      if (!Number.isFinite(metrics.fontBoundingBoxAscent) || !Number.isFinite(metrics.fontBoundingBoxDescent)) {
        return { top: 0, bottom: 0 };
      }
      const baseline = rect.top + (rect.height - (metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * scale) / 2 + metrics.fontBoundingBoxAscent * scale;
      top = Math.min(top, baseline - metrics.actualBoundingBoxAscent * scale);
      bottom = Math.max(bottom, baseline + metrics.actualBoundingBoxDescent * scale);
    }
  }
  if (!Number.isFinite(top) || bottom <= top) return { top: 0, bottom: 0 };
  return { top: Math.max(0, top - box.top) / scale, bottom: Math.max(0, box.bottom - bottom) / scale };
}

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CardSize = {
  width: number;
  height: number;
};

export type PortraitLayout = {
  safeRect: Rect;
  headerRect?: Rect;
  coverRect?: Rect;
  lyricsRect: Rect;
  footerRect?: Rect;
};

type LayoutSongContext = SongSource | Pick<SongInfo, "source" | "album">;
export type LayoutArtworkContext = {
  sourceUrl?: string;
  analysis?: CoverArtworkAnalysis;
};

/** Computes bounded portrait regions while reserving only currently visible chrome. */
export function getPortraitLayout(
  size: CardSize,
  style: CardStyle,
  songContext: LayoutSongContext = "unknown",
  artworkContext: LayoutArtworkContext = {}
): PortraitLayout {
  const hasAlbumName = hasVisibleAlbumName(style, songContext);
  const outerPadding = clamp(Math.round(size.width * 0.042), 28, 54);
  const innerPadding = clamp(Math.round(size.width * 0.02), 14, 26);
  const safeRect = insetRect(
    {
      x: 0,
      y: 0,
      width: size.width,
      height: size.height
    },
    outerPadding + innerPadding
  );
  const contentMode = style.contentMode ?? "lyrics";
  // Instrumental artwork owns the whole canvas; only its metadata has insets.
  if (contentMode === "instrumental") {
    return {
      safeRect: { x: 0, y: 0, width: size.width, height: size.height },
      lyricsRect: { x: 0, y: 0, width: size.width, height: size.height }
    };
  }
  const hasHeader = contentMode === "lyrics" && (style.showCover || style.showSongInfo);
  const hasFooter = hasVisibleFooter(style);
  const headerScale = style.showSongInfo && hasAlbumName ? 0.205 : 0.16;
  const baseHeaderHeight = hasHeader ? clamp(Math.round(size.width * headerScale), 130, hasAlbumName ? 284 : 214) : 0;
  const hasSharedBy = Boolean(style.showSharedBy && style.sharedByText.trim());
  const hasProjectSignature = style.showGeneratedWatermark ?? style.showWatermark;
  const footerHeight = Math.ceil(
    (hasSharedBy ? 24 * 1.4 : 0) + (hasProjectSignature ? 26 * 1.4 : 0) +
    (hasSharedBy && hasProjectSignature ? 14 : 0)
  );
  const headerGap = hasHeader ? clamp(Math.round(size.height * 0.03), 26, 52) : 0;
  const footerGap = hasFooter ? clamp(Math.round(size.height * 0.018), 18, 34) : 0;
  const coverGap = 40;
  const innerHorizontalPadding = 36;
  const minimumSongInfoWidth = Math.min(360, Math.max(248, safeRect.width * 0.3));
  const maximumCoverWidth = style.showSongInfo
    ? Math.max(196, safeRect.width - innerHorizontalPadding - coverGap - minimumSongInfoWidth)
    : Math.max(196, safeRect.width - innerHorizontalPadding);
  const maximumCoverHeight = Math.max(
    196,
    safeRect.height - headerGap - footerHeight - footerGap - 160
  );
  const coverSize = style.showCover && contentMode === "lyrics"
    ? resolveAdaptiveArtworkSize({
        baseSize: 196,
        aspectRatio: getArtworkAspectRatio(artworkContext.sourceUrl, artworkContext.analysis),
        maxWidth: maximumCoverWidth,
        maxHeight: maximumCoverHeight
      })
    : undefined;
  const headerHeight = hasHeader
    ? Math.max(baseHeaderHeight, coverSize?.height ?? 0)
    : 0;
  const lyricsY = safeRect.y + headerHeight + headerGap;
  const lyricsHeight = Math.max(160, safeRect.height - headerHeight - headerGap - footerHeight - footerGap);
  const lyricsWidth = clamp(Math.round(safeRect.width * 0.96), Math.min(520, safeRect.width), safeRect.width);
  const lyricsX = style.align === "center" ? safeRect.x + (safeRect.width - lyricsWidth) / 2 : safeRect.x;

  return {
    safeRect,
    headerRect: hasHeader
      ? {
          x: safeRect.x,
          y: safeRect.y,
          width: safeRect.width,
          height: headerHeight
        }
      : undefined,
    coverRect: coverSize
      ? {
          x: safeRect.x,
          y: safeRect.y,
          width: coverSize.width,
          height: coverSize.height
        }
      : undefined,
    lyricsRect: {
      x: lyricsX,
      y: lyricsY,
      width: lyricsWidth,
      height: lyricsHeight
    },
    footerRect: hasFooter
      ? {
          x: lyricsX,
          y: safeRect.y + safeRect.height - footerHeight,
          width: lyricsWidth,
          height: footerHeight
        }
      : undefined
  };
}

function hasVisibleFooter(style: CardStyle) {
  return Boolean(
      (style.showSharedBy && style.sharedByText.trim()) ||
      (style.showGeneratedWatermark ?? style.showWatermark)
  );
}

function hasVisibleAlbumName(style: CardStyle, songContext: LayoutSongContext) {
  return typeof songContext !== "string" && Boolean(style.showAlbumName && songContext.album?.trim());
}

function insetRect(rect: Rect, inset: number): Rect {
  return {
    x: rect.x + inset,
    y: rect.y + inset,
    width: Math.max(1, rect.width - inset * 2),
    height: Math.max(1, rect.height - inset * 2)
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
