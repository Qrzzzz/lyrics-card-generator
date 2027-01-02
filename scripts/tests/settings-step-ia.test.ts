import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("editor settings IA places canvas sizing & multi-line title in typography, color controls with background, and content mode in lyrics workspace", () => {
  const stylePanel = readFileSync("components/editor/StylePanel.tsx", "utf8");
  const lyricsWorkspace = readFileSync("components/editor/LyricsWorkspace.tsx", "utf8");

  const fontPanelMatch = stylePanel.match(/export function FontSchemeSettingsPanel[\s\S]*?^\}$/m);
  const layoutPanelMatch = stylePanel.match(/export function LayoutSettingsPanel[\s\S]*?^\}$/m);
  const typographyMatch = stylePanel.match(/function TypographySettings[\s\S]*?^\}$/m);
  const visualPanelMatch = stylePanel.match(/export function VisualSettingsPanel[\s\S]*?^\}$/m);

  assert.ok(fontPanelMatch, "FontSchemeSettingsPanel not found");
  assert.ok(layoutPanelMatch, "LayoutSettingsPanel not found");
  assert.ok(typographyMatch, "TypographySettings not found");
  assert.ok(visualPanelMatch, "VisualSettingsPanel not found");

  // Canvas sizing lives in FontSchemeSettingsPanel (Step 4), not LayoutSettingsPanel (Step 3).
  assert.match(fontPanelMatch[0], /<CanvasSizingSettings\b/);
  assert.doesNotMatch(layoutPanelMatch[0], /customCanvas|sizeMode|landscapeLayoutSettings/);

  // Text material & color controls live alongside BackgroundControls in LayoutSettingsPanel (Step 3), not TypographySettings (Step 4).
  assert.match(layoutPanelMatch[0], /<BackgroundControls\b/);
  assert.match(layoutPanelMatch[0], /<ColorControls\b/);
  assert.doesNotMatch(typographyMatch[0], /<ColorControls\b/);

  // Multi-line title toggle lives in TypographySettings (Step 4), not VisualSettingsPanel (Step 5).
  assert.match(typographyMatch[0], /allowMultiLineTitle/);
  assert.doesNotMatch(visualPanelMatch[0], /allowMultiLineTitle/);

  // Content mode switch (lyrics / instrumental) lives in LyricsWorkspace (Step 2), not LayoutSettingsPanel (Step 3).
  assert.doesNotMatch(layoutPanelMatch[0], /contentType|lyricsMode|instrumentalMode/);
  assert.match(lyricsWorkspace, /data-testid="lyrics-content-mode-switch"/);
  assert.match(lyricsWorkspace, /onContentModeChange/);
});
