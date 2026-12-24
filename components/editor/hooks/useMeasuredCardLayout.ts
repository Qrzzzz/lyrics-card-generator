"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { AUTO_WIDTH_DEBOUNCE_MS, AUTO_WIDTH_SETTLE_TOLERANCE, chooseAutoWidth, isAutoWidthMeasurementEnabled } from "@/lib/auto-width";
import { measureAutoWidthCandidates } from "@/lib/auto-width";
import { applyEditorStyleChange } from "@/lib/editor/apply-style-change";
import type { AppState, LandscapeLayoutPlan } from "@/lib/types";
import { AUTO_HEIGHT_MAX, AUTO_HEIGHT_MIN, getCardSize } from "@/lib/card-size";
import { getPortraitLayout } from "@/lib/card-layout-engine";
import { proxiedImageUrl } from "@/lib/image-utils";
import { createLandscapeLayoutPlan, normalizeLandscapeLayoutSettings } from "@/lib/landscape-plan";
import { measureLandscapeLayoutHost } from "@/lib/landscape-plan";
import { createLandscapeMeasurementKey } from "@/lib/landscape-measurement-key";

type AppStateSetter = Dispatch<SetStateAction<AppState>>;

type AutoWidthEvaluation = {
  signature: string;
  recommendedWidth: number;
  confidence: "high" | "low";
};

export type AutoWidthReadiness = {
  isEnabled: boolean;
  isStable: boolean;
  isMeasuring: boolean;
  recommendedWidth: number | null;
  confidence: "high" | "low" | null;
};

export function useMeasuredAutoCanvasWidth(
  state: AppState,
  setState: AppStateSetter,
  hostRef: RefObject<HTMLElement | null>
): AutoWidthReadiness {
  const enabled = isAutoWidthMeasurementEnabled(state);
  const signature = useMemo(() => autoWidthMeasurementSignature(state), [state]);
  const [evaluation, setEvaluation] = useState<AutoWidthEvaluation | null>(null);
  // Anchor the input width per semantic signature to prevent measurement feedback loops.
  const anchorRef = useRef({ signature, width: state.style.width });
  if (anchorRef.current.signature !== signature) {
    anchorRef.current = { signature, width: state.style.width };
  }
  const anchorWidth = anchorRef.current.width;

  useEffect(() => {
    if (!enabled) return;

    let active = true;
    let timeout = 0;
    let frame = 0;

    const runMeasurement = async () => {
      try {
        if (typeof document !== "undefined" && document.fonts) {
          await document.fonts.ready;
        }
        // Two frames allow font metrics and the hidden measurement host to finish layout.
        await nextAnimationFrame();
        await nextAnimationFrame();
        if (!active) return;

        const host = hostRef.current;
        if (!host) {
          setEvaluation({ signature, recommendedWidth: anchorWidth, confidence: "low" });
          return;
        }

        const decision = chooseAutoWidth(measureAutoWidthCandidates(host), anchorWidth);
        // Low-confidence candidates are reported but never mutate the canvas width.
        const shouldApply = decision.confidence === "high" &&
          Math.abs(decision.width - anchorWidth) > AUTO_WIDTH_SETTLE_TOLERANCE;
        const recommendedWidth = shouldApply ? decision.width : anchorWidth;
        setEvaluation({ signature, recommendedWidth, confidence: decision.confidence });

        if (!shouldApply) return;
        setState((current) => {
          if (!isAutoWidthMeasurementEnabled(current) || autoWidthMeasurementSignature(current) !== signature) {
            return current;
          }
          if (Math.abs(current.style.width - recommendedWidth) <= AUTO_WIDTH_SETTLE_TOLERANCE) {
            return current;
          }
          return applyEditorStyleChange(current, {
            ...current.style,
            width: recommendedWidth
          });
        });
      } catch {
        if (active) {
          setEvaluation({ signature, recommendedWidth: anchorWidth, confidence: "low" });
        }
      }
    };

    timeout = window.setTimeout(() => {
      frame = requestAnimationFrame(() => void runMeasurement());
    }, AUTO_WIDTH_DEBOUNCE_MS);

    return () => {
      active = false;
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame);
    };
  }, [anchorWidth, enabled, hostRef, setState, signature]);

  if (!enabled) {
    return {
      isEnabled: false,
      isStable: true,
      isMeasuring: false,
      recommendedWidth: null,
      confidence: null
    };
  }

  // A completed measurement is ready only for the exact document/style signature it evaluated.
  const isCurrentEvaluation = evaluation?.signature === signature;
  const isStable = Boolean(
    isCurrentEvaluation &&
    evaluation &&
    Math.abs(evaluation.recommendedWidth - state.style.width) <= AUTO_WIDTH_SETTLE_TOLERANCE
  );
  return {
    isEnabled: true,
    isStable,
    isMeasuring: !isStable,
    recommendedWidth: isCurrentEvaluation ? evaluation?.recommendedWidth ?? null : null,
    confidence: isCurrentEvaluation ? evaluation?.confidence ?? null : null
  };
}

