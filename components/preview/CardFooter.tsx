import { INSTRUMENTAL_TYPOGRAPHY } from "@/lib/card-layout-engine";
import { ProjectSignature } from "@/components/preview/ProjectSignature";

export function SharedBy({ text, color, variant = "portrait", scale = 1, instrumentalAlign }: {
  text: string; color: string; variant?: "portrait" | "landscape"; scale?: number;
  instrumentalAlign?: "left" | "center";
}) {
  return (
    <div
      className="w-full min-w-0 text-right [overflow-wrap:anywhere]"
      style={{ color, fontSize: (variant === "landscape" ? 20 : 24) * scale,
        fontWeight: 700, lineHeight: 1.4, letterSpacing: "normal", opacity: 0.82,
        ...(instrumentalAlign ? { textAlign: instrumentalAlign, fontSize: INSTRUMENTAL_TYPOGRAPHY.sharedBySize, fontWeight: 600 } : {}) }}
      data-card-shared-by
    >
      {text}
    </div>
  );
}

export type CardFooterProps = {
  showGeneratedWatermark: boolean;
  showSharedBy: boolean;
  sharedByText: string;
  textColor: string;
  variant?: "portrait" | "landscape";
  scale?: number;
  instrumentalAlign?: "left" | "center";
};

export function CardFooter({
  showGeneratedWatermark, showSharedBy, sharedByText, textColor,
  variant = "portrait", scale = 1, instrumentalAlign
}: CardFooterProps) {
  const sharedBy = showSharedBy ? sharedByText.trim() : "";
  if (!sharedBy && !showGeneratedWatermark) return null;

  return (
    <footer
      data-card-credits
      data-landscape-accessories={variant === "landscape" ? "" : undefined}
      className="flex w-full min-w-0 shrink-0 flex-col"
      style={{ gap: 14 * scale, fontFamily: '"Mona Sans", "Source Han Sans SC", sans-serif',
        fontKerning: "normal", fontStyle: instrumentalAlign ? "normal" : "italic", fontSynthesis: "none", paddingInline: "0.18em", boxSizing: "border-box",
        ...(instrumentalAlign ? { gap: INSTRUMENTAL_TYPOGRAPHY.footerGap } : {}) }}
    >
      {sharedBy ? <SharedBy text={sharedBy} color={textColor} variant={variant} scale={scale} instrumentalAlign={instrumentalAlign} /> : null}
      {showGeneratedWatermark ? <ProjectSignature color={textColor} variant={variant} scale={scale} instrumentalAlign={instrumentalAlign} /> : null}
    </footer>
  );
}



export function hasLandscapeAccessories(input: Pick<CardFooterProps, "showSharedBy" | "sharedByText" | "showGeneratedWatermark">) {
  return Boolean((input.showSharedBy && input.sharedByText.trim()) || input.showGeneratedWatermark);
}

export function LandscapeAccessories(props: CardFooterProps) {
  return <CardFooter {...props} variant="landscape" />;
}

export const PortraitFooter = CardFooter;
