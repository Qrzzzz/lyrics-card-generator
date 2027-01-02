import { createExportSnapshot, type ExportSnapshot, getClipboardRasterSizeIssue, getExportRasterSizeIssue, runExportTransaction, type ExportTransactionMutex, ClipboardRasterSizeLimitError, ExportRasterSizeLimitError, ExportRasterSizeMismatchError, getExpectedExportRasterSize } from "@/lib/export-transaction";
import type { AppState } from "@/lib/types";
import { toCanvas } from "html-to-image";
import { buildExportFontEmbedCSS } from "@/lib/export-font-embed";
import { writePngDataUrlToClipboard } from "@/lib/image-clipboard";
import { getLyricsCardDesktopApi } from "@/lib/desktop-api";
import { EXPORT_FORMAT_OPTIONS, type ExportFormatId } from "@/lib/settings/types";

type CaptureAdapter = {
  copyNodeAsPng: typeof copyNodeAsPng;
  exportNodeAsImage: typeof exportNodeAsImage;
};

export type ImageOutputFailure = {
  action: "export" | "copy";
  reason: "blocked" | "size" | "timeout" | "failed";
  message: string;
};

/** Shared output lifecycle; platforms own host readiness and resource leases. */
export async function runImageOutputController(options: {
  action: "export" | "copy";
  state: AppState;
  pixelRatio: number;
  revision: number;
  format: ExportFormatId;
  mutex: ExportTransactionMutex;
  blockingMessage: () => string | null | undefined;
  validate: (snapshot: ExportSnapshot) => string | null;
  mount: (snapshot: ExportSnapshot, signal: AbortSignal) => Promise<HTMLElement>;
  unmount: () => void;
  loadCapture: () => Promise<CaptureAdapter>;
  notify: (message: string, kind: "success" | "warning" | "error") => void;
  messages: { tooLarge: string; busy: string; failed: string; success?: string; timeout?: string };
  onFailure?: (failure: ImageOutputFailure) => void;
  onSuccess?: () => void;
  timeoutMs?: number;
}) {
  const { action, messages, notify } = options;
  const fail = (message: string, reason: ImageOutputFailure["reason"], tone: "warning" | "error" = "error") => {
    if (options.onFailure) options.onFailure({ action, reason, message });
    else notify(message, tone);
  };
  const failError = (error: unknown) => {
    const timedOut = error instanceof Error && error.name === "ExportTransactionTimeoutError";
    fail(timedOut ? messages.timeout ?? messages.failed : messages.failed, timedOut ? "timeout" : "failed");
  };
  const blocked = options.blockingMessage();
  if (blocked) { fail(blocked, "blocked", "warning"); return; }
  const rasterIssue = action === "copy" ? getClipboardRasterSizeIssue : getExportRasterSizeIssue;
  const isTooLarge = (snapshot: ExportSnapshot) => rasterIssue(snapshot.width, snapshot.height, snapshot.pixelRatio);
  try {
    const snapshot = createExportSnapshot(options.state, options.pixelRatio, options.revision, action === "copy" ? "png" : options.format);
    if (isTooLarge(snapshot)) { fail(messages.tooLarge, "size", "warning"); return; }
    const result = await runExportTransaction({
      mutex: options.mutex,
      snapshot,
      timeoutMs: options.timeoutMs,
      mountSnapshot: options.mount,
      unmountSnapshot: options.unmount,
      validateSnapshot: (mounted) => isTooLarge(mounted) ? messages.tooLarge : options.validate(mounted),
      captureSnapshot: async (mounted, node, signal) => {
        const capture = await options.loadCapture();
        if (signal.aborted) throw signal.reason;
        return action === "copy"
          ? capture.copyNodeAsPng(node, mounted.width, mounted.height, mounted.pixelRatio, signal)
          : capture.exportNodeAsImage(node, mounted.fileName, mounted.format, mounted.width, mounted.height, mounted.pixelRatio, signal);
      }
    });
    if (result.ok) {
      options.onSuccess?.();
      if (messages.success) notify(messages.success, "success");
    } else if (result.kind === "busy") notify(messages.busy, "warning");
    else if (result.kind === "blocked") fail(result.reason, "blocked", "warning");
    else if (action === "copy" && result.error instanceof Error && result.error.name === "ImageClipboardSizeLimitError") fail(messages.tooLarge, "size", "warning");
    else {
      console.error(`[Lyrics Card Generator] ${action} image output failed`, result.error);
      failError(result.error);
    }
  } catch (error) {
    console.error(`[Lyrics Card Generator] ${action} image output failed`, error);
    failError(error);
  }
}