export function autoWidthMeasurementSignature(state: AppState) {
  const style = state.style;
  return JSON.stringify({
    enabled: style.autoWidth === true,
    layoutMode: style.layoutMode ?? "portrait",
    ratio: style.ratio,
    contentMode: style.contentMode,
    lyricDocument: {
      id: state.lyricDocument.id,
      revision: state.lyricDocument.revision
    },
    translationEnabled: style.translationEnabled,
    font: style.font,
    fontScheme: style.fontScheme,
    customFontEnabled: style.customFontEnabled,
    customFontFamily: style.customFontFamily,
    customFontWeight: style.customFontWeight,
    customFontStyle: style.customFontStyle,
    lyricFontSize: style.lyricFontSize,
    translationScale: style.translationScale,
    lineHeight: style.lineHeight,
    align: style.align
  });
}

function nextAnimationFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

export const AUTO_HEIGHT_SETTLE_TOLERANCE = 2;

export function isPortraitCustomAutoHeight(state: AppState) {
  return (
    (state.style.layoutMode ?? "portrait") === "portrait" &&
    state.style.ratio === "custom" &&
    state.style.autoHeight
  );
}

/** Guards auto-height writes against measurements from superseded content. */
export function autoCanvasHeightMeasurementSignature(state: AppState) {
  return JSON.stringify({
    lyricDocument: {
      id: state.lyricDocument.id,
      revision: state.lyricDocument.revision
    },
    locale: state.locale,
    song: {
      album: state.song.album,
      artist: state.song.artist,
      explicit: state.song.explicit,
      coverUrl: state.song.coverUrl,
      proxiedCoverUrl: state.song.proxiedCoverUrl,
      source: state.song.source,
      title: state.song.title
    },
    coverArtwork: state.coverArtwork,
    translationEnabled: state.translationEnabled,
    style: {
      align: state.style.align,
      allowMultiLineTitle: state.style.allowMultiLineTitle,
      instrumentalMultiLineTitle: state.style.instrumentalMultiLineTitle,
      autoHeight: state.style.autoHeight,
      contentMode: state.style.contentMode,
      customFontEnabled: state.style.customFontEnabled,
      customFontFamily: state.style.customFontFamily,
      customFontWeight: state.style.customFontWeight,
      customFontStyle: state.style.customFontStyle,
      font: state.style.font,
      fontScheme: state.style.fontScheme,
      height: state.style.height,
      layoutMode: state.style.layoutMode,
      lineHeight: state.style.lineHeight,
      lyricFontSize: state.style.lyricFontSize,
      ratio: state.style.ratio,
      sharedByText: state.style.sharedByText,
      showCover: state.style.showCover,
      showGeneratedWatermark: state.style.showGeneratedWatermark,
      showAlbumName: state.style.showAlbumName,
      showSharedBy: state.style.showSharedBy,
      showSongInfo: state.style.showSongInfo,
      translationEnabled: state.style.translationEnabled,
      translationScale: state.style.translationScale,
      width: state.style.width
    }
  });
}

export function findExportCard(container: HTMLElement | null) {
  if (!container) {
    return null;
  }

  return container.matches("[data-export-card]")
    ? container
    : container.querySelector<HTMLElement>("[data-export-card]");
}

