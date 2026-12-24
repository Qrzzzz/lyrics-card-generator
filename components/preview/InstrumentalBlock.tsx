"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { InstrumentalCoverBackground } from "@/components/preview/InstrumentalCoverBackground";
import { CardFooter } from "@/components/preview/CardFooter";
import { getInstrumentalDesign } from "@/lib/card-layout-engine";
import type { CardAlign, SongInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

export function InstrumentalBlock({ song, coverUrl, onCoverError, textColor, align, fontFamily,
  showAlbumName, allowMultiLineTitle, availableWidth, availableHeight,
  showGeneratedWatermark, showSharedBy, sharedByText
}: {
  song: SongInfo; coverUrl?: string; onCoverError: () => void; fontFamily?: string;
  textColor: string; align: CardAlign; showAlbumName: boolean; allowMultiLineTitle: boolean;
  availableWidth: number; availableHeight: number;
  showGeneratedWatermark: boolean; showSharedBy: boolean; sharedByText: string;
}) {
  const songInfoRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const design = getInstrumentalDesign(availableWidth, availableHeight);
  const titleLineHeight = /\p{Script=Han}/u.test(song.title) ? 1.2 : 1.09;
  const titleWidth = availableWidth - design.inset * 2;
  const hasCredits = showGeneratedWatermark || Boolean(showSharedBy && sharedByText.trim());
  const [layout, setLayout] = useState({ bottom: design.infoBottom, lines: 1, top: design.infoBottom - 288 });

  useLayoutEffect(() => {
    const node = songInfoRef.current;
    const title = node?.querySelector("h2");
    if (!node || !title) return;
    const measure = () => {
      const footer = footerRef.current;
      const bottom = footer ? availableHeight - design.footerBottom - footer.offsetHeight - 32 : design.infoBottom;
      const otherHeight = node.scrollHeight - title.offsetHeight;
      const budget = Math.min(design.titleBudget, bottom - design.infoTop - otherHeight);
      // Find the largest size that fits the actual font and available line breaks.
      let low = 40;
      let high = Math.floor(design.titleSize);
      while (low < high) {
        const size = Math.ceil((low + high) / 2);
        title.style.fontSize = size + "px";
        if (title.offsetHeight <= budget && title.scrollWidth <= title.clientWidth + 1) low = size;
        else high = size - 1;
      }
      title.style.fontSize = low + "px";
      const lines = Math.round(title.offsetHeight / (low * titleLineHeight));
      const top = bottom - node.scrollHeight;
      setLayout(previous => previous.bottom === bottom && previous.lines === lines && previous.top === top
        ? previous : { bottom, lines, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (footerRef.current) observer.observe(footerRef.current);
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [song.title, song.artist, song.album, showAlbumName, allowMultiLineTitle, fontFamily, availableHeight,
    availableWidth, showGeneratedWatermark, showSharedBy, sharedByText, design.infoTop,
    titleLineHeight, design.titleSize, design.titleBudget, design.infoBottom, design.footerBottom]);

  return <div className="relative h-full w-full" data-instrumental-artwork-layout="edge-to-edge"
    style={{ color: textColor, textAlign: align }}>
    <InstrumentalCoverBackground sourceUrl={coverUrl} height={availableHeight} lines={layout.lines}
      infoTop={layout.top} onError={onCoverError} />
    <div ref={songInfoRef} data-instrumental-song-info className="absolute min-w-0"
      style={{ left: design.inset, bottom: availableHeight - layout.bottom, width: titleWidth,
        maxHeight: Math.max(1, layout.bottom - design.infoTop) }}>
      <h2 className={cn("w-full font-black tracking-normal",
        allowMultiLineTitle ? "multi-line-title" : "truncate")}
        data-allow-multi-line-title={allowMultiLineTitle ? "true" : "false"}
        style={{ fontSize: design.titleSize, lineHeight: titleLineHeight, textWrap: allowMultiLineTitle ? "balance" : undefined }}>
        {song.title || "Untitled"}
      </h2>
      <p className="mt-4 w-full truncate font-semibold leading-[1.3] opacity-[0.88]"
        style={{ fontSize: design.artistSize }}>{song.artist || "Unknown artist"}</p>
      {showAlbumName && song.album?.trim() ? <p data-instrumental-album
        className="mt-4 w-full truncate font-medium leading-[1.3] opacity-[0.73]"
        style={{ fontSize: design.albumSize }}>{song.album.trim()}</p> : null}
    </div>
    {hasCredits ? <div ref={footerRef} data-card-footer className="absolute min-w-0"
      style={{ left: design.inset, bottom: design.footerBottom, width: titleWidth,
        maxHeight: Math.max(1, availableHeight - design.infoTop - 96) }}>
      <CardFooter showGeneratedWatermark={showGeneratedWatermark} showSharedBy={showSharedBy}
        sharedByText={sharedByText} textColor={textColor} instrumentalAlign={align} />
    </div> : null}
  </div>;
}
