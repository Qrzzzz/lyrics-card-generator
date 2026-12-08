"use client";

import { useSyncExternalStore, useEffect, useMemo, useRef } from "react";
import { getExportLyricLineStatus, type ExportLyricLineStatus } from "@/lib/lyrics-document";
import { findExportCard, AUTO_HEIGHT_SETTLE_TOLERANCE, autoCanvasHeightMeasurementSignature, isPortraitCustomAutoHeight, measureAutoCanvasHeight } from "@/components/editor/hooks/useMeasuredCardLayout";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { getCardSize } from "@/lib/card-size";
import { isArtworkAnalysisSettled } from "@/lib/artwork-geometry";
import { evaluateMinimumExportSafety, type ExportSafetyBlockingReason } from "@/lib/export-transaction";
import type { AppState } from "@/lib/types";
import { proxiedImageUrl } from "@/lib/image-utils";

export type ExportCardReadiness = {
  isReady: boolean;
  blockingReason: ExportSafetyBlockingReason | null;
  lineStatus: ExportLyricLineStatus;
  isCardMounted: boolean;
  areFontsReady: boolean;
  isCardSizeStable: boolean;
  isArtworkReady: boolean;
  isAutoWidthStable: boolean;
  isAutoHeightStable: boolean;
  measuredAutoHeight: number | null;
  hasContentOverflow: boolean;
};

export const INITIAL_EXPORT_CARD_READINESS: ExportCardReadiness = {
  isReady: false,
  blockingReason: "card-unavailable",
  lineStatus: getExportLyricLineStatus({
    lyrics: "",
    translationEnabled: false
  }),
  isCardMounted: false,
  areFontsReady: false,
  isCardSizeStable: false,
  isArtworkReady: false,
  isAutoWidthStable: false,
  isAutoHeightStable: false,
  measuredAutoHeight: null,
  hasContentOverflow: false
};

type StoreListener = () => void;

/**
 * Keeps asynchronous export readiness below LyricEditor. Input invalidation is
 * prepared during the existing document render; settled DOM publications only
 * notify the focused CTA/panel consumers.
 */
export class ExportCardReadinessStore {
  private desiredSignature = "";
  private snapshot: ExportCardReadiness;
  private readonly listeners = new Set<StoreListener>();

  constructor(initialSnapshot = INITIAL_EXPORT_CARD_READINESS) {
    this.snapshot = initialSnapshot;
  }

  getSnapshot = () => this.snapshot;
  getServerSnapshot = () => this.snapshot;