export function measureAutoCanvasHeight(
  currentState: AppState,
  container: HTMLElement | null
) {
  if (!isPortraitCustomAutoHeight(currentState)) {
    return null;
  }

  const root = findExportCard(container);
  const content = root?.querySelector<HTMLElement>("[data-card-content]");
  const lyrics = root?.querySelector<HTMLElement>("[data-card-lyrics]");
  if (!root || !content || !lyrics) {
    return null;
  }

  const size = getCardSize(currentState.style);
  const coverSourceUrl = currentState.song.proxiedCoverUrl || proxiedImageUrl(currentState.song.coverUrl);
  const layout = getPortraitLayout(size, currentState.style, currentState.song, {
    sourceUrl: coverSourceUrl,
    analysis: currentState.coverArtwork
  });
  const contentStyle = window.getComputedStyle(content);
  const viewport = root.querySelector<HTMLElement>("[data-card-lyrics-viewport]");
  const viewportStyle = viewport ? window.getComputedStyle(viewport) : null;
  const header = root.querySelector<HTMLElement>("[data-card-header]");
  const footer = root.querySelector<HTMLElement>("[data-card-footer]");
  const contentPadding =
    toPixels(contentStyle.paddingTop) +
    toPixels(contentStyle.paddingBottom);
  const viewportPadding = viewportStyle
    ? toPixels(viewportStyle.paddingTop) + toPixels(viewportStyle.paddingBottom)
    : 0;
  const headerHeight = header?.scrollHeight ?? 0;
  const footerHeight = footer?.scrollHeight ?? 0;
  const lyricsHeight = lyrics.scrollHeight;
  const headerGap = headerHeight > 0 ? Math.max(24, Math.round(size.height * 0.022)) : 0;
  const footerGap = footerHeight > 0 ? Math.max(18, Math.round(size.height * 0.014)) : 0;
  // Reconstruct the safe content height, then add the layout engine's non-content chrome.
  const requiredSafeHeight =
    contentPadding + headerHeight + headerGap + viewportPadding + lyricsHeight + footerGap + footerHeight;
  const chromeHeight = size.height - layout.safeRect.height;
  const nextHeight = Math.ceil(chromeHeight + requiredSafeHeight);

  return Math.min(AUTO_HEIGHT_MAX, Math.max(AUTO_HEIGHT_MIN, nextHeight));
}

function toPixels(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type LandscapeLayoutReadiness = {
  isEnabled: boolean;
  isStable: boolean;
  isMeasuring: boolean;
  plan: LandscapeLayoutPlan | null;
};

export function useMeasuredLandscapeLayout(
  state: AppState,
  setState: Dispatch<SetStateAction<AppState>>,
  hostRef: RefObject<HTMLElement | null>
): LandscapeLayoutReadiness {
  const enabled = (state.style.layoutMode ?? "portrait") === "landscape" && state.style.contentMode === "lyrics";
  const signature = useMemo(() => createLandscapeMeasurementKey(state), [state]);
  const [evaluatedKey, setEvaluatedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let frame = 0;
    const run = async () => {
      if (document.fonts) await document.fonts.ready;
      await nextFrame();
      await nextFrame();
      if (!active) return;
      const host = hostRef.current;
      const measurement = host ? measureLandscapeLayoutHost(host) : null;
      if (!measurement) return;
      const plan = createLandscapeLayoutPlan({
        measurementKey: signature,
        settings: normalizeLandscapeLayoutSettings(state.style.landscapeLayout, state.lastLandscapeSize),
        ...measurement
      });
      if (!plan || !active) return;
      setEvaluatedKey(signature);
      setState((current) => {
        if (createLandscapeMeasurementKey(current) !== signature) return current;
        if (samePlan(current.style.landscapePlan, plan)) return current;
        return { ...current, style: { ...current.style, landscapePlan: plan } };
      });
    };
    frame = requestAnimationFrame(() => void run());
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [enabled, hostRef, setState, signature, state.lastLandscapeSize, state.style.landscapeLayout]);

  if (!enabled) return { isEnabled: false, isStable: true, isMeasuring: false, plan: null };
  const plan = state.style.landscapePlan?.measurementKey === signature ? state.style.landscapePlan : null;
  const isStable = Boolean(plan && evaluatedKey === signature);
  return { isEnabled: true, isStable, isMeasuring: !isStable, plan };
}

function samePlan(left: LandscapeLayoutPlan | undefined, right: LandscapeLayoutPlan) {
  return Boolean(left && JSON.stringify(left) === JSON.stringify(right));
}

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}
