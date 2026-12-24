import type { Transition, Variants } from "framer-motion";

export const motionDurations = {
  fast: 0.14,
  normal: 0.2,
  slow: 0.32
} as const;

export const motionEasings = {
  standard: [0.22, 1, 0.36, 1],
  emphasized: [0.16, 1, 0.3, 1]
} as const;

export const motionSprings = {
  control: { type: "spring", stiffness: 520, damping: 38, mass: 0.72 },
  panel: { type: "spring", stiffness: 360, damping: 34, mass: 0.86 },
  dialog: { type: "spring", stiffness: 300, damping: 32, mass: 0.88 }
} as const satisfies Record<string, Transition>;

export const controlHoverTarget = { y: -1 } as const;

export const controlTapTarget = { scale: 0.985 } as const;

export const subtleControlTapTarget = { scale: 0.992 } as const;

export type StepDirection = 1 | -1;

export function panelVariants(reducedMotion = false): Variants {
  if (reducedMotion) {
    return {
      initial: { opacity: 0, y: 0 },
      animate: { opacity: 1, y: 0 },
      exit: { opacity: 0, y: 0 }
    };
  }

  return {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: 8 }
  };
}

export function tabPanelVariants(reducedMotion = false): Variants {
  if (reducedMotion) {
    return {
      initial: { opacity: 0, x: 0 },
      animate: { opacity: 1, x: 0 },
      exit: { opacity: 0, x: 0 }
    };
  }

  return {
    initial: { opacity: 0, x: 10 },
    animate: { opacity: 1, x: 0 },
    exit: { opacity: 0, x: -8 }
  };
}

// Complementary feathered edges keep labels on different pages from
// cross-fading over one another. Account for each moving layer's local origin.
export function settingsPageFrame(progress: number, direction: StepDirection) {
  const edge = 112 - 132 * progress;
  const enter = 38 * (1 - progress);
  const leave = -26 * progress;
  const axis = direction === 1 ? "right" : "left";
  const mask = (shift: number, before: string, after: string) =>
    `linear-gradient(to ${axis}, ${before} calc(${edge - 9}% - ${shift}px), ${after} calc(${edge + 9}% - ${shift}px))`;
  return {
    x: direction * enter,
    opacity: 1 - 0.42 * (1 - progress) ** 2,
    mask: edge > -9 ? mask(enter, "transparent", "black") : "none",
    exitX: direction * leave,
    exitOpacity: 1 - 0.56 * progress,
    exitMask: mask(leave, "black", "transparent")
  };
}

const reducedMotionSidebarPageVariants: Variants = {
  initial: { opacity: 1, x: 0 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 1, x: 0 }
};

const directionalSidebarPageVariants: Variants = {
  initial: (direction: StepDirection) => ({ opacity: 1, x: direction > 0 ? "100%" : "-100%" }),
  animate: { opacity: 1, x: "0%" },
  exit: (direction: StepDirection) => ({ opacity: 1, x: direction > 0 ? "-100%" : "100%" })
};

export function sidebarPageVariants(reducedMotion = false): Variants {
  // Reduced motion removes spatial travel entirely while preserving an opaque
  // page throughout the swap to avoid a distracting flash.
  return reducedMotion ? reducedMotionSidebarPageVariants : directionalSidebarPageVariants;
}

export const opacityTransition: Transition = {
  duration: motionDurations.normal,
  ease: motionEasings.standard
};

export const sidebarPageTransition: Transition = {
  duration: 0.26,
  ease: motionEasings.standard
};

export const panelTransition: Transition = {
  duration: motionDurations.slow,
  ease: motionEasings.emphasized
};

export const reducedMotionTransition: Transition = {
  duration: 0
};
