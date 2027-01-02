"use client";

import { motion } from "framer-motion";
import type { RefObject } from "react";
import { memo, useEffect, useState } from "react";
import { FontSchemePreviewPanel } from "@/components/editor/font-scheme/FontSchemePreviewPanel";
import { useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { MotionPanel } from "@/components/motion/AppMotionProvider";
import { MotionPresence } from "@/components/motion/AppMotionProvider";
import { LyricCardPreview } from "@/components/preview/LyricCardPreview";
import { FIXED_WHITE_TEXT_COLOR } from "@/lib/card-style-normalize";
import type { createT } from "@/lib/i18n";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import { motionDurations, motionEasings, reducedMotionTransition } from "@/lib/motion/tokens";
import type { CardStyle, CoverArtworkAnalysis, FontScheme, Locale, SongInfo } from "@/lib/types";

export const DESKTOP_PREVIEW_MEDIA_QUERY = "(min-width: 1024px)";

export function useDesktopPreviewViewport() {
  const [isDesktopPreview, setIsDesktopPreview] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia(DESKTOP_PREVIEW_MEDIA_QUERY);
    const updateDesktopPreview = () => setIsDesktopPreview(mediaQuery.matches);

    updateDesktopPreview();
    mediaQuery.addEventListener("change", updateDesktopPreview);

    return () => mediaQuery.removeEventListener("change", updateDesktopPreview);
  }, []);

  return isDesktopPreview;
}

type PreviewPaneProps = {
  isPreviewVisible: boolean;
  onPreviewVisibleChange: (updater: (visible: boolean) => boolean) => void;
  song: SongInfo;
  lyricDocument: LyricDocumentV2;
  style: CardStyle;
  coverArtwork?: CoverArtworkAnalysis;
  cardRef: RefObject<HTMLElement | null>;
  fontSchemePreview: FontScheme | null;
  clearTransitionKey: number;
  measurementKey?: number;
  pressureEnabled?: boolean;
  locale: Locale;
  t: ReturnType<typeof createT>;
};

export const PreviewPane = memo(function PreviewPane({
  isPreviewVisible,
  onPreviewVisibleChange,
  song,
  lyricDocument,
  style,
  coverArtwork,
  cardRef,
  fontSchemePreview,
  clearTransitionKey,
  measurementKey = 0,
  pressureEnabled = true,
  locale,
  t
}: PreviewPaneProps) {
  const reduceMotion = useAppReducedMotion();
  const isDesktopPreview = useDesktopPreviewViewport();
  // Desktop forces the preview open without overwriting the user's mobile collapse preference.
  const previewExpanded = isPreviewVisible || isDesktopPreview;
  const customFontPreview = fontSchemePreview?.mode === "custom" ? fontSchemePreview : null;
  const previewPageTransition = reduceMotion
    ? reducedMotionTransition
    : { duration: motionDurations.slow, ease: motionEasings.emphasized };

  return (
    <MotionPanel
      transition={
        reduceMotion
          ? reducedMotionTransition
          : { duration: motionDurations.slow, delay: 0.05, ease: motionEasings.emphasized }
      }
      className="order-1 min-w-0 lg:sticky lg:top-0 lg:z-20 lg:order-2 lg:self-start"
    >
      <button
        type="button"
        onClick={() => onPreviewVisibleChange((visible) => !visible)}
        aria-controls="lyric-card-preview-content"
        aria-expanded={previewExpanded}
        data-testid="preview-pane-toggle"
        className="app-button mb-3 inline-flex h-10 w-full items-center justify-center rounded-lg px-3 text-sm font-semibold transition lg:hidden"
      >
        {isPreviewVisible ? t("step.hidePreview") : t("step.showPreview")}
      </button>
      <motion.div
        id="lyric-card-preview-content"
        data-testid="preview-pane-content"
        className="min-w-0 overflow-hidden lg:overflow-visible"
        initial={false}
        animate={{ height: previewExpanded ? "auto" : 0, opacity: previewExpanded ? 1 : 0 }}
        transition={
          reduceMotion
            ? reducedMotionTransition
            : { duration: motionDurations.normal, ease: motionEasings.standard }
        }
        aria-hidden={!previewExpanded}
      >
        <div className="relative min-w-0 overflow-hidden" data-testid="preview-pane-view-transition">
          <MotionPresence initial={false} mode="popLayout">
            {customFontPreview ? (
              <motion.div
                key="font-scheme-preview"
                data-testid="font-scheme-preview-transition"
                initial={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: 72 }}
                animate={{ opacity: 1, x: 0 }}
                exit={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: 72 }}
                transition={previewPageTransition}
              >
                <FontSchemePreviewPanel
                  scheme={customFontPreview}
                  textColor={style.textColorMode === "custom" ? style.customTextColor : FIXED_WHITE_TEXT_COLOR}
                  t={t}
                />
              </motion.div>
            ) : (
              <motion.div
                key="lyric-card-preview-page"
                data-testid="lyric-card-preview-transition"
                initial={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: -72 }}
                animate={{ opacity: 1, x: 0 }}
                exit={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: -72 }}
                transition={previewPageTransition}
              >
                <div className="relative min-w-0" data-testid="preview-clear-transition">
                  <MotionPresence mode="popLayout">
                    {/* Only the visible preview remounts to animate a clear; export hosts remain stable. */}
                    <motion.div
                      key={`preview-clear-${clearTransitionKey}`}
                      data-clear-transition-key={clearTransitionKey}
                      initial={reduceMotion ? false : { opacity: 0, x: 72 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduceMotion ? { opacity: 0, x: 0 } : { opacity: 0, x: -72 }}
                      transition={previewPageTransition}
                    >
                      <LyricCardPreview
                        song={song}
                        lyricDocument={lyricDocument}
                        style={style}
                        coverArtwork={coverArtwork}
                        cardRef={cardRef}
                        locale={locale}
                        sticky={false}
                        fitPanel={isDesktopPreview}
                        t={t}
                        measurementKey={measurementKey}
                        pressureEnabled={pressureEnabled}
                      />
                    </motion.div>
                  </MotionPresence>
                </div>
              </motion.div>
            )}
          </MotionPresence>
        </div>
      </motion.div>
    </MotionPanel>
  );
});
