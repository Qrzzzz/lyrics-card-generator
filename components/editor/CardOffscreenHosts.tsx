"use client";

import { memo, useMemo, type CSSProperties, type ReactNode, type RefObject } from "react";
import { LandscapeAccessories, hasLandscapeAccessories } from "@/components/preview/CardFooter";
import { LandscapeLyricsContent } from "@/components/preview/LandscapeLyricsContent";
import { LandscapeSongMetadata } from "@/components/preview/LandscapeSongMetadata";
import { LyricCard } from "@/components/preview/LyricCard";
import { LyricsBlock } from "@/components/preview/LyricsBlock";
import { getArtworkAspectRatio, resolveAdaptiveArtworkSize } from "@/lib/artwork-geometry";
import { getAutoWidthCandidates, isAutoWidthMeasurementEnabled } from "@/lib/auto-width";
import { getPortraitLayout } from "@/lib/card-layout-engine";
import { getCardSize } from "@/lib/card-size";
import { cardFontStyle, fontClassName } from "@/lib/fonts";
import { proxiedImageUrl } from "@/lib/image-utils";
import {
  getLandscapeLyricsWidthCandidates,
  normalizeLandscapeLayoutSettings
} from "@/lib/landscape-plan";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import type { AppState, CardStyle, CoverArtworkAnalysis, Locale, SongInfo } from "@/lib/types";

const OFFSCREEN_BASE_STYLE: CSSProperties = {
  position: "fixed",
  left: "-100000px",
  top: 0,
  pointerEvents: "none"
};

const MEASUREMENT_SHELL_STYLE: CSSProperties = {
  ...OFFSCREEN_BASE_STYLE,
  width: 1,
  height: 1,
  opacity: 0
};

const LEFT_BASE_WIDTH = 480;

function OffscreenHostShell({
  hostRef,
  style,
  children,
  ...dataProps
}: {
  hostRef?: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  children: ReactNode;
} & Record<string, unknown>) {
  return (
    <div ref={hostRef} aria-hidden="true" inert style={style} {...dataProps}>
      {children}
    </div>
  );
}

export type ExportCardHostProps = {
  song: SongInfo;
  lyricDocument: LyricDocumentV2;
  style: CardStyle;
  coverArtwork?: CoverArtworkAnalysis;
  exportCardRef: RefObject<HTMLElement | null>;
  locale?: Locale;
  snapshotId?: string;
};

/**
 * Keeps an unscaled export card mounted even when the visible preview is absent.
 * The off-screen positioning belongs to the outer shell so the referenced node
 * can be cloned by html-to-image without inheriting hiding or transform styles.
 */
export const ExportCardHost = memo(function ExportCardHost({
  song,
  lyricDocument,
  style,
  coverArtwork,
  exportCardRef,
  locale = "en",
  snapshotId
}: ExportCardHostProps) {
  const size = getCardSize(style);
  const shellStyle = useMemo(
    () => ({ ...OFFSCREEN_BASE_STYLE, width: size.width, height: size.height }),
    [size.width, size.height]
  );
  const contentStyle = useMemo(
    () => ({ width: size.width, height: size.height }),
    [size.width, size.height]
  );

  return (
    <OffscreenHostShell
      data-export-card-host
      style={shellStyle}
    >
      <div
        ref={exportCardRef as RefObject<HTMLDivElement | null>}
        data-export-card-host-content
        data-export-snapshot-id={snapshotId}
        style={contentStyle}
      >
        <LyricCard song={song} lyricDocument={lyricDocument} style={style} coverArtwork={coverArtwork} locale={locale} />
      </div>
    </OffscreenHostShell>
  );
});

/** Renders one inert, full-fidelity lyric tree that is reused across candidate widths. */
export const AutoWidthMeasurementHost = memo(function AutoWidthMeasurementHost({
  state,
  hostRef
}: {
  state: AppState;
  hostRef: RefObject<HTMLDivElement | null>;
}) {
  const enabled = isAutoWidthMeasurementEnabled(state);
  const { initialCandidate, serializedGrid } = useMemo(() => {
    if (!enabled) {
      return { initialCandidate: null, serializedGrid: "" };
    }
    const measurementGrid = getAutoWidthCandidates().map((canvasWidth) => {
      const candidateStyle = { ...state.style, width: canvasWidth };
      const layout = getPortraitLayout({ width: canvasWidth, height: state.style.height }, candidateStyle, state.song);
      return { canvasWidth, contentWidth: layout.lyricsRect.width };
    });
    return {
      initialCandidate: measurementGrid[0] ?? null,
      serializedGrid: JSON.stringify(measurementGrid)
    };
  }, [enabled, state.song, state.style]);

  if (!enabled || !initialCandidate) return null;

  return (
    <OffscreenHostShell
      hostRef={hostRef}
      data-auto-width-measurement-host
      data-auto-width-measurement-grid={serializedGrid}
      style={MEASUREMENT_SHELL_STYLE}
    >
      <div
        data-auto-width-candidate={initialCandidate.canvasWidth}
        className={fontClassName(state.style.font)}
        style={{ ...cardFontStyle(state.style), width: initialCandidate.contentWidth }}
      >
        <LyricsBlock
          lyricDocument={state.lyricDocument}
          translationEnabled={state.style.translationEnabled}
          lyricFontSize={state.style.lyricFontSize}
          translationScale={state.style.translationScale}
          lineHeight={state.style.lineHeight}
          textColor={state.style.resolvedTextColor || "#FFFFFF"}
          align={state.style.align}
          autoWidth
        />
      </div>
    </OffscreenHostShell>
  );
});

