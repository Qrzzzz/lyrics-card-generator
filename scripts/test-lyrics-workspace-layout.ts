import assert from "node:assert/strict";
import {
  __internalLyricsWorkspaceLayout,
  resolveLyricsWorkspaceSplit
} from "../lib/lyrics-workspace-layout";

const {
  DEFAULT_EDITOR_RATIO,
  MIN_EDITOR_WIDTH,
  MIN_TOOLS_WIDTH,
  EXPANDED_GAP,
  MIN_SIDE_BY_SIDE_WIDTH
} = __internalLyricsWorkspaceLayout;

const defaultSplit = resolveLyricsWorkspaceSplit(1220);
assert.equal(defaultSplit.usableWidth, 1212);
assert.equal(defaultSplit.editorWidth, 808, "the lyrics editor keeps two thirds of the usable width");
assert.equal(defaultSplit.toolsWidth, 404, "the tools default to their maximum one-third width");
assert.equal(defaultSplit.gap, 8, "the fixed columns retain a compact visual gutter");
assert.equal(defaultSplit.ratio, DEFAULT_EDITOR_RATIO, "the fixed desktop ratio is two thirds to one third");

const minimumSplit = resolveLyricsWorkspaceSplit(MIN_SIDE_BY_SIDE_WIDTH);
assert.ok(Math.abs(minimumSplit.editorWidth - MIN_EDITOR_WIDTH) < 0.001);
assert.ok(Math.abs(minimumSplit.toolsWidth - MIN_TOOLS_WIDTH) < 0.001);
assert.equal(
  minimumSplit.editorWidth + minimumSplit.toolsWidth + EXPANDED_GAP,
  MIN_SIDE_BY_SIDE_WIDTH,
  "minimum width constraints fit without horizontal overflow"
);

const expandedEditor = resolveLyricsWorkspaceSplit(1220, 0.75);
assert.ok(expandedEditor.editorWidth > defaultSplit.editorWidth, "dragging toward the sidebar widens the lyrics editor");
assert.ok(expandedEditor.toolsWidth >= MIN_TOOLS_WIDTH, "widening the editor still respects the minimum tools width");

const clampedMax = resolveLyricsWorkspaceSplit(1220, 0.95);
assert.ok(clampedMax.toolsWidth >= MIN_TOOLS_WIDTH, "overshooting the drag range clamps at the minimum tools width");
assert.ok(clampedMax.ratio <= __internalLyricsWorkspaceLayout.MAX_EDITOR_RATIO + 0.0001, "ratio clamps at MAX_EDITOR_RATIO");

const clampedMin = resolveLyricsWorkspaceSplit(1220, 0.2);
assert.ok(clampedMin.editorWidth >= MIN_EDITOR_WIDTH, "shrinking the editor clamps at the minimum editor width");
assert.ok(clampedMin.ratio >= __internalLyricsWorkspaceLayout.MIN_EDITOR_RATIO - 0.0001, "ratio clamps at MIN_EDITOR_RATIO");

console.log("Lyrics workspace split layout tests passed");
