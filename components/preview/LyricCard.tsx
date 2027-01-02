"use client";

import { memo, useEffect, useState } from "react";
import type { SyntheticEvent } from "react";
import { AdaptiveAlbumArtwork } from "@/components/preview/AdaptiveAlbumArtwork";
import { InstrumentalBlock } from "@/components/preview/InstrumentalBlock";
import { LandscapeLyricCard } from "@/components/preview/LandscapeLyricCard";
import { LyricsBlock } from "@/components/preview/LyricsBlock";
import { CardBackground } from "@/components/preview/CardBackground";
import { LyricLightLayer } from "@/components/preview/LyricLightLayer";
import { resolveCardTextColor } from "@/lib/palette-background";
import { PortraitFooter } from "@/components/preview/CardFooter";
import { ExplicitBadge } from "@/components/preview/ExplicitBadge";
import {
  CARD_ARTWORK_BOX_SHADOW,
  CARD_ARTWORK_DROP_SHADOW,
  resolveCardContentTextShadow
} from "@/lib/card-layout-engine";
import { getCardSize as resolveCardSize } from "@/lib/card-size";
import { getPortraitLayout } from "@/lib/card-layout-engine";
import { normalizeCardStyle } from "@/lib/card-style-normalize";
import { cardFontStyle, fontClassName } from "@/lib/fonts";
import { proxiedImageUrl } from "@/lib/image-utils";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import type { CardStyle, CoverArtworkAnalysis, Locale, SongInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

export function getCardSize(style: CardStyle) {
  return resolveCardSize(style);
}

export const LyricCard = memo(function LyricCard({
  song,
  lyricDocument,
  style: rawStyle,
  coverArtwork
}: {
  song: SongInfo;
  lyricDocument: LyricDocumentV2;
  style: CardStyle;
  coverArtwork?: CoverArtworkAnalysis;
  locale?: Locale;
}) {
  // Normalization gives portrait and landscape renderers one stable compatibility contract.
  const style = normalizeCardStyle(rawStyle, { preserveDerivedLandscapePlan: true });
  const cover = song.proxiedCoverUrl || proxiedImageUrl(song.coverUrl);
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    // A new URL gets its own load attempt even if the previous cover failed.
    setCoverFailed(false);
  }, [cover]);

  if ((style.layoutMode ?? "portrait") === "landscape") {
    return <LandscapeLyricCard song={song} lyricDocument={lyricDocument} style={style} coverArtwork={coverArtwork} />;
  }

  const size = getCardSize(style);
  const activeCover = coverFailed ? "" : cover;
  const fontStyle = cardFontStyle(style);
  const contentMode = style.contentMode ?? "lyrics";
  const lightMaterial = contentMode === "lyrics" && style.lyricMaterial === "light";
  const textColor = lightMaterial ? "#FFFFFF" : resolveCardTextColor(style);
  const showGeneratedWatermark = style.showGeneratedWatermark ?? style.showWatermark;
  const layout = getPortraitLayout(size, style, song, {
    sourceUrl: activeCover,
    analysis: coverArtwork
  });

  // Measurement and export-readiness hooks treat the card data attributes as a DOM contract.
  return (
    <article
      className={cn("relative isolate overflow-hidden bg-[#111216] text-white", fontClassName(style.font))}
      style={{ width: size.width, height: size.height, ...fontStyle }}
      data-export-card="true"
    >
      <CardBackground style={style} width={size.width} height={size.height} />
      {lightMaterial && (
        <LyricLightLayer song={song} style={style} lyrics={lyricDocument} rect={layout.lyricsRect} />
      )}
      <div
        data-card-safe
        className="absolute"
        style={{
          left: layout.safeRect.x,
          top: layout.safeRect.y,
          width: layout.safeRect.width,
          height: layout.safeRect.height
        }}
      >
        <div
          data-card-content
          className={cn("relative flex h-full w-full flex-col overflow-hidden rounded-none bg-transparent backdrop-blur-0",
            contentMode !== "instrumental" && "border border-transparent px-[18px] pt-[18px] pb-[8px]")}
          style={{ textShadow: resolveCardContentTextShadow(textColor) }}
        >
          {(style.showCover || style.showSongInfo) && contentMode !== "instrumental" && layout.headerRect ? (
            <header
              data-card-header
              className="flex shrink-0 items-center gap-10"
              style={{ minHeight: layout.headerRect.height }}
            >
              {style.showCover ? (
                <AlbumCover
                  coverUrl={activeCover}
                  originalCoverUrl={song.originalCoverUrl}
                  normalizedCoverUrl={song.coverUrl}
                  proxiedCoverUrl={song.proxiedCoverUrl}
                  analysis={coverArtwork}
                  width={layout.coverRect?.width ?? 196}
                  height={layout.coverRect?.height ?? 196}
                  onError={() => setCoverFailed(true)}
                />
              ) : null}
              {style.showSongInfo ? (
                <div data-card-song-info className="flex min-h-[196px] min-w-0 flex-col justify-center py-0">
                  <h1
                    className={cn(
                      "text-[51px] font-black leading-[1.48] tracking-normal",
                      style.allowMultiLineTitle ? "multi-line-title" : "truncate"
                    )}
                    style={{ color: textColor, fontWeight: "var(--card-title-weight, 900)" }}
                    data-allow-multi-line-title={style.allowMultiLineTitle ? "true" : "false"}
                  >
                    {style.allowMultiLineTitle ? (
                      <>
                        <span>{song.title || "Untitled"}</span>{" "}
                        <ExplicitBadge show={song.explicit} />
                      </>
                    ) : (
                      <span className="inline-flex max-w-full min-w-0 items-center gap-[0.22em] align-middle">
                        <span className="min-w-0 truncate">{song.title || "Untitled"}</span>
                        <ExplicitBadge show={song.explicit} />
                      </span>
                    )}
                  </h1>
                  <p
                    className="mt-4 truncate text-[35px] font-semibold leading-[1.5]"
                    style={{ color: withAlpha(textColor, 0.64) }}
                  >
                    {song.artist || "Unknown artist"}
                  </p>
                  {style.showAlbumName && song.album ? (
                    <p
                      className="mt-3 truncate text-[27px] font-medium leading-[1.42]"
                      style={{ color: withAlpha(textColor, 0.48) }}
                    >
                      {song.album}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </header>
          ) : null}

          <div
            data-card-lyrics-viewport
            className={cn(
              "flex min-h-0 flex-1 items-center",
              contentMode === "instrumental" ? "justify-center py-0" : "pt-8 pb-4",
              contentMode === "lyrics" ? "overflow-hidden" : "justify-center"
            )}
            style={{
              width: layout.lyricsRect.width,
              marginLeft: style.align === "center" ? "auto" : 0,
              marginRight: style.align === "center" ? "auto" : undefined
            }}
          >
            {contentMode === "instrumental" ? (
              <InstrumentalBlock
                fontFamily={fontStyle?.fontFamily}
                song={song}
                coverUrl={activeCover}
                align={style.align}
                onCoverError={() => setCoverFailed(true)}
                textColor={textColor}
                showAlbumName={style.showAlbumName}
                allowMultiLineTitle={style.instrumentalMultiLineTitle ?? true}
                availableWidth={layout.lyricsRect.width}
                availableHeight={layout.lyricsRect.height}
                showGeneratedWatermark={showGeneratedWatermark}
                showSharedBy={style.showSharedBy}
                sharedByText={style.sharedByText}
              />
            ) : (
              <LyricsBlock
                lyricDocument={lyricDocument}
                translationEnabled={style.translationEnabled}
                lyricFontSize={style.lyricFontSize}
                translationScale={style.translationScale}
                translationOpacity={style.backgroundMode === "palette" ? 0.9 : undefined}
                lineHeight={style.lineHeight}
                textColor={textColor}
                align={style.align}
                autoWidth={style.autoWidth === true}
              />
            )}
          </div>

          {contentMode !== "instrumental" ? <div data-card-footer className="shrink-0" style={{
            width: layout.lyricsRect.width,
            marginLeft: style.align === "center" ? "auto" : 0,
            marginRight: style.align === "center" ? "auto" : undefined
          }}>
            <PortraitFooter
              showGeneratedWatermark={showGeneratedWatermark}
              showSharedBy={style.showSharedBy}
              sharedByText={style.sharedByText}
              textColor={textColor}
            />
          </div> : null}
        </div>
      </div>
    </article>
  );
});

function AlbumCover({
  coverUrl,
  originalCoverUrl,
  normalizedCoverUrl,
  proxiedCoverUrl,
  analysis,
  width,
  height,
  onError
}: {
  coverUrl?: string;
  originalCoverUrl?: string;
  normalizedCoverUrl?: string;
  proxiedCoverUrl?: string;
  analysis?: CoverArtworkAnalysis;
  width: number;
  height: number;
  onError: () => void;
}) {
  function onLoad(event: SyntheticEvent<HTMLImageElement>) {
    if (process.env.NODE_ENV !== "development") {
      return;
    }

    const image = event.currentTarget;
    console.debug("[Lyric Card Generator] AlbumCover debug", {
      originalCoverUrl,
      normalizedCoverUrl,
      proxiedCoverUrl,
      displayedCoverUrl: coverUrl,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      renderedWidth: width,
      renderedHeight: height
    });
  }

  return (
    <AdaptiveAlbumArtwork
      sourceUrl={coverUrl}
      analysis={analysis}
      resolvedSize={{ width, height }}
      borderRadius={44}
      dropShadow={CARD_ARTWORK_DROP_SHADOW}
      boxShadow={CARD_ARTWORK_BOX_SHADOW}
      onLoad={onLoad}
      onError={onError}
      placeholderClassName="bg-black/10"
      testId="portrait-album-artwork"
    />
  );
}

function withAlpha(hex: string, alpha: number) {
  const normalized = hex.replace("#", "");
  if (normalized.length !== 6) {
    return hex;
  }

  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}
