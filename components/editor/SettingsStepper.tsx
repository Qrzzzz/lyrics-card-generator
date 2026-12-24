"use client";

import { motion, type MotionStyle } from "framer-motion";
import { ArrowLeft, ArrowRight, Download } from "lucide-react";
import { useRef, type ReactNode, type RefObject } from "react";
import { StepRail } from "@/components/editor/StepRail";
import {
  useOptionalExportCardReadinessSnapshot,
  type ExportCardReadinessStore
} from "@/components/editor/hooks/useExportCardReadiness";
import { usePreviewWorkbenchSplit } from "@/components/editor/hooks/useResizableSplit";
import { useStepMotion, useWorkbenchTrack } from "@/components/editor/hooks/useStepMotion";
import { StarBorder } from "@/components/ui/StarBorder";
import { getReadableForegroundColor } from "@/lib/contrast-color";
import { cn } from "@/lib/utils";

export type SettingsStepPresentation = "focus" | "lyrics-workspace" | "preview-workbench";

export type SettingsStep = {
  id: string;
  title: string;
  description?: string;
  isComplete?: boolean;
  content: ReactNode;
  presentation?: SettingsStepPresentation;
  aside?: ReactNode;
  managesOwnScroll?: boolean;
  navigationGuard?: {
    active: boolean;
    message: string;
    focusTarget?: string;
  };
  secondaryAction?: {
    label: ReactNode;
    onClick: () => void | Promise<void>;
    pressed?: boolean;
    expanded?: boolean;
    controls?: string;
    testId?: string;
    disabled?: boolean;
    readinessStore?: ExportCardReadinessStore;
    buttonRef?: RefObject<HTMLButtonElement | null>;
  };
  primaryAction?: {
    label: ReactNode;
    onClick: () => void | Promise<void>;
    disabled?: boolean;
    readinessStore?: ExportCardReadinessStore;
  };
};

export type SettingsStepperProps = {
  steps: SettingsStep[];
  currentStep: number;
  onStepChange: (step: number) => void;
  nextText?: string;
  backText?: string;
  themeColor?: string;
  compactChrome?: boolean;
  headerActions?: ReactNode;
  notices?: ReactNode;
  pendingDraft?: boolean;
  companionAside?: ReactNode;
  workbenchResizeLabel?: string;
  onNavigationBlocked?: (message: string) => void;
};

type StepActionsSharedProps = {
  stepCount: number;
  onStepChange: (step: number) => void;
  nextText: string;
  backText: string;
  themeColor: string;
  markerForegroundColor: string;
  compactChrome: boolean;
};