  subscribe = (listener: StoreListener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Called while LyricEditor is already rendering a semantic document change.
   * Subscribers render in that same tree pass, so notifying here would create a
   * redundant follow-up root update.
   */
  prepareInput(
    signature: string,
    staleSnapshot: ExportCardReadiness | (() => ExportCardReadiness)
  ) {
    if (this.desiredSignature === signature) {
      return false;
    }

    this.desiredSignature = signature;
    this.snapshot = typeof staleSnapshot === "function" ? staleSnapshot() : staleSnapshot;
    return true;
  }

  publish(signature: string, nextSnapshot: ExportCardReadiness) {
    if (this.desiredSignature !== signature || sameExportCardReadiness(this.snapshot, nextSnapshot)) {
      return false;
    }

    this.snapshot = nextSnapshot;
    for (const listener of this.listeners) {
      listener();
    }
    return true;
  }

  dispose() {
    this.listeners.clear();
  }
}

const subscribeToNothing = () => () => {};
const getNoReadinessSnapshot = () => null;

export function useOptionalExportCardReadinessSnapshot(store?: ExportCardReadinessStore) {
  return useSyncExternalStore(
    store?.subscribe ?? subscribeToNothing,
    store?.getSnapshot ?? getNoReadinessSnapshot,
    store?.getServerSnapshot ?? getNoReadinessSnapshot
  );
}

function sameExportCardReadiness(left: ExportCardReadiness, right: ExportCardReadiness) {
  return (
    left.isReady === right.isReady &&
    left.blockingReason === right.blockingReason &&
    sameLineStatus(left.lineStatus, right.lineStatus) &&
    left.isCardMounted === right.isCardMounted &&
    left.areFontsReady === right.areFontsReady &&
    left.isCardSizeStable === right.isCardSizeStable &&
    left.isArtworkReady === right.isArtworkReady &&
    left.isAutoWidthStable === right.isAutoWidthStable &&
    left.isAutoHeightStable === right.isAutoHeightStable &&
    left.measuredAutoHeight === right.measuredAutoHeight &&
    left.hasContentOverflow === right.hasContentOverflow
  );
}

function sameLineStatus(left: ExportLyricLineStatus, right: ExportLyricLineStatus) {
  return (
    left.originalLineCount === right.originalLineCount &&
    left.translationLineCount === right.translationLineCount &&
    left.totalLineCount === right.totalLineCount &&
    left.maxLineCount === right.maxLineCount &&
    left.remainingLineCount === right.remainingLineCount &&
    left.exceededLineCount === right.exceededLineCount &&
    left.isExempt === right.isExempt &&
    left.isOverLimit === right.isOverLimit &&
    left.canExport === right.canExport
  );
}

const OBSERVED_EXPORT_CARD_SELECTORS = [
  "[data-card-content]",
  "[data-card-header]",
  "[data-card-lyrics-viewport]",
  "[data-card-lyrics]",
  "[data-card-footer]",
  "[data-instrumental-song-info]"
] as const;

type ResizeObserverLike = Pick<ResizeObserver, "observe" | "unobserve" | "disconnect">;
type MutationObserverLike = Pick<MutationObserver, "observe" | "disconnect">;

export type ExportCardFontSetLike = {
  readonly ready: Promise<unknown>;
  addEventListener: (type: "loading" | "loadingdone" | "loadingerror", listener: EventListener) => void;
  removeEventListener: (type: "loading" | "loadingdone" | "loadingerror", listener: EventListener) => void;
};

export type ExportCardCoordinatorEnvironment = {
  createResizeObserver: (callback: ResizeObserverCallback) => ResizeObserverLike | null;
  createMutationObserver: (callback: MutationCallback) => MutationObserverLike | null;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (frame: number) => void;
  getFontSet: () => ExportCardFontSetLike | null;
};

export type ExportCardDomCoordinatorInput = {
  getContainer: () => HTMLElement | null;
  evaluate: (container: HTMLElement | null) => void;
  environment?: ExportCardCoordinatorEnvironment;
};

/** One observer and one animation-frame scheduler own the live off-screen tree. */
export class ExportCardDomCoordinator {
  private readonly getContainer: () => HTMLElement | null;
  private readonly evaluate: (container: HTMLElement | null) => void;
  private readonly environment: ExportCardCoordinatorEnvironment;
  private active = false;
  private frame: number | null = null;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserverLike | null = null;
  private mutationObserver: MutationObserverLike | null = null;
  private readonly observedResizeTargets = new Set<HTMLElement>();
  private fontSet: ExportCardFontSetLike | null = null;
  private queuedFontReady: Promise<unknown> | null = null;

  constructor({
    getContainer,
    evaluate,
    environment = createBrowserExportCardCoordinatorEnvironment()
  }: ExportCardDomCoordinatorInput) {
    this.getContainer = getContainer;
    this.evaluate = evaluate;
    this.environment = environment;
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.resizeObserver = this.environment.createResizeObserver(() => this.requestEvaluation());
    this.mutationObserver = this.environment.createMutationObserver(() => {
      this.syncContainerAndTargets();
      this.requestEvaluation();
    });
    this.fontSet = this.environment.getFontSet();
    this.fontSet?.addEventListener("loading", this.handleFontActivity);
    this.fontSet?.addEventListener("loadingdone", this.handleFontActivity);
    this.fontSet?.addEventListener("loadingerror", this.handleFontActivity);
    this.syncContainerAndTargets();
    this.queueCurrentFontReady();
    this.scheduleEvaluation();
  }

  requestEvaluation() {
    if (!this.active) return;
    this.syncContainerAndTargets();
    this.queueCurrentFontReady();
    this.scheduleEvaluation();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.frame !== null) {
      this.environment.cancelFrame(this.frame);
      this.frame = null;
    }
    this.detachContainer();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver = null;
    this.fontSet?.removeEventListener("loading", this.handleFontActivity);
    this.fontSet?.removeEventListener("loadingdone", this.handleFontActivity);
    this.fontSet?.removeEventListener("loadingerror", this.handleFontActivity);
    this.fontSet = null;
    this.queuedFontReady = null;
  }

