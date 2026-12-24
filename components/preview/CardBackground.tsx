import { PaletteBackground } from "./PaletteBackground";
import { resolveSolidColor } from "@/lib/palette-background";
import type { CardStyle } from "@/lib/types";

export function CardBackground({ style, width, height }: { style: CardStyle; width: number; height: number }) {
  if (style.contentMode === "instrumental" && style.solidColorSource !== "user" && style.extractedPalette) {
    return <div aria-hidden="true" className="absolute inset-0" style={{ backgroundColor: resolveSolidColor(style) }}>
      <div className="absolute inset-x-0 bottom-0 h-1/2"
        style={{ maskImage: "linear-gradient(transparent, black 24%)", filter: "saturate(1.4)" }}>
        <PaletteBackground palette={style.extractedPalette} width={width} height={height / 2} layoutSeed={style.gradientLayoutSeed} />
      </div>
    </div>;
  }
  if (style.backgroundMode === "solid" || style.contentMode === "instrumental") return <div aria-hidden="true" data-solid-background className="absolute inset-0" style={{ backgroundColor: resolveSolidColor(style) }} />;
  return <PaletteBackground palette={style.extractedPalette} width={width} height={height} showFineGrid={style.showFineGrid} fineGridDensity={style.fineGridDensity} layoutSeed={style.gradientLayoutSeed} />;
}
