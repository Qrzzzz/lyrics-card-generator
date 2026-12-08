import resourceBudgets from "@/shared/resource-budgets.json";
import { getExportLyricLineStatus, type ExportLyricLineStatus, MAX_EXPORT_LYRIC_LINES } from "@/lib/lyrics-document";
import type { AppState, CardStyle, CoverArtworkAnalysis, Locale, SongInfo } from "@/lib/types";
import type { createT } from "@/lib/i18n";
import { getCardSize } from "@/lib/card-size";
import { EXPORT_FORMAT_OPTIONS, type ExportFormatId } from "@/lib/settings/types";
import { cloneLyricDocument, serializeLyricDocumentSource, type LyricDocumentV2 } from "@/lib/lyrics-document-v2";
import { withLyricDocument } from "@/lib/lyrics-document-state";
import { sanitizeFilePart } from "@/lib/utils";
import { createLandscapeMeasurementKey } from "@/lib/landscape-measurement-key";

export const EXPORT_CANVAS_DIMENSION_LIMIT = resourceBudgets.clipboardImage.maxDimension;
export const CLIPBOARD_IMAGE_PIXEL_LIMIT = resourceBudgets.clipboardImage.decodedPixels;

export type ExportRasterSize = Readonly<{
  width: number;
  height: number;
}>;

export type ExportRasterSizeIssue = Readonly<{
  expected: ExportRasterSize;
  limit: number;
}>;

export type ClipboardRasterSizeIssue = Readonly<{
  expected: ExportRasterSize;
  dimensionLimit: number;
  pixelLimit: number;
  reason: "dimension" | "area";
}>;

export function getExpectedExportRasterSize(
  width: number,
  height: number,
  pixelRatio: number
): ExportRasterSize {
  return {
    // HTMLCanvasElement converts assigned dimensions to integers.
    width: Math.floor(width * pixelRatio),
    height: Math.floor(height * pixelRatio)
  };
}

export function getExportRasterSizeIssue(
  width: number,
  height: number,
  pixelRatio: number
): ExportRasterSizeIssue | null {
  const expected = getExpectedExportRasterSize(width, height, pixelRatio);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(pixelRatio) ||
    width <= 0 ||
    height <= 0 ||
    pixelRatio <= 0 ||
    !Number.isFinite(expected.width) ||
    !Number.isFinite(expected.height) ||
    expected.width <= 0 ||
    expected.height <= 0 ||
    expected.width > EXPORT_CANVAS_DIMENSION_LIMIT ||
    expected.height > EXPORT_CANVAS_DIMENSION_LIMIT
  ) {
    return { expected, limit: EXPORT_CANVAS_DIMENSION_LIMIT };
  }
  return null;
}

export function getClipboardRasterSizeIssue(
  width: number,
  height: number,
  pixelRatio: number
): ClipboardRasterSizeIssue | null {
  const expected = getExpectedExportRasterSize(width, height, pixelRatio);
  if (getExportRasterSizeIssue(width, height, pixelRatio)) {
    return {
      expected,
      dimensionLimit: resourceBudgets.clipboardImage.maxDimension,
      pixelLimit: CLIPBOARD_IMAGE_PIXEL_LIMIT,
      reason: "dimension"
    };
  }
  if (expected.width > Math.floor(CLIPBOARD_IMAGE_PIXEL_LIMIT / expected.height)) {
    return {
      expected,
      dimensionLimit: resourceBudgets.clipboardImage.maxDimension,
      pixelLimit: CLIPBOARD_IMAGE_PIXEL_LIMIT,
      reason: "area"
    };
  }
  return null;
}

export class ExportRasterSizeLimitError extends Error {
  readonly issue: ExportRasterSizeIssue;

  constructor(issue: ExportRasterSizeIssue) {
    super(
      `The requested export size ${issue.expected.width} x ${issue.expected.height} exceeds the supported ${issue.limit}px canvas limit.`
    );
    this.name = "ExportRasterSizeLimitError";
    this.issue = issue;
  }
}

export class ExportRasterSizeMismatchError extends Error {
  readonly expected: ExportRasterSize;
  readonly actual: ExportRasterSize;

  constructor(expected: ExportRasterSize, actual: ExportRasterSize) {
    super(
      `The rendered image size ${actual.width} x ${actual.height} does not match the requested ${expected.width} x ${expected.height}.`
    );
    this.name = "ExportRasterSizeMismatchError";
    this.expected = expected;
    this.actual = actual;
  }
}

export class ClipboardRasterSizeLimitError extends Error {
  readonly issue: ClipboardRasterSizeIssue;

  constructor(issue: ClipboardRasterSizeIssue) {
    super(
      issue.reason === "area"
        ? `The clipboard image would contain ${issue.expected.width * issue.expected.height} pixels, exceeding the supported ${issue.pixelLimit}-pixel clipboard limit.`
        : `The requested clipboard image size ${issue.expected.width} x ${issue.expected.height} exceeds the supported ${issue.dimensionLimit}px canvas limit.`
    );
    this.name = "ClipboardRasterSizeLimitError";
    this.issue = issue;
  }
}

