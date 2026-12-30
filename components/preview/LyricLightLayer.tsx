"use client";

import { useEffect, useRef } from "react";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import type { CardStyle, LayoutRect, SongInfo } from "@/lib/types";

export function LyricLightLayer({ style, lyrics, rect, song }: {
  style: CardStyle;
  lyrics: LyricDocumentV2;
  rect: LayoutRect;
  song: SongInfo;
}) {
  const layer = useRef<HTMLDivElement>(null);
  // Normalization creates a fresh style object even on unrelated editor updates.
  const signature = JSON.stringify([lyrics.id, lyrics.revision, style, rect, song]);

  useEffect(() => {
    const host = layer.current!;
    // The separate export snapshot is painted by the encoder at its requested pixel ratio.
    if (host.closest("[data-export-card-host]")) return;
    const card = host.parentElement!;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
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
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      host.replaceChildren();
    };
  }, [signature]);

  return <div ref={layer} data-lyric-light aria-hidden="true" className="pointer-events-none absolute inset-0 z-20" />;
}