export const LandscapeLayoutMeasurementHost = memo(function LandscapeLayoutMeasurementHost({
  state,
  hostRef
}: {
  state: AppState;
  hostRef: RefObject<HTMLDivElement | null>;
}) {
  const enabled = (state.style.layoutMode ?? "portrait") === "landscape" && state.style.contentMode === "lyrics";
  const activeCover = state.song.proxiedCoverUrl || proxiedImageUrl(state.song.coverUrl);

  const { widths, serializedWidths, coverSize, serializedCoverSize } = useMemo(() => {
    if (!enabled) {
      return {
        widths: [] as number[],
        serializedWidths: "",
        coverSize: { width: LEFT_BASE_WIDTH, height: LEFT_BASE_WIDTH },
        serializedCoverSize: ""
      };
    }
    const settings = normalizeLandscapeLayoutSettings(state.style.landscapeLayout, state.lastLandscapeSize);
    const nextWidths = getLandscapeLyricsWidthCandidates(settings);
    const nextCoverSize = resolveAdaptiveArtworkSize({
      baseSize: LEFT_BASE_WIDTH,
      aspectRatio: getArtworkAspectRatio(activeCover, state.coverArtwork),
      maxWidth: LEFT_BASE_WIDTH,
      maxHeight: LEFT_BASE_WIDTH
    });
    return {
      widths: nextWidths,
      serializedWidths: JSON.stringify(nextWidths),
      coverSize: nextCoverSize,
      serializedCoverSize: JSON.stringify({ width: nextCoverSize.width, height: nextCoverSize.height })
    };
  }, [activeCover, enabled, state.coverArtwork, state.lastLandscapeSize, state.style.landscapeLayout]);

  if (!enabled) return null;

  const showGeneratedWatermark = state.style.showGeneratedWatermark ?? state.style.showWatermark;
  const hasAccessories = hasLandscapeAccessories({
    showSharedBy: state.style.showSharedBy,
    sharedByText: state.style.sharedByText,
    showGeneratedWatermark
  });
  const fontClass = fontClassName(state.style.font);
  const fontStyle = cardFontStyle(state.style);
  const textColor = state.style.resolvedTextColor || "#FFFFFF";

  return (
    <OffscreenHostShell
      hostRef={hostRef}
      data-landscape-measurement-host
      data-landscape-measurement-widths={serializedWidths}
      data-landscape-cover-size={serializedCoverSize}
      style={MEASUREMENT_SHELL_STYLE}
    >
      <div data-landscape-lyrics-candidate className={fontClass} style={{ ...fontStyle, width: widths[0] }}>
        <LandscapeLyricsContent
          lyricDocument={state.lyricDocument}
          translationEnabled={state.style.translationEnabled}
          lyricFontSize={state.style.lyricFontSize}
          translationScale={state.style.translationScale}
          lineHeight={state.style.lineHeight}
          textColor={textColor}
          align={state.style.align}
          measurement
        />
      </div>
      <div data-landscape-left-metadata-measure className={fontClass} style={{ ...fontStyle, width: LEFT_BASE_WIDTH }}>
        <LandscapeSongMetadata
          song={state.song}
          textColor={textColor}
          showAlbumName={state.style.showAlbumName}
          measurement
        />
      </div>
      {hasAccessories ? (
        <div data-landscape-left-accessories-measure className={fontClass} style={{ ...fontStyle, width: coverSize.width }}>
          <LandscapeAccessories
            showSharedBy={state.style.showSharedBy}
            sharedByText={state.style.sharedByText}
            showGeneratedWatermark={showGeneratedWatermark}
            textColor={textColor}
          />
        </div>
      ) : null}
    </OffscreenHostShell>
  );
});