export type ExportSafetyBlockingReason =
  | "lyrics-limit"
  | "card-unavailable"
  | "fonts-loading"
  | "card-measuring"
  | "content-overflow";

export type ExportDomSafety = {
  isCardMounted: boolean;
  areFontsReady: boolean;
  isCardSizeStable: boolean;
  isArtworkReady: boolean;
  isAutoWidthStable: boolean;
  isAutoHeightStable: boolean;
  hasContentOverflow: boolean;
};

export function evaluateMinimumExportSafety(state: AppState, dom: ExportDomSafety) {
  const lineStatus = getExportLyricLineStatus({
    lyricDocument: state.lyricDocument,
    translationEnabled: state.style.translationEnabled,
    contentMode: state.style.contentMode,
    layoutMode: state.style.layoutMode
  });
  return {
    lineStatus,
    blockingReason: resolveBlockingReason(lineStatus, dom)
  };
}

function resolveBlockingReason(
  lineStatus: ExportLyricLineStatus,
  readiness: ExportDomSafety
): ExportSafetyBlockingReason | null {
  // The order is user-facing precedence: document policy first, then readiness,
  // measurement stability, and finally content geometry.
  if (!lineStatus.canExport) return "lyrics-limit";
  if (!readiness.isCardMounted) return "card-unavailable";
  if (!readiness.areFontsReady) return "fonts-loading";
  if (!readiness.isCardSizeStable || !readiness.isArtworkReady || !readiness.isAutoWidthStable || !readiness.isAutoHeightStable) return "card-measuring";
  if (readiness.hasContentOverflow) return "content-overflow";
  return null;
}

export function resolveExportSafetyMessage(
  reason: ExportSafetyBlockingReason,
  totalLineCount: number,
  t: ReturnType<typeof createT>,
  maxLineCount = MAX_EXPORT_LYRIC_LINES
) {
  switch (reason) {
    case "lyrics-limit":
      return t("lyricsLineLimitExceeded", { total: totalLineCount, max: maxLineCount });
    case "fonts-loading":
      return t("exportFontsLoading");
    case "card-measuring":
      return t("exportCardMeasuring");
    case "content-overflow":
      return t("exportContentOverflow");
    case "card-unavailable":
    default:
      return t("exportCardUnavailable");
  }
}

export type ExportSnapshot = Readonly<{
  id: string;
  revision: number;
  documentRevision: number;
  song: Readonly<SongInfo>;
  lyricDocument: Readonly<LyricDocumentV2>;
  /** @deprecated Compatibility projection; renderers consume lyricDocument. */
  lyrics: string;
  style: Readonly<CardStyle>;
  coverArtwork?: Readonly<CoverArtworkAnalysis>;
  locale: Locale;
  pixelRatio: number;
  format: ExportFormatId;
  width: number;
  height: number;
  fileName: string;
  landscapeMeasurementKey?: string;
}>;

let nextSnapshotId = 0;

/**
 * Clones and freezes all render inputs so edits made while an asynchronous
 * export is mounting cannot change the pixels or filename mid-transaction.
 */
export function createExportSnapshot(
  state: AppState,
  pixelRatio: number,
  revision: number,
  format: ExportFormatId = "png"
): ExportSnapshot {
  const song = structuredClone(state.song);
  const lyricDocument = cloneLyricDocument(state.lyricDocument);
  const style = structuredClone(state.style);
  const coverArtwork = state.coverArtwork ? structuredClone(state.coverArtwork) : undefined;
  const landscapeMeasurementKey = (style.layoutMode ?? "portrait") === "landscape"
    ? createLandscapeMeasurementKey(state)
    : undefined;
  if (landscapeMeasurementKey && style.landscapePlan?.measurementKey !== landscapeMeasurementKey) {
    throw new Error("Landscape layout measurement is stale.");
  }
  const size = getCardSize(style);
  const extension = EXPORT_FORMAT_OPTIONS.find((option) => option.id === format)?.extension ?? "png";
  return deepFreeze({
    id: `export-${++nextSnapshotId}`,
    revision,
    documentRevision: lyricDocument.revision,
    song,
    lyricDocument,
    lyrics: serializeLyricDocumentSource(lyricDocument),
    style,
    coverArtwork,
    locale: state.locale,
    pixelRatio,
    format,
    width: size.width,
    height: size.height,
    fileName: `lyric-card-${sanitizeFilePart(song.title)}.${extension}`,
    landscapeMeasurementKey
  });
}

