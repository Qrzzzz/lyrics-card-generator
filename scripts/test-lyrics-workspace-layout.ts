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

console.log("Lyrics workspace split layout tests passed");