  private readonly handleFontActivity: EventListener = () => {
    if (!this.active) return;
    this.queueCurrentFontReady();
    this.scheduleEvaluation();
  };

  private readonly handleImageSettled: EventListener = () => {
    if (this.active) this.scheduleEvaluation();
  };

  private scheduleEvaluation() {
    if (!this.active) return;
    if (this.frame !== null) this.environment.cancelFrame(this.frame);
    this.frame = this.environment.requestFrame(() => {
      this.frame = null;
      if (!this.active) return;
      this.syncContainerAndTargets();
      this.evaluate(this.container);
    });
  }

  private queueCurrentFontReady() {
    const ready = this.fontSet?.ready;
    if (!ready || ready === this.queuedFontReady) return;
    this.queuedFontReady = ready;
    void ready.then(
      () => {
        if (this.active && this.queuedFontReady === ready) this.scheduleEvaluation();
      },
      () => {
        if (this.active && this.queuedFontReady === ready) this.scheduleEvaluation();
      }
    );
  }

  private syncContainerAndTargets() {
    const nextContainer = this.getContainer();
    if (nextContainer !== this.container) {
      if (this.container) this.detachContainer();
      this.container = nextContainer;
      if (this.container) {
        this.container.addEventListener("load", this.handleImageSettled, true);
        this.container.addEventListener("error", this.handleImageSettled, true);
        this.mutationObserver?.observe(this.container, {
          attributes: true,
          attributeFilter: ["class", "style", "data-cover-extension-state"],
          childList: true,
          characterData: true,
          subtree: true
        });
      }
    }

    const nextTargets = collectExportCardResizeTargets(this.container);
    for (const target of this.observedResizeTargets) {
      if (!nextTargets.has(target)) {
        this.resizeObserver?.unobserve(target);
        this.observedResizeTargets.delete(target);
      }
    }
    for (const target of nextTargets) {
      if (!this.observedResizeTargets.has(target)) {
        this.resizeObserver?.observe(target);
        this.observedResizeTargets.add(target);
      }
    }
  }

  private detachContainer() {
    this.container?.removeEventListener("load", this.handleImageSettled, true);
    this.container?.removeEventListener("error", this.handleImageSettled, true);
    this.mutationObserver?.disconnect();
    for (const target of this.observedResizeTargets) {
      this.resizeObserver?.unobserve(target);
    }
    this.observedResizeTargets.clear();
    this.container = null;
  }
}

export function collectExportCardResizeTargets(container: HTMLElement | null) {
  const targets = new Set<HTMLElement>();
  const root = findExportCard(container);
  if (!root) return targets;
  targets.add(root);
  for (const selector of OBSERVED_EXPORT_CARD_SELECTORS) {
    const target = root.querySelector<HTMLElement>(selector);
    if (target) targets.add(target);
  }
  return targets;
}

function createBrowserExportCardCoordinatorEnvironment(): ExportCardCoordinatorEnvironment {
  return {
    createResizeObserver: (callback) => (
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(callback)
    ),
    createMutationObserver: (callback) => (
      typeof MutationObserver === "undefined" ? null : new MutationObserver(callback)
    ),
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (frame) => cancelAnimationFrame(frame),
    getFontSet: () => {
      if (typeof document === "undefined" || !document.fonts) return null;
      const fonts = document.fonts;
      return {
        get ready() {
          return fonts.ready;
        },
        addEventListener: (type, listener) => fonts.addEventListener(type, listener),
        removeEventListener: (type, listener) => fonts.removeEventListener(type, listener)
      };
    }
  };
}

export type ExportCardBlockingReason = ExportSafetyBlockingReason;

// Fractional line heights can make Chromium report a 2-3px scroll delta even
// when the intrinsic lyrics block is fully contained by its viewport.
export const EXPORT_CARD_OVERFLOW_TOLERANCE = 4;

export type UseExportCardReadinessInput = {
  state: AppState;
  setState: Dispatch<SetStateAction<AppState>>;
  exportCardRef: RefObject<HTMLElement | null>;
  isAutoWidthStable?: boolean;
};

export type UseExportCardReadinessResult = {
  store: ExportCardReadinessStore;
  lineStatus: ExportLyricLineStatus;
};

