"use client";

import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { resolveResizableSplit, resolveSplitKeyboardRatio, resolveSplitPointerRatio, type ResizableSplitGeometry } from "@/lib/resizable-split";
import { __internalLyricsWorkspaceLayout, resolveLyricsWorkspaceSplit } from "@/lib/lyrics-workspace-layout";

type UseResizableSplitInput = {
  enabled?: boolean;
  requestedRatio: number;
  onRequestedRatioChange: (ratio: number) => void;
  defaultRatio: number;
  minRatio: number;
  maxRatio: number;
  minLeadingWidth: number;
  minTrailingWidth: number;
  gap: number;
  desktopQuery: string;
  minimumViewportWidth?: number;
};

export function useResizableSplit({
  enabled = true,
  requestedRatio,
  onRequestedRatioChange,
  defaultRatio,
  minRatio,
  maxRatio,
  minLeadingWidth,
  minTrailingWidth,
  gap,
  desktopQuery,
  minimumViewportWidth = 0
}: UseResizableSplitInput) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [matchesDesktopQuery, setMatchesDesktopQuery] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  // Geometry may clamp the effective ratio without overwriting the user's requested ratio.
  const geometry = resolveResizableSplit({
    viewportWidth,
    requestedRatio,
    defaultRatio,
    minRatio,
    maxRatio,
    minLeadingWidth,
    minTrailingWidth,
    gap
  });
  const isDesktop = matchesDesktopQuery && viewportWidth >= minimumViewportWidth;

  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }

    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    let frame = 0;
    const mediaQuery = window.matchMedia(desktopQuery);
    const update = () => {
      // Coalesce ResizeObserver and media-query changes into one geometry update per frame.
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        setViewportWidth(viewport.getBoundingClientRect().width);
        setMatchesDesktopQuery(mediaQuery.matches);
      });
    };

    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    mediaQuery.addEventListener("change", update);
    update();

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      mediaQuery.removeEventListener("change", update);
    };
  }, [desktopQuery, enabled]);

  function updateRatioFromPointer(clientX: number) {
    const viewport = viewportRef.current;
    if (!viewport || !isDesktop) {
      return;
    }

    const rect = viewport.getBoundingClientRect();
    onRequestedRatioChange(resolveSplitPointerRatio({
      clientX,
      viewportLeft: rect.left,
      viewportWidth: rect.width,
      gap: geometry.gap,
      minRatio,
      maxRatio
    }));
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!isDesktop) {
      return;
    }

    event.preventDefault();
    activePointerIdRef.current = event.pointerId;
    // Pointer capture keeps the drag continuous after the pointer leaves the narrow separator.
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
    updateRatioFromPointer(event.clientX);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    event.preventDefault();
    updateRatioFromPointer(event.clientX);
  }

  function finishPointerInteraction(event: PointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    updateRatioFromPointer(event.clientX);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    activePointerIdRef.current = null;
    setIsDragging(false);
  }

  function handleLostPointerCapture() {
    activePointerIdRef.current = null;
    setIsDragging(false);
  }

  function handlePointerCancel(event: PointerEvent<HTMLDivElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    activePointerIdRef.current = null;
    setIsDragging(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const nextRatio = resolveSplitKeyboardRatio({
      key: event.key,
      shiftKey: event.shiftKey,
      currentRatio: geometry.ratio,
      minRatio,
      maxRatio
    });
    if (nextRatio === null) {
      return;
    }

    event.preventDefault();
    onRequestedRatioChange(nextRatio);
  }

  function reset() {
    onRequestedRatioChange(defaultRatio);
  }

  return {
    viewportRef: viewportRef as RefObject<HTMLDivElement | null>,
    geometry,
    isDesktop,
    isDragging,
    reset,
    separatorProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: finishPointerInteraction,
      onPointerCancel: handlePointerCancel,
      onLostPointerCapture: handleLostPointerCapture,
      onKeyDown: handleKeyDown,
      onDoubleClick: reset
    }
  };
}

const LYRICS_WORKSPACE_DESKTOP_QUERY = "(min-width: 900px)";

