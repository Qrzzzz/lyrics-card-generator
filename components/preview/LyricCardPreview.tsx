"use client";

import { motion, useMotionValue, useSpring } from "framer-motion";
import { Eye } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { LyricCard, getCardSize } from "@/components/preview/LyricCard";
import type { createT } from "@/lib/i18n";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import type { CardStyle, CoverArtworkAnalysis, Locale, SongInfo } from "@/lib/types";

export function LyricCardPreview({
  song,
  lyricDocument,
  style,
  coverArtwork,
  cardRef,
  t,
  sticky = true,
  fitPanel = false,
  locale = "en",
  measurementKey = 0,
  pressureEnabled = true
}: {
  song: SongInfo;
  lyricDocument: LyricDocumentV2;
  style: CardStyle;
  coverArtwork?: CoverArtworkAnalysis;
  cardRef: React.RefObject<HTMLElement | null>;
  t: ReturnType<typeof createT>;
  sticky?: boolean;
  fitPanel?: boolean;
  locale?: Locale;
  measurementKey?: number;
  pressureEnabled?: boolean;
}) {
  const reduceMotion = useAppReducedMotion();
  const pressureFeedbackEnabled = pressureEnabled && !reduceMotion;
  const shellRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [availableHeight, setAvailableHeight] = useState(320);
  const rotateXTarget = useMotionValue(0);
  const rotateYTarget = useMotionValue(0);
  const xTarget = useMotionValue(0);
  const yTarget = useMotionValue(0);
  const zTarget = useMotionValue(0);
  const scaleTarget = useMotionValue(1);
  const spring = { stiffness: 285, damping: 30, mass: 0.52 };
  const rotateX = useSpring(rotateXTarget, spring);
  const rotateY = useSpring(rotateYTarget, spring);
  const x = useSpring(xTarget, spring);
  const y = useSpring(yTarget, spring);
  const z = useSpring(zTarget, spring);
  const pressureScale = useSpring(scaleTarget, { stiffness: 420, damping: 34, mass: 0.48 });
  const size = getCardSize(style);
  // This scaled card is presentation-only; exports render a separate full-size DOM tree.
  const widthScale = width / size.width;
  const heightScale = availableHeight / size.height;
  const scale = Math.min(widthScale, heightScale, 0.52);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;

    const viewport = shell.closest('[data-testid="editor-surface"]');
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        if (!shell.clientWidth || (fitPanel && !shell.clientHeight)) return;
        const styles = window.getComputedStyle(shell);
        const horizontalPadding = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight);
        const verticalPadding = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
        setWidth(Math.max(0, shell.clientWidth - horizontalPadding));
        // A stacked preview sizes to the scrollport, independent of its scroll position.
        const height = fitPanel ? shell.clientHeight : (viewport?.clientHeight ?? window.innerHeight) * 0.75;
        setAvailableHeight(Math.max(0, height - verticalPadding));
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    if (viewport) observer.observe(viewport);
    window.addEventListener("resize", measure);
    measure();

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measurementKey, fitPanel]);

  useEffect(() => {
    if (!pressureFeedbackEnabled) resetPressureFeedback();
  }, [pressureFeedbackEnabled]);

  function resetPressureFeedback() {
    rotateXTarget.set(0);
    rotateYTarget.set(0);
    xTarget.set(0);
    yTarget.set(0);
    zTarget.set(0);
    scaleTarget.set(1);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    // Touch and reduced-motion paths deliberately bypass decorative pressure transforms.
    if (!pressureFeedbackEnabled || event.pointerType === "touch") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normalizedX = Math.min(1, Math.max(-1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
    const normalizedY = Math.min(1, Math.max(-1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));

    rotateXTarget.set(normalizedY * -2);
    rotateYTarget.set(normalizedX * 2.5);
    xTarget.set(normalizedX * 1.2);
    yTarget.set(normalizedY * 0.8 - 0.4);
    event.currentTarget.style.setProperty("--preview-pressure-x", `${((normalizedX + 1) / 2) * 100}%`);
    event.currentTarget.style.setProperty("--preview-pressure-y", `${((normalizedY + 1) / 2) * 100}%`);
  }

  function handlePointerEnter(event: React.PointerEvent<HTMLDivElement>) {
    if (!pressureFeedbackEnabled || event.pointerType === "touch") return;
    zTarget.set(6);
    scaleTarget.set(1.004);
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!pressureFeedbackEnabled || event.pointerType === "touch" || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    zTarget.set(2);
    yTarget.set(0.4);
    scaleTarget.set(0.997);
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!pressureFeedbackEnabled || event.pointerType === "touch") return;

    const rect = event.currentTarget.getBoundingClientRect();
    const isPointerInside = event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.top
      && event.clientY <= rect.bottom;
    if (!isPointerInside) {
      resetPressureFeedback();
      return;
    }

    zTarget.set(6);
    scaleTarget.set(1.004);
    handlePointerMove(event);
  }

  return (
    <section data-testid="lyric-card-preview" className={`card-preview min-w-0 ${sticky ? "sticky top-6" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="app-text-primary flex items-center gap-2 text-base font-semibold" title={t("exportCardOnly")}>
          <Eye aria-hidden="true" className="size-[18px]" />
          {t("livePreview")}
        </h2>
        <span className="app-text-subtle text-xs font-medium tabular-nums">
          {size.width} × {size.height}
        </span>
      </div>
      <div
        ref={shellRef}
        data-testid="lyric-card-preview-shell"
        data-preview-scale={scale.toFixed(4)}
        className="card-preview-stage flex min-h-0 min-w-0 items-center justify-center overflow-clip"
      >
        <div
          data-testid="lyric-card-preview-pressure"
          data-pressure-enabled={pressureFeedbackEnabled ? "true" : "false"}
          className="preview-pressure-stage relative"
          style={{
            width: size.width * scale,
            height: size.height * scale,
            maxWidth: "100%"
          }}
          onPointerMove={handlePointerMove}
          onPointerEnter={handlePointerEnter}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={resetPressureFeedback}
          onPointerLeave={resetPressureFeedback}
        >
          <motion.div
            className="preview-pressure-card relative"
            style={{
              width: size.width * scale,
              height: size.height * scale,
              rotateX,
              rotateY,
              x,
              y,
              z,
              scale: pressureScale,
              transformStyle: "preserve-3d"
            }}
          >
            <div
              ref={cardRef as React.RefObject<HTMLDivElement>}
              style={{
                transform: `scale(${scale})`,
                transformOrigin: "top left"
              }}
            >
              <LyricCard song={song} lyricDocument={lyricDocument} style={style} coverArtwork={coverArtwork} locale={locale} />
            </div>
            <span className="preview-pressure-highlight pointer-events-none absolute inset-0" aria-hidden="true" />
          </motion.div>
        </div>
      </div>
    </section>
  );
}
