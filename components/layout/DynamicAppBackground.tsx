"use client";

import { memo } from "react";

import type { ExtractedPalette } from "@/lib/types";
import type { UserSettings } from "@/lib/settings/types";
import { LIGHT_ACRYLIC_CONTRAST_FLOOR } from "@/lib/color/contrast";
import { resolveEffectiveUiThemeId } from "@/lib/settings/user-settings";
import {
  DEFAULT_PALETTE,
  mixColors,
  withAlpha
} from "@/lib/palette-background";

const ALBUM_DYNAMIC_OVERLAY_OPACITY = 0.46;

function buildAmbientGlow(color: string, peakAlpha: number) {
  return `radial-gradient(ellipse at center, ${withAlpha(color, peakAlpha)} 0%, ${withAlpha(color, peakAlpha * 0.45)} 38%, transparent 72%)`;
}

export const DynamicAppBackground = memo(function DynamicAppBackground({
  palette,
  settings,
  systemDark = false
}: {
  palette?: ExtractedPalette;
  settings: UserSettings;
  systemDark?: boolean;
}) {
  const activePalette = palette ?? DEFAULT_PALETTE;
  const isColorful = activePalette.kind === "colorful";
  const primarySource = isColorful ? activePalette.primary : activePalette.averageLuminance > 0.5 ? activePalette.light : activePalette.dark;
  const secondarySource = isColorful ? activePalette.secondary ?? activePalette.primary : activePalette.muted;
  const accentSource = isColorful ? activePalette.accent ?? secondarySource : activePalette.primary;
  const primary = mixColors(primarySource, "#080910", 0.52);
  const secondary = mixColors(secondarySource, "#080910", 0.58);
  const accent = mixColors(accentSource, "#080910", isColorful ? 0.48 : 0.66);
  const shapeOpacity = isColorful ? 1 : activePalette.kind === "neutral" ? 0.58 : 0.74;
  const effectiveTheme = resolveEffectiveUiThemeId(settings, systemDark);
  const isAcrylicTheme = effectiveTheme === "dark-acrylic" || effectiveTheme === "light-acrylic";
  const isAlbumDynamic = effectiveTheme === "album-dynamic";
  const isDark = effectiveTheme === "dark";
  const isLight = effectiveTheme === "light";

  // The native compositor supplies acrylic; renderer overlays add contrast and shine,
  // with a stronger contrast floor for the light variant.
  if (isAcrylicTheme) {
    const isLight = effectiveTheme === "light-acrylic";

    return (
      <div
        className="absolute inset-0 z-0 overflow-hidden"
        aria-hidden="true"
        style={{ background: "transparent" }}
      >
        <div
          className="absolute inset-0"
          style={{
          background: isLight
            ? withAlpha(
                LIGHT_ACRYLIC_CONTRAST_FLOOR.windowBase.color,
                LIGHT_ACRYLIC_CONTRAST_FLOOR.windowBase.opacity
              )
            : "rgba(8, 12, 18, 0.105)"
          }}
        />
        <div
          className="absolute inset-0"
          style={{
          background: isLight
            ? "linear-gradient(135deg, rgba(255,255,255,0.12), rgba(255,255,255,0.035))"
            : "linear-gradient(135deg, rgba(255,255,255,0.038), rgba(255,255,255,0.008))"
          }}
        />
      </div>
    );
  }

  if (isDark || isLight) {
    return (
      <div
        className="dynamic-app-background absolute inset-0 z-0 overflow-hidden transition-colors duration-700"
        style={{ background: isLight ? "#FFFFFF" : "#08090C" }}
        aria-hidden="true"
      />
    );
  }

  return (
    <div className="dynamic-app-background absolute inset-0 z-0 overflow-hidden bg-[#080910] transition-colors duration-700" aria-hidden="true">
      <div
        className="absolute inset-0 transition-opacity duration-700"
        style={{
          opacity: isAlbumDynamic ? 1 : 0,
          background: `linear-gradient(135deg, ${mixColors(activePalette.dark, "#05060A", 0.58)}, ${mixColors(primary, "#05060A", 0.54)} 52%, #07080E)`
        }}
      />
      <div
        className="absolute -left-[24vw] -top-[26vh] h-[74vh] w-[78vw] rounded-full transition-opacity duration-700"
        style={{ background: buildAmbientGlow(primary, 0.5 * shapeOpacity), opacity: isAlbumDynamic ? 1 : 0 }}
      />
      <div
        className="absolute -right-[26vw] top-[0vh] h-[82vh] w-[84vw] rounded-full transition-opacity duration-700"
        style={{ background: buildAmbientGlow(secondary, 0.44 * shapeOpacity), opacity: isAlbumDynamic ? 1 : 0 }}
      />
      <div
        className="absolute bottom-[-34vh] left-[12vw] h-[78vh] w-[86vw] rounded-full transition-opacity duration-700"
        style={{ background: buildAmbientGlow(accent, 0.38 * shapeOpacity), opacity: isAlbumDynamic ? 1 : 0 }}
      />
      <div
        className="absolute inset-0 transition-opacity duration-700"
        style={{ background: `rgba(0,0,0,${ALBUM_DYNAMIC_OVERLAY_OPACITY})` }}
      />
      <div className="absolute inset-0 bg-[linear-gradient(110deg,rgba(255,255,255,0.08),transparent_25%,rgba(255,255,255,0.04)_48%,transparent_72%)]" />
    </div>
  );
});