export function snapshotAsAppState(snapshot: ExportSnapshot, fallback: AppState): AppState {
  return withLyricDocument({
    ...fallback,
    locale: snapshot.locale,
    song: snapshot.song as SongInfo,
    style: snapshot.style as CardStyle,
    coverArtwork: snapshot.coverArtwork as CoverArtworkAnalysis | undefined
  }, snapshot.lyricDocument as LyricDocumentV2, snapshot.style.translationEnabled);
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  // The snapshot is cloned before reaching this helper, so recursive freezing
  // cannot mutate live editor state; already-frozen nodes also terminate cycles.
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

export class ExportTransactionMutex {
  private locked = false;

  tryAcquire() {
    if (this.locked) return null;
    this.locked = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.locked = false;
    };
  }
}

export type ExportTransactionResult<BlockingReason extends string> =
  | { ok: true }
  | { ok: false; kind: "busy" }
  | { ok: false; kind: "blocked"; reason: BlockingReason }
  | { ok: false; kind: "error"; error: unknown };

export class ExportTransactionTimeoutError extends Error {
  constructor(message = "The export operation timed out.") {
    super(message);
    this.name = "ExportTransactionTimeoutError";
  }
}

export async function runExportTransaction<BlockingReason extends string, Node>({
  mutex,
  snapshot,
  mountSnapshot,
  validateSnapshot,
  captureSnapshot,
  unmountSnapshot,
  timeoutMs = 10000
}: {
  mutex: ExportTransactionMutex;
  snapshot: ExportSnapshot;
  mountSnapshot: (snapshot: ExportSnapshot, signal: AbortSignal) => Promise<Node>;
  validateSnapshot: (snapshot: ExportSnapshot, node: Node) => BlockingReason | null;
  captureSnapshot: (snapshot: ExportSnapshot, node: Node, signal: AbortSignal) => Promise<void>;
  unmountSnapshot: () => void;
  timeoutMs?: number;
}): Promise<ExportTransactionResult<BlockingReason>> {
  // This executes before the first await, so same-turn calls cannot both enter.
  const release = mutex.tryAcquire();
  if (!release) return { ok: false, kind: "busy" };

  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new ExportTransactionTimeoutError());
  }, timeoutMs);

  try {
    const node = await raceWithAbort(mountSnapshot(snapshot, controller.signal), controller.signal);
    throwIfAborted(controller.signal);
    const reason = validateSnapshot(snapshot, node);
    if (reason) return { ok: false, kind: "blocked", reason };
    // Validation intentionally happens after the snapshot host has settled and
    // immediately before capture. Capture implementations must honor the signal
    // before performing their irreversible download step.
    await raceWithAbort(captureSnapshot(snapshot, node, controller.signal), controller.signal);
    throwIfAborted(controller.signal);
    return { ok: true };
  } catch (error) {
    return { ok: false, kind: "error", error };
  } finally {
    clearTimeout(timeout);
    if (!controller.signal.aborted) controller.abort();
    try { unmountSnapshot(); } finally { release(); }
  }
}

export async function waitForExportSnapshotNode(
  getNode: () => HTMLElement | null,
  snapshotId: string,
  signal?: AbortSignal,
  timeoutMs = 5000
) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });
  const timeout = setTimeout(() => {
    controller.abort(new ExportTransactionTimeoutError("The export snapshot host did not become ready in time."));
  }, timeoutMs);

  try {
    while (true) {
      throwIfAborted(controller.signal);
      const node = getNode();
      if (node?.dataset.exportSnapshotId === snapshotId) {
        // Font readiness plus two paint frames lets React commit the isolated
        // snapshot and the browser resolve its final layout before capture.
        if ("fonts" in document) {
          await raceWithAbort(document.fonts.ready, controller.signal);
        }
        await waitForSnapshotImages(node, controller.signal);
        await raceWithAbort(nextAnimationFrame(), controller.signal);
        await raceWithAbort(nextAnimationFrame(), controller.signal);
        throwIfAborted(controller.signal);
        return node;
      }
      await raceWithAbort(nextAnimationFrame(), controller.signal);
    }
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

async function waitForSnapshotImages(node: HTMLElement, signal: AbortSignal) {
  if (typeof node.querySelectorAll !== "function") return;
  const images = Array.from(node.querySelectorAll<HTMLImageElement>("img"));

  await Promise.all(images.map(async (image) => {
    if (!image.complete) {
      await raceWithAbort(new Promise<void>((resolve) => {
        const settle = () => {
          image.removeEventListener("load", settle);
          image.removeEventListener("error", settle);
          resolve();
        };
        image.addEventListener("load", settle, { once: true });
        image.addEventListener("error", settle, { once: true });
      }), signal);
    }

    if (typeof image.decode === "function" && image.naturalWidth > 0) {
      await raceWithAbort(image.decode().catch(() => undefined), signal);
    }
  }));
}

function nextAnimationFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

function throwIfAborted(signal: AbortSignal) {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new ExportTransactionTimeoutError();
}

function raceWithAbort<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new ExportTransactionTimeoutError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(signal.reason instanceof Error ? signal.reason : new ExportTransactionTimeoutError());
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}
