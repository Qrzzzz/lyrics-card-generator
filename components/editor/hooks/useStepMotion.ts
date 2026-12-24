"use client";

import { animate, useMotionValue, useTransform, type MotionValue } from "framer-motion";
import { useLayoutEffect, useRef, useState } from "react";
import { useAppMotionReady, useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { settingsPageFrame } from "@/lib/motion/tokens";
import { DESKTOP_WORKBENCH_QUERY, resolvePreviewWorkbenchTrack, type PreviewWorkbenchSplitGeometry } from "./useResizableSplit";

type StepTarget = {
  index: number;
  workbench: boolean;
  exporting: boolean;
};

// Measure the actual numeral centers once per journey. A wrapped rail has no
// connector across rows, so fade the reflection out over that gap as well.
function measureRail(shell: HTMLElement) {
  const left = shell.getBoundingClientRect().left;
  return Array.from(shell.querySelectorAll(".stepper-grid .step-number"), (node) => {
    const rect = node.getBoundingClientRect();
    const link = node.closest("button")?.nextElementSibling;
    const line = link?.classList.contains("step-link") ? link.getBoundingClientRect() : null;
    return { x: rect.left + rect.width / 2 - left, midpoint: line && line.left + line.width / 2 - left };
  });
}

export function useStepMotion(
  { index, workbench, exporting }: StepTarget,
  pendingDraft: boolean
) {
  const reduced = useAppReducedMotion();
  const ready = useAppMotionReady();
  const instant = reduced || !ready || pendingDraft;
  const shell = useRef<HTMLElement>(null);
  const previous = useRef({ index, workbench, exporting, instant });
  const visiblePage = useRef(index);
  const position = useMotionValue(index);
  const pan = useMotionValue(Number(exporting));
  const reflectionX = useMotionValue(0);
  const reflectionOpacity = useMotionValue(0);
  const primaryX = useMotionValue(0);
  const primaryOpacity = useMotionValue(1);
  const primaryMask = useMotionValue("none");
  const companionX = useMotionValue(0);
  const companionOpacity = useMotionValue(1);
  const exitX = useMotionValue(0);
  const exitOpacity = useMotionValue(0);
  const exitMask = useMotionValue("none");
  const [route, setRoute] = useState({ index, direction: 1, from: -1, outgoing: -1 });
  if (route.index !== index) {
    const last = previous.current;
    // Only the two settings pages exchange places. Never retain a second
    // editor, live card, export host or an earlier interrupted page.
    const exchange = workbench && last.workbench && !exporting && !last.exporting && !instant && !last.instant;
    const visible = visiblePage.current;
    const from = exchange && visible !== index ? visible : -1;
    setRoute({ index, direction: Math.sign(index - route.index), from, outgoing: from });
  }

  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { index, workbench, exporting, instant };
    const start = position.get();
    const distance = Math.abs(index - start);
    const endPan = Number(exporting);
    const desktop = window.matchMedia(DESKTOP_WORKBENCH_QUERY).matches;
    const sameBench = last.workbench && workbench;
    const startPan = sameBench && desktop ? pan.get() : endPan;
    const sliding = sameBench && desktop && (last.exporting || exporting);
    const clearOutgoing = () => setRoute((value) =>
      value.index === index && value.outgoing >= 0 ? { ...value, outgoing: -1 } : value
    );

    // Interruptions start at the visible rail and track positions. No timers
    // survive a new selection, a restored draft or a reduced-motion change.
    if (instant || last.instant || distance < 0.001 || index === last.index || !shell.current) {
      visiblePage.current = index;
      position.jump(index);
      pan.jump(endPan);
      primaryX.jump(0);
      primaryOpacity.jump(1);
      primaryMask.jump("none");
      companionX.jump(0);
      companionOpacity.jump(1);
      reflectionOpacity.jump(0);
      clearOutgoing();
      return;
    }

    const centers = measureRail(shell.current);
    const sign = index > last.index ? 1 : -1;
    const exchange = route.from >= 0;
    const returning = sameBench && !last.exporting && !exporting && !exchange;
    const companionStart = sameBench ? companionX.get() : sign * 20;
    const companionFade = sameBench ? 1 - companionOpacity.get() : 0.62;
    let exiting = exchange;
    primaryMask.set("none");
    const update = (p: number) => {
      const step = start + (index - start) * p;
      visiblePage.current = exchange && p < 0.5 ? route.from : index;
      position.set(step);
      pan.set(startPan + (endPan - startPan) * p);

      // The export track supplies its own translation. Other changes bring
      // the controls into focus slightly ahead of the companion surface.
      if (exchange) {
        const frame = settingsPageFrame(p, sign);
        primaryX.set(frame.x);
        primaryOpacity.set(frame.opacity);
        primaryMask.set(frame.mask);
        exitX.set(frame.exitX);
        exitOpacity.set(frame.exitOpacity);
        exitMask.set(frame.exitMask);
        if (exiting && frame.mask === "none") {
          exiting = false;
          clearOutgoing();
        }
      } else {
        const remaining = sliding || returning ? 0 : 1 - p;
        primaryX.set(sign * 32 * remaining * remaining);
        primaryOpacity.set(1 - 0.8 * remaining * remaining);
      }
      const trail = sameBench ? (1 - p) ** 2 : 1 - p * p;
      companionX.set(companionStart * trail);
      companionOpacity.set(1 - companionFade * trail * trail);

      const i = Math.floor(step);
      const a = centers[i];
      const b = centers[i + 1] ?? a;
      if (!a || !b) return;
      const t = step - i;
      const pulse = 4 * p * (1 - p);
      // Follow the connector's midpoint even when the labels differ in length.
      if (a.midpoint === null) {
        reflectionX.set(t < 0.5 ? a.x : b.x);
        reflectionOpacity.set(pulse * (2 * t - 1) ** 2);
      } else {
        const bias = a.midpoint - (a.x + b.x) / 2;
        reflectionX.set(a.x + (b.x - a.x) * t + 4 * t * (1 - t) * bias);
        reflectionOpacity.set(pulse);
      }
    };
    update(0);
    const travel = animate(0, 1, {
      duration: Math.min(0.68, 0.35 + 0.068 * distance),
      ease: [0.32, 0, 0.19, 1],
      onUpdate: update
    });
    return () => travel.stop();
  }, [index, route.from, workbench, exporting, instant, position, pan, primaryX, primaryOpacity, primaryMask,
    exitX, exitOpacity, exitMask,
    companionX, companionOpacity, reflectionX, reflectionOpacity]);

  return {
    shell, position, pan,
    direction: route.direction > 0 ? "forward" : "backward",
    outgoing: route.outgoing,
    exit: { x: exitX, opacity: exitOpacity, maskImage: exitMask },
    reflection: { x: reflectionX, opacity: reflectionOpacity },
    primary: { x: primaryX, opacity: primaryOpacity, maskImage: primaryMask },
    companion: { x: companionX, opacity: companionOpacity }
  };
}

export function useWorkbenchTrack(split: PreviewWorkbenchSplitGeometry, pan: MotionValue<number>) {
  const edit = resolvePreviewWorkbenchTrack(split, false);
  const output = resolvePreviewWorkbenchTrack(split, true);
  const x = useTransform(pan, (p) => output.offset * p);
  const gridTemplateColumns = useTransform(pan, (p) => {
    if (!split.viewportWidth) return "";
    const width = edit.editorWidth + (output.editorWidth - edit.editorWidth) * p;
    return `${width}px ${split.usableWidth - width}px ${width}px`;
  });
  const left = useTransform(pan, (p) => edit.editorWidth * (1 - p) - split.gap * p);
  return { x, gridTemplateColumns, left };
}
