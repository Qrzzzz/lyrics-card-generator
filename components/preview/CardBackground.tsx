import { memo } from "react";
import { PaletteBackground } from "./PaletteBackground";
import { resolveSolidColor } from "@/lib/palette-background";
import type { CardStyle } from "@/lib/types";

export type CardBackgroundProps = {
  style: CardStyle;
  width: number;
  height: number;
};

export function areCardBackgroundPropsEqual(prev: CardBackgroundProps, next: CardBackgroundProps): boolean {
  return (
    prev.width === next.width &&
    prev.height === next.height &&
    prev.style.contentMode === next.style.contentMode &&
    prev.style.backgroundMode === next.style.backgroundMode &&
    prev.style.solidColorSource === next.style.solidColorSource &&
    prev.style.solidColor === next.style.solidColor &&
    prev.style.extractedPalette === next.style.extractedPalette &&
    prev.style.showFineGrid === next.style.showFineGrid &&
    prev.style.fineGridDensity === next.style.fineGridDensity &&
    prev.style.gradientLayoutSeed === next.style.gradientLayoutSeed
  );
}

export const CardBackground = memo(function CardBackground({ style, width, height }: CardBackgroundProps) {
  if (style.contentMode === "instrumental" && style.solidColorSource !== "user" && style.extractedPalette) {
    return (
      <div aria-hidden="true" className="absolute inset-0" style={{ backgroundColor: resolveSolidColor(style) }}>
        <div
          className="absolute inset-x-0 bottom-0 h-1/2"
          style={{ maskImage: "linear-gradient(transparent, black 24%)", filter: "saturate(1.4)" }}
        >
          <PaletteBackground
            palette={style.extractedPalette}
            width={width}
            height={height / 2}
            layoutSeed={style.gradientLayoutSeed}
          />
        </div>
      </div>
    );
  }
  if (style.backgroundMode === "solid" || style.contentMode === "instrumental") {
    return (
      <div
        aria-hidden="true"
        data-solid-background
        className="absolute inset-0"
        style={{ backgroundColor: resolveSolidColor(style) }}
      />
    );
  }
  return (
    <PaletteBackground
      palette={style.extractedPalette}
      width={width}
      height={height}
      showFineGrid={style.showFineGrid}
      fineGridDensity={style.fineGridDensity}
      layoutSeed={style.gradientLayoutSeed}
    />
  );
}, areCardBackgroundPropsEqual);
