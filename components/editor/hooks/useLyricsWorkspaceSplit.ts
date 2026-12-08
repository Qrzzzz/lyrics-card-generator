"use client";

import { useState } from "react";
import { useResizableSplit } from "@/components/editor/hooks/useResizableSplit";
import {
  __internalLyricsWorkspaceLayout,
  resolveLyricsWorkspaceSplit
} from "@/lib/lyrics-workspace-layout";

const LYRICS_WORKSPACE_DESKTOP_QUERY = "(min-width: 900px)";

export function useLyricsWorkspaceSplit(enabled = true) {
  const [requestedRatio, setRequestedRatio] = useState(
    __internalLyricsWorkspaceLayout.DEFAULT_EDITOR_RATIO
  );
  const split = useResizableSplit({
    enabled,
    requestedRatio,
    onRequestedRatioChange: setRequestedRatio,
    defaultRatio: __internalLyricsWorkspaceLayout.DEFAULT_EDITOR_RATIO,
    minRatio: __internalLyricsWorkspaceLayout.MIN_EDITOR_RATIO,
    maxRatio: __internalLyricsWorkspaceLayout.MAX_EDITOR_RATIO,
    minLeadingWidth: __internalLyricsWorkspaceLayout.MIN_EDITOR_WIDTH,
    minTrailingWidth: __internalLyricsWorkspaceLayout.MIN_TOOLS_WIDTH,
    gap: __internalLyricsWorkspaceLayout.EXPANDED_GAP,
    desktopQuery: LYRICS_WORKSPACE_DESKTOP_QUERY
  });

  const geometry = resolveLyricsWorkspaceSplit(
    split.geometry.viewportWidth,
    requestedRatio
  );
  // Both CSS intent and measured minimum width must agree before enabling side-by-side editors.
  const isDesktop =
    split.isDesktop &&
    split.geometry.viewportWidth >= __internalLyricsWorkspaceLayout.MIN_SIDE_BY_SIDE_WIDTH;

  return {
    ...split,
    geometry,
    isDesktop
  };
}
