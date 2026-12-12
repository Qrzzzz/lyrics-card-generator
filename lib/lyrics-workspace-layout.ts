import {
  resolveResizableSplit,
  type ResizableSplitGeometry
} from "@/lib/resizable-split";

const DEFAULT_EDITOR_RATIO = 0.74;
const MIN_EDITOR_RATIO = 0.55;
const MAX_EDITOR_RATIO = 0.78;
const MIN_EDITOR_WIDTH = 600;
// Two 340px text columns, their borders, scrollbar, gap and editor padding.
const MIN_BILINGUAL_WIDTH = 724;
const MIN_TOOLS_WIDTH = 300;
const EXPANDED_GAP = 8;
const MIN_SIDE_BY_SIDE_WIDTH = MIN_EDITOR_WIDTH + MIN_TOOLS_WIDTH + EXPANDED_GAP;

export type LyricsWorkspaceSplitGeometry = ResizableSplitGeometry & {
  editorWidth: number;
  toolsWidth: number;
};

export function resolveLyricsWorkspaceSplit(
  viewportWidth: number,
  requestedRatio = DEFAULT_EDITOR_RATIO,
  bilingual = false
): LyricsWorkspaceSplitGeometry {
  const split = resolveResizableSplit({
    viewportWidth,
    requestedRatio,
    defaultRatio: DEFAULT_EDITOR_RATIO,
    minRatio: MIN_EDITOR_RATIO,
    maxRatio: MAX_EDITOR_RATIO,
    minLeadingWidth: bilingual ? MIN_BILINGUAL_WIDTH : MIN_EDITOR_WIDTH,
    minTrailingWidth: MIN_TOOLS_WIDTH,
    gap: EXPANDED_GAP
  });

  return {
    ...split,
    editorWidth: split.leadingWidth,
    toolsWidth: split.trailingWidth
  };
}

export const __internalLyricsWorkspaceLayout = {
  DEFAULT_EDITOR_RATIO,
  MIN_EDITOR_RATIO,
  MAX_EDITOR_RATIO,
  MIN_EDITOR_WIDTH,
  MIN_BILINGUAL_WIDTH,
  MIN_TOOLS_WIDTH,
  EXPANDED_GAP,
  MIN_SIDE_BY_SIDE_WIDTH
};
