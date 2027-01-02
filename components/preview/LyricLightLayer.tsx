"use client";

import { memo, useEffect, useRef } from "react";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import type { CardStyle, LayoutRect, SongInfo } from "@/lib/types";

const PREVIEW_LIGHT_DEBOUNCE_MS = 180;

/**
 * Builds a compact signature covering only the fields that affect luminous text
 * geometry or background sampling, avoiding full-object serialization of palette
 * region analyses or landscape plans on every render.
 */
export function createLyricLightSignature({
  lyrics,
  style,
  rect,
  song
}: {
  lyrics: Pick<LyricDocumentV2, "id" | "revision">;
  style: CardStyle;
  rect: LayoutRect;
  song: Pick<SongInfo, "title" | "artist" | "album" | "explicit">;
}) {
  const palette = style.extractedPalette;
  return JSON.stringify([
    lyrics.id,
    lyrics.revision,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    song.title,
    song.artist,
    song.album,
    song.explicit,
    style.layoutMode,
    style.contentMode,
    style.ratio,
    style.width,
    style.height,
    style.align,
    style.font,
    style.fontScheme,
    style.customFontEnabled,
    style.customFontFamily,
    style.customFontWeight,
    style.customFontStyle,
    style.lyricFontSize,
    style.translationEnabled,
    style.translationScale,
    style.lineHeight,
    style.allowMultiLineTitle,
    style.showAlbumName,
    style.showCover,
    style.showSongInfo,
    style.showSharedBy,
    style.sharedByText,
    style.showWatermark,
    style.showGeneratedWatermark,
    style.backgroundMode,
    style.solidColorSource,
    style.solidColor,
    style.gradientLayoutSeed,
    palette?.primary,
    palette?.secondary,
    palette?.accent,
    palette?.dark,
    palette?.light,
    palette?.muted
  ]);
}

export const LyricLightLayer = memo(function LyricLightLayer({ style, lyrics, rect, song }: {
  style: CardStyle;
  lyrics: LyricDocumentV2;
  rect: LayoutRect;
  song: SongInfo;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const signature = createLyricLightSignature({ lyrics, style, rect, song });

  useEffect(() => {
    const host = layer.current!;
    // The separate export snapshot is painted by the encoder at its requested pixel ratio.
    if (host.closest("[data-export-card-host]")) return;
    const card = host.parentElement!;
    let cancelled = false;
    let frame = 0;
    const timer = window.setTimeout(() => {
      frame = window.requestAnimationFrame(async () => {
        try {
          const { renderLyricLight } = await import("@/lib/render-lyric-light");
          await document.fonts.ready;
          if (cancelled) return;
          const mask = await renderLyricLight(card, 1);
          if (cancelled) return;
          host.replaceChildren(mask);
        } catch (error) {
          if (!cancelled) console.error("Could not render luminous lyrics", error);
        }
      });
    }, PREVIEW_LIGHT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      host.replaceChildren();
    };
  }, [signature]);

  return <div ref={layer} data-lyric-light aria-hidden="true" className="pointer-events-none absolute inset-0 z-20" />;
});
