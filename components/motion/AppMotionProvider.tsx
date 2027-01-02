"use client";

import { AnimatePresence, domAnimation, LazyMotion, m, MotionConfig } from "framer-motion";
import type { ComponentPropsWithoutRef } from "react";
import { panelTransition, panelVariants, reducedMotionTransition } from "@/lib/motion/tokens";
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

export function MotionPresence({
  children,
  custom,
  initial = false,
  mode = "wait"
}: {
  children: ReactNode;
  custom?: unknown;
  initial?: boolean;
  mode?: "sync" | "popLayout" | "wait";
}) {
  return (
    <AnimatePresence custom={custom} initial={initial} mode={mode}>
      {children}
    </AnimatePresence>
  );
}

type MotionPanelProps = ComponentPropsWithoutRef<typeof m.div> & {
  children: ReactNode;
};

export function MotionPanel({
  children,
  variants,
  transition,
  initial = "initial",
  animate = "animate",
  exit,
  ...props
}: MotionPanelProps) {
  const reducedMotion = useAppReducedMotion();
  const motionReady = useAppMotionReady();

  // Hold the initial state until persisted motion preferences load to avoid a startup animation flash.
  return (
    <m.div
      initial={motionReady ? initial : false}
      animate={motionReady ? animate : "initial"}
      exit={exit}
      variants={variants ?? panelVariants(motionReady ? reducedMotion : false)}
      transition={!motionReady ? reducedMotionTransition : transition ?? (reducedMotion ? reducedMotionTransition : panelTransition)}
      {...props}
    >
      {children}
    </m.div>
  );
}

const AppMotionContext = createContext({ reduceMotion: false, ready: true });

export function AppMotionProvider({
  reduceMotion,
  ready = true,
  children
}: {
  reduceMotion: boolean;
  ready?: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ reduceMotion, ready }), [ready, reduceMotion]);

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
        <AppMotionContext.Provider value={value}>
          {children}
        </AppMotionContext.Provider>
      </MotionConfig>
    </LazyMotion>
  );
}

export function useAppReducedMotion() {
  const appPreference = useContext(AppMotionContext).reduceMotion;
  const systemPreference = useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false);
  // Either preference may reduce motion, so an app setting never overrides platform accessibility.
  return appPreference || systemPreference;
}

function readReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useAppMotionReady() {
  return useContext(AppMotionContext).ready;
}