function StepActions({
  step,
  stepIndex,
  stepCount,
  onStepChange,
  nextText,
  backText,
  themeColor,
  markerForegroundColor,
  compactChrome,
  className
}: StepActionsSharedProps & { step: SettingsStep; stepIndex: number; className?: string }) {
  const isFirstStep = stepIndex <= 0;
  const isLastStep = stepIndex >= stepCount - 1;
  const { secondaryAction, primaryAction } = step;
  const secondaryReadiness = useOptionalExportCardReadinessSnapshot(secondaryAction?.readinessStore);
  const primaryReadiness = useOptionalExportCardReadinessSnapshot(primaryAction?.readinessStore);
  const isSecondaryDisabled = Boolean(secondaryAction?.disabled || (secondaryReadiness && !secondaryReadiness.isReady));
  const isPrimaryDisabled = Boolean(primaryAction?.disabled || (primaryReadiness && !primaryReadiness.isReady));
  const buttonHeight = compactChrome ? "h-10" : "h-11";
  const goTo = (next: number) => onStepChange(Math.min(Math.max(next, 0), stepCount - 1));

  return (
    <div className={cn("lyrics-stepper-actions flex items-center justify-between gap-3", className)}>
      {!isFirstStep ? (
        <button
          type="button"
          data-testid="stepper-back-button"
          onClick={() => goTo(stepIndex - 1)}
          className={cn("app-button stepper-nav-button rounded-lg px-4 text-sm font-semibold transition", buttonHeight)}
        >
          <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />
          {backText}
        </button>
      ) : null}
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 sm:gap-3">
        {secondaryAction ? (
          <button
            ref={secondaryAction.buttonRef}
            type="button"
            data-testid={secondaryAction.testId}
            onClick={() => void secondaryAction.onClick()}
            disabled={isSecondaryDisabled}
            aria-pressed={secondaryAction.pressed}
            aria-expanded={secondaryAction.expanded}
            aria-controls={secondaryAction.controls}
            className={cn("app-button rounded-lg px-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 sm:px-4", buttonHeight)}
          >
            {secondaryAction.label}
          </button>
        ) : null}
        {isLastStep && primaryAction ? (
          <StarBorder
            type="button"
            data-testid="complete-export-button"
            color={themeColor}
            speed="7.2s"
            onClick={() => void primaryAction.onClick()}
            disabled={isPrimaryDisabled}
            className="complete-export-button transition hover:scale-[1.006] disabled:cursor-default disabled:opacity-70"
            style={{
              minHeight: 44,
              borderRadius: 8,
              color: markerForegroundColor,
              filter: `drop-shadow(0 12px 28px ${themeColor}44)`
            }}
          >
            <span className="inline-flex min-h-11 items-center justify-center gap-2 px-5 py-2 text-sm font-bold">
              <Download className="h-5 w-5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{primaryAction.label}</span>
            </span>
          </StarBorder>
        ) : !isLastStep ? (
          <button
            type="button"
            data-testid="stepper-next-button"
            onClick={() => goTo(stepIndex + 1)}
            className={cn("app-button stepper-nav-button rounded-lg px-5 text-sm font-semibold transition", buttonHeight)}
            style={{ backgroundColor: themeColor, color: markerForegroundColor }}
          >
            {nextText}
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function SettingsStepper({
  steps,
  currentStep,
  onStepChange,
  nextText = "Next",
  backText = "Back",
  themeColor = "#7C3AED",
  compactChrome = false,
  headerActions,
  notices,
  pendingDraft,
  companionAside,
  workbenchResizeLabel = "Resize settings and preview panes",
  onNavigationBlocked
}: SettingsStepperProps) {
  const activeStep = steps[currentStep] ?? steps[0];
  const activePresentation = activeStep?.presentation ?? "preview-workbench";
  const isFocus = activePresentation === "focus";
  const isLyricsWorkspace = activePresentation === "lyrics-workspace";
  const hasCompanionAside = Boolean(companionAside);
  const isPreviewWorkbench = activePresentation === "preview-workbench" && hasCompanionAside;
  const workbenchSplit = usePreviewWorkbenchSplit(isPreviewWorkbench);
  const exportStep = steps[steps.length - 1] ?? activeStep;
  const isExportWorkbench = isPreviewWorkbench && currentStep === steps.length - 1;
  const travel = useStepMotion(
    { index: currentStep, workbench: isPreviewWorkbench, exporting: isExportWorkbench },
    Boolean(pendingDraft)
  );
  const track = useWorkbenchTrack(workbenchSplit.geometry, travel.pan);
  const reflection = <motion.span aria-hidden="true" className="workspace-reflection" style={travel.reflection} />;

  // Retain the last preview settings panel while the export panel slides into its track position.
  const lastSettingsIndex = useRef(Math.max(0, steps.length - 2));
  if (isPreviewWorkbench && !isExportWorkbench) lastSettingsIndex.current = currentStep;
  const workbenchSettingsStepIndex = lastSettingsIndex.current;
  const workbenchSettingsStep = steps[workbenchSettingsStepIndex] ?? activeStep;
  const markerForegroundColor = getReadableForegroundColor(themeColor);

  function goToStep(step: number) {
    const nextStep = Math.min(Math.max(step, 0), steps.length - 1);
    if (nextStep === currentStep) return;
    const guard = activeStep?.navigationGuard;
    if (guard?.active) {
      onNavigationBlocked?.(guard.message);
      if (guard.focusTarget) {
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLElement>(guard.focusTarget!)?.focus();
        });
      }
      return;
    }
    onStepChange(nextStep);
  }

  const sharedActionsProps: StepActionsSharedProps = {
    stepCount: steps.length,
    onStepChange: goToStep,
    nextText,
    backText,
    themeColor,
    markerForegroundColor,
    compactChrome
  };
  return (
    <section
      ref={travel.shell}
      data-stepper-presentation={activePresentation}
      data-stepper-compact-chrome={compactChrome ? "true" : "false"}
      data-navigation-guard-active={activeStep?.navigationGuard?.active ? "true" : "false"}
      className={cn(
        "editor-stepper flex min-h-0 min-w-0 flex-col gap-4",
        isLyricsWorkspace ? "lyrics-stepper-shell" : "settings-stepper-workbench"
      )}
    >
      <StepRail
        position={travel.position}
        steps={steps}
        currentStep={currentStep}
        onStepChange={goToStep}
        headerActions={headerActions}
        pendingDraft={pendingDraft}
      />

      {/* Draft recovery actions must stay reachable when initialization blocks editing. */}
      {notices}
      {isPreviewWorkbench ? (
        <div
          inert={pendingDraft || undefined}
          ref={workbenchSplit.viewportRef}
          className="glass-panel editor-workspace preview-workbench-viewport relative min-w-0"
          data-testid="preview-workbench-viewport"
          data-export-active={isExportWorkbench ? "true" : "false"}
          data-settings-ratio={workbenchSplit.geometry.ratio.toFixed(4)}
        >
          {reflection}
          <motion.div
            className="preview-workbench-track grid min-w-0 items-stretch"
            style={{
              x: workbenchSplit.geometry.viewportWidth ? track.x : isExportWorkbench ? "calc(-50% - var(--split-inset))" : 0,
              gridTemplateColumns: track.gridTemplateColumns,
              "--workbench-gap": `${workbenchSplit.geometry.gap}px`
            } as MotionStyle}
            data-testid="preview-workbench-track"
            data-export-active={isExportWorkbench ? "true" : "false"}
          >
            {/* Offscreen track panels stay mounted for motion continuity but must remain inert. */}
            <div
              id="preview-workbench-settings-panel"
              className="preview-workbench-panel preview-workbench-editor flex min-w-0 flex-col"
              data-workbench-panel="editor-settings"
              data-active={!isExportWorkbench ? "true" : "false"}
              aria-hidden={isExportWorkbench}
              inert={isExportWorkbench ? true : undefined}
            >
              <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="preview-workbench-settings-transition">
                {[steps[travel.outgoing], workbenchSettingsStep].map((page, slot) => page && (
                  <motion.div
                    key={page.id}
                    className={cn("editor-pane-scroll", slot === 0 && "absolute inset-0")}
                    inert={slot === 0 || undefined}
                    aria-hidden={slot === 0 || undefined}
                    style={slot === 0 ? travel.exit : travel.primary}
                    data-step-direction={travel.direction}
                    data-settings-step-id={page.id}
                  >
                    {page.content}
                  </motion.div>
                ))}
              </div>
              <StepActions {...sharedActionsProps} step={workbenchSettingsStep} stepIndex={workbenchSettingsStepIndex} className="mt-auto" />
            </div>

            <motion.div
              style={travel.companion}
              id="preview-workbench-preview-panel"
              data-stepper-companion="true"
              data-workbench-panel="preview"
              className="preview-workbench-panel preview-workbench-preview min-h-0 min-w-0"
            >
              {companionAside}
            </motion.div>

            <div
              className="preview-workbench-panel preview-workbench-export flex min-w-0 flex-col"
              data-testid="export-settings-panel"
              data-workbench-panel="export-settings"
              data-active={isExportWorkbench ? "true" : "false"}
              aria-hidden={!isExportWorkbench}
              inert={!isExportWorkbench ? true : undefined}
            >
              <motion.div className="editor-pane-scroll relative min-w-0 flex-1" style={travel.primary}>
                {exportStep.content}
              </motion.div>
              <StepActions {...sharedActionsProps} step={exportStep} stepIndex={steps.length - 1} />
            </div>
          </motion.div>
          {workbenchSplit.isDesktop && !isExportWorkbench && workbenchSplit.geometry.viewportWidth > 0 ? (
            <motion.div
              {...workbenchSplit.separatorProps}
              role="separator"
              aria-label={workbenchResizeLabel}
              aria-controls="preview-workbench-settings-panel preview-workbench-preview-panel"
              aria-orientation="vertical"
              aria-valuemin={Math.round(workbenchSplit.geometry.minRatio * 100)}
              aria-valuemax={Math.round(workbenchSplit.geometry.maxRatio * 100)}
              aria-valuenow={Math.round(workbenchSplit.geometry.ratio * 100)}
              aria-valuetext={`${Math.round(workbenchSplit.geometry.ratio * 100)}%`}
              tabIndex={0}
              title={workbenchResizeLabel}
              className="preview-workbench-resizer"
              data-testid="preview-workbench-resizer"
              data-dragging={workbenchSplit.isDragging ? "true" : "false"}
              style={{ left: track.left, width: workbenchSplit.geometry.gap }}
            />
          ) : null}
        </div>
      ) : (
        <div
          inert={pendingDraft || undefined}
          className={cn(
            "glass-panel editor-workspace grid min-w-0",
            isLyricsWorkspace && "grid-rows-[minmax(0,1fr)_auto]",
            isFocus && hasCompanionAside && "song-workspace min-[960px]:grid-cols-[minmax(0,1fr)_320px] min-[1180px]:grid-cols-[minmax(0,1fr)_360px] min-[1440px]:grid-cols-[minmax(0,1fr)_400px]"
          )}
        >
          {reflection}
          <div
            data-lyrics-viewport-bounds={isLyricsWorkspace ? "true" : undefined}
            className={cn(
              "lyrics-stepper-content relative min-w-0",
              isLyricsWorkspace && "min-h-0 overflow-hidden",
              isFocus && "editor-pane-scroll"
            )}
          >
            {activeStep && (
              <motion.div
                key={activeStep.id}
                data-settings-step-id={activeStep.id}
                data-step-direction={travel.direction}
                style={travel.primary}
                className={cn(
                  isLyricsWorkspace && "h-full min-h-0",
                  isLyricsWorkspace && (activeStep.managesOwnScroll ? "overflow-hidden" : "overflow-y-auto overscroll-contain")
                )}
              >
                {activeStep.content}
              </motion.div>
            )}
          </div>

          {companionAside ? (
            <motion.div
              style={travel.companion}
              data-stepper-companion="true"
              className="min-h-0 min-w-0 min-[960px]:col-start-2 min-[960px]:row-start-1 min-[960px]:row-span-2"
            >
              {companionAside}
            </motion.div>
          ) : null}

          <StepActions
            {...sharedActionsProps}
            step={activeStep}
            stepIndex={currentStep}
            className="min-h-0"
          />
        </div>
      )}
    </section>
  );
}