export type LiveExportCardValidation = {
  blockingReason: ExportCardBlockingReason | null;
  lineStatus: ExportLyricLineStatus;
};

type DomReadiness = Omit<ExportCardReadiness, "isReady" | "blockingReason" | "lineStatus">;

type CurrentMeasurementInput = {
  state: AppState;
  signature: string;
  autoHeightSignature: string;
  isAutoWidthStable: boolean;
};

const initialDomReadiness: DomReadiness = {
  isCardMounted: false,
  areFontsReady: false,
  isCardSizeStable: false,
  isArtworkReady: false,
  isAutoWidthStable: false,
  isAutoHeightStable: false,
  measuredAutoHeight: null,
  hasContentOverflow: false
};

/**
 * Coordinates the independent export DOM without subscribing LyricEditor to
 * every settled readiness publication. Existing child CTA/panel consumers use
 * the returned store, while logical-line status stays in the document render.
 */
export function useExportCardReadiness({
  state,
  setState,
  exportCardRef,
  isAutoWidthStable = true
}: UseExportCardReadinessInput): UseExportCardReadinessResult {
  const signature = createExportCardMeasurementSignature(state, isAutoWidthStable);
  const autoHeightSignature = autoCanvasHeightMeasurementSignature(state);
  const lineStatus = useMemo(() => getExportLyricLineStatus({
    lyricDocument: state.lyricDocument,
    translationEnabled: state.style.translationEnabled,
    contentMode: state.style.contentMode,
    layoutMode: state.style.layoutMode
  }), [
    state.lyricDocument,
    state.style.contentMode,
    state.style.layoutMode,
    state.style.translationEnabled,
    state.style.translationText
  ]);
  const storeRef = useRef<ExportCardReadinessStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new ExportCardReadinessStore(
      createExportCardReadiness(state, initialDomReadiness)
    );
  }
  const store = storeRef.current;
  // This invalidation rides the document/style render already in progress. It
  // changes the CTA timing immediately without scheduling another root render.
  store.prepareInput(
    signature,
    () => createExportCardReadiness(state, initialDomReadiness)
  );

  const inputRef = useRef<CurrentMeasurementInput>({
    state,
    signature,
    autoHeightSignature,
    isAutoWidthStable
  });
  inputRef.current = {
    state,
    signature,
    autoHeightSignature,
    isAutoWidthStable
  };
  const coordinatorRef = useRef<ExportCardDomCoordinator | null>(null);

  useEffect(() => {
    const coordinator = new ExportCardDomCoordinator({
      getContainer: () => exportCardRef.current,
      evaluate: (container) => {
        const input = inputRef.current;
        const domReadiness = evaluateExportCardDom(
          input.state,
          container,
          input.isAutoWidthStable
        );
        applyMeasuredAutoCanvasHeight(setState, input, domReadiness.measuredAutoHeight);
        store.publish(
          input.signature,
          createExportCardReadiness(input.state, domReadiness)
        );
      }
    });
    coordinatorRef.current = coordinator;
    coordinator.start();

    return () => {
      if (coordinatorRef.current === coordinator) coordinatorRef.current = null;
      coordinator.stop();
    };
  }, [exportCardRef, setState, store]);

  useEffect(() => {
    coordinatorRef.current?.requestEvaluation();
  }, [signature]);

  return { store, lineStatus };
}

/** Re-evaluates the DOM immediately at export time instead of trusting store state. */
export function getLiveExportCardValidation(
  state: AppState,
  container: HTMLElement | null,
  isAutoWidthStable = true
): LiveExportCardValidation {
  const readiness = evaluateExportCardDom(state, container, isAutoWidthStable);
  const { lineStatus, blockingReason } = evaluateMinimumExportSafety(state, readiness);

  return {
    blockingReason,
    lineStatus
  };
}

/** Any value rendered by ExportCardHost participates; unrelated AppState does not. */
export function createExportCardMeasurementSignature(
  state: AppState,
  isAutoWidthStable = true
) {
  return JSON.stringify({
    lyricDocument: {
      id: state.lyricDocument.id,
      revision: state.lyricDocument.revision
    },
    locale: state.locale,
    song: state.song,
    coverArtwork: state.coverArtwork,
    style: state.style,
    isAutoWidthStable
  });
}