export type ExportImageRenderOptions = {
  cacheBust: boolean;
  pixelRatio: number;
  width: number;
  height: number;
  style: Record<string, string>;
  fontEmbedCSS?: string;
};

export type ExportImageDependencies = {
  renderNode: (
    node: HTMLElement,
    format: ExportFormatId,
    options: ExportImageRenderOptions
  ) => Promise<{ dataUrl: string; width: number; height: number }>;
  commitDownload: (dataUrl: string, fileName: string, snapshotId?: string, signal?: AbortSignal) => void | Promise<void>;
};

export type CopyImageDependencies = {
  renderNode: ExportImageDependencies["renderNode"];
  commitClipboard: (dataUrl: string) => void | Promise<void>;
};

const defaultDependencies: ExportImageDependencies = {
  renderNode: async (node, format, options) => {
    const fontEmbedCSS = options.fontEmbedCSS ?? await buildExportFontEmbedCSS(node);
    const renderOptions = fontEmbedCSS !== undefined ? { ...options, fontEmbedCSS } : options;
    const card = node.querySelector<HTMLElement>("[data-lyric-light]")?.parentElement;
    const canvas = card ? await captureLightCard(node, card, renderOptions) : await toCanvas(node, renderOptions);
    const formatOption = EXPORT_FORMAT_OPTIONS.find((option) => option.id === format);
    if (!formatOption) throw new Error(`Unsupported export format: ${format}`);
    const dataUrl = canvas.toDataURL(formatOption.mimeType, format === "png" ? undefined : 0.94);
    if (format === "webp" && getDataUrlMediaType(dataUrl) !== "image/webp") {
      throw new Error("WebP export is not supported by this browser.");
    }
    return { dataUrl, width: canvas.width, height: canvas.height };
  },
  commitDownload: async (dataUrl, fileName, snapshotId, signal) => {
    const desktop = getLyricsCardDesktopApi();
    if (snapshotId && desktop?.prepareImageDownload && desktop.onImageDownloadResult) {
      if (!await desktop.prepareImageDownload(snapshotId, fileName, dataUrl)) throw new Error("The native image download could not start.");
    }
    throwIfAborted(signal);
    const link = document.createElement("a");
    link.download = fileName;
    link.href = dataUrl;
    link.click();
  }
};

async function captureLightCard(node: HTMLElement, card: HTMLElement, options: ExportImageRenderOptions) {
  const { renderLyricLight } = await import("@/lib/render-lyric-light");
  const mask = await renderLyricLight(card, options.pixelRatio);
  // Preserve layout while the capture replaces the native text with the shaded mask.
  card.setAttribute("data-light-capture", "");
  try {
    const canvas = await toCanvas(node, {
      ...options,
      fetchRequestInit: { cache: "no-store" },
      filter: (element) => !element.matches?.("[data-lyric-light]")
    });
    canvas.getContext("2d")!.drawImage(mask, 0, 0);
    return canvas;
  } finally {
    card.removeAttribute("data-light-capture");
  }
}

const defaultCopyDependencies: CopyImageDependencies = {
  renderNode: defaultDependencies.renderNode,
  commitClipboard: writePngDataUrlToClipboard
};