export function useLyricsWorkspaceSplit(bilingual = false) {
  const minEditor = bilingual ? __internalLyricsWorkspaceLayout.MIN_BILINGUAL_WIDTH : __internalLyricsWorkspaceLayout.MIN_EDITOR_WIDTH;
  const [requestedRatio, setRequestedRatio] = useState(
    __internalLyricsWorkspaceLayout.DEFAULT_EDITOR_RATIO
  );
  const split = useResizableSplit({
    enabled: true,
    requestedRatio,
    onRequestedRatioChange: setRequestedRatio,
    defaultRatio: __internalLyricsWorkspaceLayout.DEFAULT_EDITOR_RATIO,
    minRatio: __internalLyricsWorkspaceLayout.MIN_EDITOR_RATIO,
    maxRatio: __internalLyricsWorkspaceLayout.MAX_EDITOR_RATIO,
    minLeadingWidth: minEditor,
    minTrailingWidth: __internalLyricsWorkspaceLayout.MIN_TOOLS_WIDTH,
    gap: __internalLyricsWorkspaceLayout.EXPANDED_GAP,
    desktopQuery: LYRICS_WORKSPACE_DESKTOP_QUERY
  });

  const geometry = resolveLyricsWorkspaceSplit(
    split.geometry.viewportWidth,
    requestedRatio,
    bilingual
  );
  // Both CSS intent and measured minimum width must agree before enabling side-by-side editors.
  const isDesktop =
    split.isDesktop &&
    split.geometry.viewportWidth >= minEditor + __internalLyricsWorkspaceLayout.MIN_TOOLS_WIDTH + __internalLyricsWorkspaceLayout.EXPANDED_GAP;

  return {
    ...split,
    geometry,
    isDesktop
  };
}

export const DESKTOP_WORKBENCH_QUERY = "(min-width: 1024px)";
const DEFAULT_SETTINGS_RATIO = 0.5;
const MIN_SETTINGS_RATIO = 0.5;
const MAX_SETTINGS_RATIO = 2 / 3;
const MIN_SETTINGS_WIDTH = 440;
const MIN_PREVIEW_WIDTH = 360;
const WORKBENCH_GAP = 20;

type ResolvePreviewWorkbenchSplitInput = {
  viewportWidth: number;
  requestedRatio: number;
  gap?: number;
  minSettingsRatio?: number;
  maxSettingsRatio?: number;
  minSettingsWidth?: number;
  minPreviewWidth?: number;
};

export type PreviewWorkbenchSplitGeometry = ResizableSplitGeometry & {
  settingsWidth: number;
  previewWidth: number;
};

export type PreviewWorkbenchTrackGeometry = {
  editorWidth: number;
  previewWidth: number;
  exportWidth: number;
  offset: number;
};

export function resolvePreviewWorkbenchSplit({
  viewportWidth,
  requestedRatio,
  gap = WORKBENCH_GAP,
  minSettingsRatio = MIN_SETTINGS_RATIO,
  maxSettingsRatio = MAX_SETTINGS_RATIO,
  minSettingsWidth = MIN_SETTINGS_WIDTH,
  minPreviewWidth = MIN_PREVIEW_WIDTH
}: ResolvePreviewWorkbenchSplitInput): PreviewWorkbenchSplitGeometry {
  const split = resolveResizableSplit({
    viewportWidth,
    requestedRatio,
    defaultRatio: DEFAULT_SETTINGS_RATIO,
    minRatio: minSettingsRatio,
    maxRatio: maxSettingsRatio,
    minLeadingWidth: minSettingsWidth,
    minTrailingWidth: minPreviewWidth,
    gap
  });
  return {
    ...split,
    settingsWidth: split.leadingWidth,
    previewWidth: split.trailingWidth
  };
}

export function resolvePreviewWorkbenchTrack(
  split: PreviewWorkbenchSplitGeometry,
  exportActive: boolean
): PreviewWorkbenchTrackGeometry {
  if (!exportActive) {
    return {
      editorWidth: split.settingsWidth,
      previewWidth: split.previewWidth,
      exportWidth: split.settingsWidth,
      offset: 0
    };
  }

  // Export slides a three-panel track; equal widths keep the preview centered during the transition.
  const balancedPanelWidth = split.usableWidth / 2;
  return {
    editorWidth: balancedPanelWidth,
    previewWidth: balancedPanelWidth,
    exportWidth: balancedPanelWidth,
    offset: split.viewportWidth > 0 ? -(balancedPanelWidth + split.gap) : 0
  };
}

export function usePreviewWorkbenchSplit(enabled = true) {
  const [requestedRatio, setRequestedRatio] = useState(DEFAULT_SETTINGS_RATIO);
  const split = useResizableSplit({
    enabled,
    requestedRatio,
    onRequestedRatioChange: setRequestedRatio,
    defaultRatio: DEFAULT_SETTINGS_RATIO,
    minRatio: MIN_SETTINGS_RATIO,
    maxRatio: MAX_SETTINGS_RATIO,
    minLeadingWidth: MIN_SETTINGS_WIDTH,
    minTrailingWidth: MIN_PREVIEW_WIDTH,
    gap: WORKBENCH_GAP,
    desktopQuery: DESKTOP_WORKBENCH_QUERY
  });

  return {
    ...split,
    geometry: resolvePreviewWorkbenchSplit({
      viewportWidth: split.geometry.viewportWidth,
      requestedRatio
    })
  };
}

export const __internalPreviewWorkbenchSplit = {
  DEFAULT_SETTINGS_RATIO,
  MIN_SETTINGS_RATIO,
  MAX_SETTINGS_RATIO,
  MIN_SETTINGS_WIDTH,
  MIN_PREVIEW_WIDTH,
  WORKBENCH_GAP
};
