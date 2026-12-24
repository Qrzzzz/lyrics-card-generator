"use client";

import { motion, useTransform, type MotionValue } from "framer-motion";
import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";
import { useBalancedStepperLayout } from "@/components/editor/hooks/useBalancedStepperLayout";
type RailStep = { id: string; title: string; isComplete?: boolean };

type StepRailProps = {
  steps: RailStep[];
  currentStep: number;
  position: MotionValue<number>;
  onStepChange: (index: number) => void;
  headerActions?: ReactNode;
  pendingDraft?: boolean;
};

type SegmentProps = { position: MotionValue<number>; index: number };

function StepNumber({ position, index }: SegmentProps) {
  const distance = useTransform(position, (value) => Math.abs(value - index));
  // Sweep a second, contrasting numeral across the first. Blending the two
  // foregrounds over their backgrounds would make the digit vanish midway.
  const clipPath = useTransform(position,
    [index - 0.49, index - 0.12, index + 0.12, index + 0.49],
    ["circle(70% at -75% 50%)", "circle(70% at 50% 50%)", "circle(70% at 50% 50%)", "circle(70% at 175% 50%)"]
  );
  const opacity = useTransform(distance, [0.4, 0.49], [1, 0]);
  const scale = useTransform(distance, [0, 0.11, 0.35, 0.55], [1.06, 1.16, 1.02, 1]);
  const ringScale = useTransform(distance, [0, 0.32], [1.65, 0.95]);
  const ringOpacity = useTransform(distance, [0, 0.16, 0.32], [0, 0.52, 0]);
  const glow = useTransform(distance, [0, 0.16, 0.56], [0, 0.26, 0]);
  return (
    <span className="step-number">
      <motion.span className="step-glow" aria-hidden="true" style={{ opacity: glow }} />
      <motion.span className="step-disc" style={{ scale }}>
        {index + 1}
        <motion.span className="step-current" aria-hidden="true" style={{ clipPath, opacity }}>
          {index + 1}
        </motion.span>
      </motion.span>
      <motion.span className="step-ring" aria-hidden="true" style={{ scale: ringScale, opacity: ringOpacity }} />
    </span>
  );
}

function StepLink({ position, index }: SegmentProps) {
  const fill = useTransform(position, [index + 0.08, index + 0.92], [0, 1]);
  const x = useTransform(fill, [0, 1], ["0%", "100%"]);
  const opacity = useTransform(fill, [0, 0.15, 0.85, 1], [0, 1, 1, 0]);
  return (
    <span className="step-link" aria-hidden="true">
      <motion.span className="step-fill" style={{ scaleX: fill }} />
      <motion.span className="step-glint" style={{ x, opacity }} />
    </span>
  );
}

export function StepRail({ steps, currentStep, position, onStepChange, headerActions, pendingDraft }: StepRailProps) {
  const grid = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const visited = useRef(new Set([currentStep]));
  const { columns, compact } = useBalancedStepperLayout({
    containerRef: grid,
    measureRef: measure,
    stepCount: steps.length,
    measurementKey: steps.map((step) => step.title).join("\u0000"),
    gapPx: 16,
    comfortableMinItemWidth: 64
  });
  useLayoutEffect(() => {
    visited.current.add(currentStep);
  }, [currentStep]);

  // Each row ends with a label, never a line running into the next row.
  const cell = compact ? "minmax(0, 1fr)" : "max-content";
  const link = compact ? "16px" : "minmax(16px, 1fr)";
  return (
    <div inert={pendingDraft || undefined} className="glass-panel lyrics-stepper-rail flex min-w-0 shrink-0 items-center">
      <div
        ref={grid}
        className="stepper-grid grid min-w-0 flex-1 items-center"
        data-compact={compact}
        data-multiline={columns < steps.length}
        style={{ gridTemplateColumns: `repeat(${columns - 1}, ${cell} ${link}) ${cell}` }}
      >
        {steps.map((step, index) => {
          const active = index === currentStep;
          const seen = active || visited.current.has(index);
          return (
            <Fragment key={step.id}>
              <button
                type="button"
                data-step-id={step.id}
                title={`${index + 1} · ${step.title}`}
                onClick={() => onStepChange(index)}
                aria-current={active ? "step" : undefined}
                data-active={active}
                data-visited={seen}
                data-ready={step.isComplete === true}
                data-step-state={active ? "active" : seen ? "visited" : "upcoming"}
                data-before={index < currentStep}
                className="stepper-item control-focus"
              >
                <StepNumber position={position} index={index} />
                <span className="truncate">{step.title}</span>
              </button>
              {(index + 1) % columns !== 0 && index + 1 < steps.length && (
                <StepLink position={position} index={index} />
              )}
            </Fragment>
          );
        })}
      </div>
      <div data-stepper-heading-row="true" className="flex shrink-0 items-center justify-between gap-2">
        <h2 className="stepper-title text-sm font-semibold">
          <span className="app-text-subtle mr-2">{currentStep + 1} / {steps.length}</span>
          {steps[currentStep]?.title}
        </h2>
        {headerActions && <div className="shrink-0" data-stepper-header-actions="true">{headerActions}</div>}
      </div>
      <div ref={measure} aria-hidden="true" className="pointer-events-none invisible fixed left-0 top-0 -z-10 flex h-0 w-max overflow-hidden">
        {steps.map((step) => (
          <span key={step.id} className="stepper-item shrink-0">
            <span className="step-number" />
            <span>{step.title}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