export async function exportNodeAsImage(
  node: HTMLElement,
  fileName: string,
  format: ExportFormatId,
  width: number,
  height: number,
  pixelRatio = 2,
  signal?: AbortSignal,
  dependencies: ExportImageDependencies = defaultDependencies
) {
  const dataUrl = await renderNodeAsImageData(
    node,
    format,
    width,
    height,
    pixelRatio,
    signal,
    dependencies
  );

  // html-to-image cannot cancel an in-flight render. Never perform the
  // irreversible download if the transaction timed out while it was running.
  throwIfAborted(signal);

  await dependencies.commitDownload(dataUrl, fileName, node.dataset?.exportSnapshotId, signal);
}

export async function copyNodeAsPng(
  node: HTMLElement,
  width: number,
  height: number,
  pixelRatio = 2,
  signal?: AbortSignal,
  dependencies: CopyImageDependencies = defaultCopyDependencies
) {
  const clipboardSizeIssue = getClipboardRasterSizeIssue(width, height, pixelRatio);
  if (clipboardSizeIssue) throw new ClipboardRasterSizeLimitError(clipboardSizeIssue);
  const dataUrl = await renderNodeAsImageData(
    node,
    "png",
    width,
    height,
    pixelRatio,
    signal,
    dependencies
  );

  // Clipboard writes are irreversible just like downloads, so a render that
  // finishes after cancellation must never replace the user's clipboard.
  throwIfAborted(signal);
  await dependencies.commitClipboard(dataUrl);
}

async function renderNodeAsImageData(
  node: HTMLElement,
  format: ExportFormatId,
  width: number,
  height: number,
  pixelRatio: number,
  signal: AbortSignal | undefined,
  dependencies: Pick<ExportImageDependencies, "renderNode">
) {
  throwIfAborted(signal);

  const sizeIssue = getExportRasterSizeIssue(width, height, pixelRatio);
  if (sizeIssue) throw new ExportRasterSizeLimitError(sizeIssue);
  const expectedSize = getExpectedExportRasterSize(width, height, pixelRatio);

  const rendered = await dependencies.renderNode(node, format, {
    // html-to-image appends a query string when cacheBust is enabled. That is
    // valid for HTTP images but invalidates local blob: URLs completely.
    cacheBust: shouldCacheBust(node),
    pixelRatio,
    width,
    height,
    style: {
      width: `${width}px`,
      height: `${height}px`,
      transform: "none"
    }
  });

  if (rendered.width !== expectedSize.width || rendered.height !== expectedSize.height) {
    throw new ExportRasterSizeMismatchError(expectedSize, {
      width: rendered.width,
      height: rendered.height
    });
  }

  const formatOption = EXPORT_FORMAT_OPTIONS.find((option) => option.id === format);
  if (!formatOption || getDataUrlMediaType(rendered.dataUrl) !== formatOption.mimeType) {
    throw new Error(`The rendered image does not match the requested ${format.toUpperCase()} format.`);
  }

  throwIfAborted(signal);
  return rendered.dataUrl;
}

function getDataUrlMediaType(dataUrl: string) {
  const match = /^data:([^;,]+)(?:;[^,]*)?,/i.exec(dataUrl);
  return match?.[1]?.trim().toLowerCase() ?? null;
}

function shouldCacheBust(node: HTMLElement) {
  if (typeof node.querySelectorAll !== "function") return true;
  const images = Array.from(node.querySelectorAll<HTMLImageElement>("img"));
  return !images.some((image) => image.currentSrc.startsWith("blob:") || image.src.startsWith("blob:"));
}

export function exportNodeAsPng(
  node: HTMLElement,
  fileName: string,
  width: number,
  height: number,
  pixelRatio = 2,
  signal?: AbortSignal,
  dependencies: ExportImageDependencies = defaultDependencies
) {
  return exportNodeAsImage(node, fileName, "png", width, height, pixelRatio, signal, dependencies);
}

function throwIfAborted(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new DOMException("The export was cancelled.", "AbortError");
}
