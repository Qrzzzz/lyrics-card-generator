"use client";

import { useState } from "react";
import { getInstrumentalCoverHeight } from "@/lib/card-layout-engine";

export function InstrumentalCoverBackground({
  sourceUrl, height, lines, infoTop, onError
}: {
  sourceUrl?: string;
  height: number;
  lines: number;
  infoTop: number;
  onError: () => void;
}) {
  const [loaded, setLoaded] = useState("");
  const coverHeight = getInstrumentalCoverHeight(height, lines);
  const fadeStart = Math.min(coverHeight * 0.76, infoTop - 165);
  const fadeMid = Math.min(infoTop + 24, coverHeight - 72);

  return (
    <div
      className="pointer-events-none absolute inset-0"
      data-testid="instrumental-album-artwork"
      data-cover-extension-state={!sourceUrl ? "fallback" : loaded === sourceUrl ? "ready" : "pending"}
    >
      {sourceUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- The export host embeds the same local or proxied artwork.
        <img src={sourceUrl} alt="" className="absolute inset-x-0 top-0 w-full object-cover"
          style={{ height: coverHeight, maskImage: `linear-gradient(black ${fadeStart}px, rgba(0,0,0,0.28) ${fadeMid}px, transparent 100%)` }}
          onLoad={() => setLoaded(sourceUrl)} onError={onError} />
      ) : null}
    </div>
  );
}