export function evaluateExportCardDom(
  state: AppState,
  container: HTMLElement | null,
  isAutoWidthStable: boolean
): DomReadiness {
  const root = findExportCard(container);
  const isCardMounted = Boolean(root);
  const areFontsReady = typeof document !== "undefined" && document.fonts.status === "loaded";
  // Semantic safety and physical DOM readiness form separate export gates.
  const expectedSize = getCardSize(state.style);
  const isCardSizeStable = Boolean(
    root &&
    Math.abs(root.offsetWidth - expectedSize.width) <= 1 &&
    Math.abs(root.offsetHeight - expectedSize.height) <= 1
  );
  const coverSourceUrl = state.song.proxiedCoverUrl || proxiedImageUrl(state.song.coverUrl);
  const artworkParticipates = Boolean(
    coverSourceUrl &&
    ((state.style.contentMode ?? "lyrics") === "instrumental" || state.style.showCover)
  );
  const isArtworkReady = (!artworkParticipates || isArtworkAnalysisSettled(coverSourceUrl, state.coverArtwork)) &&
    !root?.querySelector('[data-cover-extension-state="pending"]');
  // This one measurement is shared by auto-height convergence and readiness.
  const measuredAutoHeight = root ? measureAutoCanvasHeight(state, container) : null;
  const isAutoHeightStable = !isPortraitCustomAutoHeight(state) || Boolean(
    measuredAutoHeight !== null &&
    Math.abs(measuredAutoHeight - expectedSize.height) <= AUTO_HEIGHT_SETTLE_TOLERANCE
  );

  return {
    isCardMounted,
    areFontsReady,
    isCardSizeStable,
    isArtworkReady,
    isAutoWidthStable,
    isAutoHeightStable,
    measuredAutoHeight,
    hasContentOverflow: root ? detectExportCardOverflow(root) : false
  };
}

export function detectExportCardOverflow(root: HTMLElement, tolerance = EXPORT_CARD_OVERFLOW_TOLERANCE) {
  const contracts = [
    { selector: "[data-card-safe]", checkInline: true },
    // Portrait content intentionally places its fixed-width lyrics viewport
    // inside horizontal padding. Descendant contracts own inline clipping;
    // this aggregate container owns only the full vertical content extent.
    { selector: "[data-card-content]", checkInline: false },
    { selector: "[data-card-header]", checkInline: true },
    { selector: "[data-card-lyrics-viewport]", checkInline: true },
    { selector: "[data-card-lyrics]", checkInline: true },
    { selector: "[data-card-footer]", checkInline: true },
    { selector: "[data-instrumental-song-info]", checkInline: true },
    { selector: "[data-card-accessories]", checkInline: true }
  ] as const;

  return contracts.some(({ selector, checkInline }) => {
    const element = root.querySelector<HTMLElement>(selector);
    return Boolean(element && (
      element.scrollHeight > element.clientHeight + tolerance ||
      (checkInline && element.scrollWidth > element.clientWidth + tolerance)
    ));
  });
}

function createExportCardReadiness(state: AppState, dom: DomReadiness): ExportCardReadiness {
  const { lineStatus, blockingReason } = evaluateMinimumExportSafety(state, dom);
  return {
    isReady: blockingReason === null,
    blockingReason,
    lineStatus,
    ...dom
  };
}

function applyMeasuredAutoCanvasHeight(
  setState: Dispatch<SetStateAction<AppState>>,
  input: CurrentMeasurementInput,
  nextHeight: number | null
) {
  // Width must settle first because wrapping couples the two automatic dimensions.
  if (
    nextHeight === null ||
    !input.isAutoWidthStable ||
    !isPortraitCustomAutoHeight(input.state) ||
    Math.abs(input.state.style.height - nextHeight) <= AUTO_HEIGHT_SETTLE_TOLERANCE
  ) {
    return;
  }

  setState((current) => {
    if (
      !isPortraitCustomAutoHeight(current) ||
      autoCanvasHeightMeasurementSignature(current) !== input.autoHeightSignature ||
      Math.abs(current.style.height - nextHeight) <= AUTO_HEIGHT_SETTLE_TOLERANCE
    ) {
      return current;
    }

    return {
      ...current,
      style: {
        ...current.style,
        height: nextHeight
      }
    };
  });
}
