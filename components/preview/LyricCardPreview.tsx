"use client";

import { motion, useMotionValue, useSpring } from "framer-motion";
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
  const widthScale = Math.max(width, 120) / size.width;
  const heightScale = Math.max(availableHeight, 120) / size.height;
  const scale = Math.min(widthScale, heightScale, 0.52);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;

    const viewport = shell.closest('[data-testid="editor-surface"]');
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const rect = shell.getBoundingClientRect();
        // Ignore collapsed/offscreen shells so a transient zero geometry cannot shrink the preview.
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
          return;
        }
        const styles = window.getComputedStyle(shell);
        const horizontalPadding = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight);
        const verticalPadding = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
        setWidth(Math.max(0, shell.clientWidth - horizontalPadding));
        // The editor scrolls inside the window. Leave room for the panel's padding and border.
        const bottom = Math.min(window.innerHeight, viewport?.getBoundingClientRect().bottom ?? window.innerHeight);
        const panelInset = (shell.parentElement?.getBoundingClientRect().bottom ?? rect.bottom) - rect.bottom;
        setAvailableHeight(Math.max(0, Math.floor(bottom - rect.top - verticalPadding - panelInset)));
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    if (viewport) observer.observe(viewport);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    measure();

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [measurementKey]);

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
    <section data-testid="lyric-card-preview" className={`glass-panel min-w-0 self-start rounded-lg p-4 ${sticky ? "sticky top-6" : ""}`}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <p className="app-text-subtle text-[11px] uppercase tracking-[0.16em]">{t("livePreview")}</p>
          <h2 className="app-text-primary text-base font-semibold">{t("exportCardOnly")}</h2>
        </div>
        <span className="app-text-subtle rounded-md border border-[rgb(var(--panel-border))] bg-[rgb(var(--button-bg))] px-2.5 py-1 text-xs">
          {size.width}x{size.height}
        </span>
      </div>
      <div
        ref={shellRef}
        data-testid="lyric-card-preview-shell"
        data-preview-scale={scale.toFixed(4)}
        className="flex min-w-0 items-center justify-center overflow-hidden rounded-lg bg-black/18 p-3"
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
