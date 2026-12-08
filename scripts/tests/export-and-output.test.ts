import test from "node:test";
import assert from "node:assert/strict";
import { defaultState } from "../../components/editor/editor-defaults";
import { evaluateMinimumExportSafety, CLIPBOARD_IMAGE_PIXEL_LIMIT, EXPORT_CANVAS_DIMENSION_LIMIT, ClipboardRasterSizeLimitError, ExportRasterSizeLimitError, ExportRasterSizeMismatchError, getClipboardRasterSizeIssue, getExpectedExportRasterSize, getExportRasterSizeIssue, createExportSnapshot, ExportTransactionMutex, runExportTransaction, waitForExportSnapshotNode, type ExportDomSafety, type ExportSnapshot } from "../../lib/export-transaction";
import { copyNodeAsPng, exportNodeAsImage, exportNodeAsPng, runImageOutputController, type CopyImageDependencies, type ExportImageDependencies, type ImageOutputFailure } from "../../lib/export-image";
import { ImageClipboardUnavailableError, getPngDataUrlEncodedByteLength, writePngDataUrlToClipboard } from "../../lib/image-clipboard";
import { createBlobUrlRetirementState, reconcileBlobUrlRetirement } from "../../lib/object-url-lifecycle";
import type { AppState } from "../../lib/types";
import { withLyricSource, withLyricPlainText } from "../../lib/lyrics-document-state";
import { AUTO_HEIGHT_SETTLE_TOLERANCE, autoCanvasHeightMeasurementSignature, measureAutoCanvasHeight } from "../../components/editor/hooks/useMeasuredCardLayout";
import { EXPORT_CARD_OVERFLOW_TOLERANCE, createExportCardMeasurementSignature, getLiveExportCardValidation, ExportCardDomCoordinator, ExportCardReadinessStore, INITIAL_EXPORT_CARD_READINESS, type ExportCardCoordinatorEnvironment, type ExportCardFontSetLike } from "../../components/editor/hooks/useExportCardReadiness";
import { getPortraitLayout } from "../../lib/card-layout-engine";
import { getCardSize } from "../../lib/card-size";

test("export-transactions", async () => {
  const readyDom: ExportDomSafety = {
    isCardMounted: true,
    areFontsReady: true,
    isCardSizeStable: true,
    isArtworkReady: true,
    isAutoWidthStable: true,
    isAutoHeightStable: true,
    hasContentOverflow: false
  };

  // Snapshots must detach export work from every subsequent live-editor mutation.
  {
    let live: AppState = withLyricSource({
      ...defaultState,
      song: { ...defaultState.song, title: "Snapshot Song", artist: "Before" },
      style: { ...defaultState.style, width: 1200, height: 1800 }
    }, "old lyrics");
    const snapshot = createExportSnapshot(live, 2, 42);
    live.song.title = "Mutated Song";
    live = withLyricSource(live, "new lyrics");
    live.style.width = 640;
    assert.equal(snapshot.song.title, "Snapshot Song");
    assert.equal(snapshot.lyrics, "old lyrics");
    assert.equal(snapshot.width, 1200);
    assert.equal(snapshot.format, "png");
    assert.equal(snapshot.fileName, "lyric-card-Snapshot-Song.png");
    assert.equal(snapshot.revision, 42);
    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.song), true);
    assert.equal(Object.isFrozen(snapshot.style), true);
    assert.equal(Object.isFrozen(snapshot.lyricDocument), true);

    const webpSnapshot = createExportSnapshot(live, 1.4, 43, "webp");
    const jpgSnapshot = createExportSnapshot(live, 1, 44, "jpg");
    assert.equal(webpSnapshot.format, "webp");
    assert.equal(webpSnapshot.fileName, "lyric-card-Mutated-Song.webp");
    assert.equal(jpgSnapshot.format, "jpg");
    assert.equal(jpgSnapshot.fileName, "lyric-card-Mutated-Song.jpg");
  }

  {
    const lines = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
    const state36 = withLyricSource({ ...defaultState, style: { ...defaultState.style } }, lines(36));
    const state37 = withLyricSource(state36, lines(37));
    assert.equal(evaluateMinimumExportSafety(state36, readyDom).blockingReason, null);
    assert.equal(evaluateMinimumExportSafety(state37, readyDom).blockingReason, "lyrics-limit");
    assert.equal(evaluateMinimumExportSafety(state36, { ...readyDom, areFontsReady: false }).blockingReason, "fonts-loading");
    assert.equal(evaluateMinimumExportSafety(state36, { ...readyDom, isCardSizeStable: false }).blockingReason, "card-measuring");
    assert.equal(evaluateMinimumExportSafety(state36, { ...readyDom, isArtworkReady: false }).blockingReason, "card-measuring");
    assert.equal(evaluateMinimumExportSafety(state36, { ...readyDom, hasContentOverflow: true }).blockingReason, "content-overflow");
  }

  async function concurrencyTest() {
    // Same-turn attempts contend for one mutex before either operation can await.
    const mutex = new ExportTransactionMutex();
    const snapshot = createExportSnapshot(defaultState, 1, 1);
    let releaseCapture!: () => void;
    const captureGate = new Promise<void>((resolve) => { releaseCapture = resolve; });
    let markCaptureStarted!: () => void;
    const captureStarted = new Promise<void>((resolve) => { markCaptureStarted = resolve; });
    let captureCount = 0;
    let unmountCount = 0;
    const options = {
      mutex,
      snapshot,
      mountSnapshot: async () => ({ node: true }),
      validateSnapshot: () => null,
      captureSnapshot: async () => {
        captureCount += 1;
        markCaptureStarted();
        await captureGate;
      },
      unmountSnapshot: () => { unmountCount += 1; }
    };

    const first = runExportTransaction(options);
    const second = runExportTransaction(options);
    assert.deepEqual(await second, { ok: false, kind: "busy" });
    await captureStarted;
    assert.equal(captureCount, 1, "same-turn calls must start only one capture");
    releaseCapture();
    assert.deepEqual(await first, { ok: true });
    assert.equal(unmountCount, 1);
  }

  function exportSnapshotProtectsBlobUrlTest() {
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokedUrls: string[] = [];
    URL.revokeObjectURL = (url) => {
      revokedUrls.push(url);
    };

    try {
      const snapshotCoverUrl = "blob:export-snapshot";
      const live: AppState = {
        ...defaultState,
        song: { ...defaultState.song, coverUrl: snapshotCoverUrl }
      };
      const snapshot = createExportSnapshot(live, 1, 9);
      const retirement = createBlobUrlRetirementState(live.song.coverUrl);

      assert.deepEqual(
        reconcileBlobUrlRetirement(retirement, "blob:live-next", snapshot.song.coverUrl),
        [],
        "an active export snapshot keeps its old local cover alive after the document changes"
      );
      assert.deepEqual(
        reconcileBlobUrlRetirement(retirement, "blob:live-latest", snapshot.song.coverUrl),
        ["blob:live-next"],
        "superseded live covers that are not in the snapshot can retire immediately"
      );
      assert.deepEqual(revokedUrls, ["blob:live-next"]);
      assert.deepEqual(
        reconcileBlobUrlRetirement(retirement, "blob:live-latest"),
        [snapshotCoverUrl],
        "the frozen cover retires only after the export snapshot unmounts"
      );
      assert.deepEqual(revokedUrls, ["blob:live-next", snapshotCoverUrl]);
      assert.equal(revokedUrls.includes("blob:live-latest"), false, "the current live cover remains usable");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  }

  async function timeoutReleasesMutexTest() {
    const mutex = new ExportTransactionMutex();
    const snapshot = createExportSnapshot(defaultState, 1, 2);
    let unmountCount = 0;
    const timedOut = await runExportTransaction({
      mutex,
      snapshot,
      mountSnapshot: async () => new Promise<never>(() => {}),
      validateSnapshot: () => null,
      captureSnapshot: async () => {},
      unmountSnapshot: () => { unmountCount += 1; },
      timeoutMs: 20
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.ok ? null : timedOut.kind, "error");
    assert.equal(unmountCount, 1, "a timed-out export must unmount its snapshot");

    let captureCount = 0;
    const retry = await runExportTransaction({
      mutex,
      snapshot,
      mountSnapshot: async () => ({ node: true }),
      validateSnapshot: () => null,
      captureSnapshot: async () => { captureCount += 1; },
      unmountSnapshot: () => { unmountCount += 1; }
    });
    assert.deepEqual(retry, { ok: true });
    assert.equal(captureCount, 1, "the mutex must be reusable after a timeout");
  }

  async function postSettleRevalidationTest() {
    const mutex = new ExportTransactionMutex();
    const snapshot = createExportSnapshot(defaultState, 1, 3);
    const dom = { overflow: false };
    let captureCount = 0;
    const result = await runExportTransaction({
      mutex,
      snapshot,
      mountSnapshot: async () => {
        // Simulate fonts/layout settling after the caller's initial live check.
        dom.overflow = true;
        return dom;
      },
      validateSnapshot: (_snapshot, node) => node.overflow ? "content-overflow" as const : null,
      captureSnapshot: async () => { captureCount += 1; },
      unmountSnapshot: () => {}
    });
    assert.deepEqual(result, { ok: false, kind: "blocked", reason: "content-overflow" });
    assert.equal(captureCount, 0, "a snapshot that destabilizes while settling must not download");
  }

  async function fontReadinessTimeoutTest() {
    const previousDocument = globalThis.document;
    const previousAnimationFrame = globalThis.requestAnimationFrame;
    const neverReady = new Promise<FontFaceSet>(() => {});
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { fonts: { ready: neverReady } }
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      value: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0)
    });

    try {
      const mutex = new ExportTransactionMutex();
      const snapshot = createExportSnapshot(defaultState, 1, 4);
      const node = { dataset: { exportSnapshotId: snapshot.id } } as unknown as HTMLElement;
      const result = await runExportTransaction({
        mutex,
        snapshot,
        mountSnapshot: (_snapshot, signal) => waitForExportSnapshotNode(() => node, snapshot.id, signal, 1000),
        validateSnapshot: () => null,
        captureSnapshot: async () => assert.fail("font timeout must prevent capture"),
        unmountSnapshot: () => {},
        timeoutMs: 20
      });
      assert.equal(result.ok, false);
      assert.equal(result.ok ? null : result.kind, "error", "fonts.ready must share the transaction deadline");
    } finally {
      Object.defineProperty(globalThis, "document", { configurable: true, value: previousDocument });
      Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: previousAnimationFrame });
    }
  }

  function deferredRender() {
    let resolve!: (value: { dataUrl: string; width: number; height: number }) => void;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolvePromise) => { startedResolve = resolvePromise; });
    const promise = new Promise<{ dataUrl: string; width: number; height: number }>((resolvePromise) => {
      resolve = resolvePromise;
    });
    return {
      renderNode: async () => {
        startedResolve();
        return promise;
      },
      started,
      resolve
    };
  }

  async function exportImageAbortGuardTest() {
    const render = deferredRender();
    const commits: Array<{ dataUrl: string; fileName: string }> = [];
    const dependencies: ExportImageDependencies = {
      renderNode: render.renderNode,
      commitDownload: (dataUrl, fileName) => { commits.push({ dataUrl, fileName }); }
    };
    const controller = new AbortController();
    const exporting = exportNodeAsPng(
      {} as HTMLElement,
      "cancelled.png",
      1200,
      1800,
      2,
      controller.signal,
      dependencies
    );
    await render.started;
    controller.abort(new Error("cancelled during render"));
    render.resolve({ dataUrl: "data:image/png;base64,LATE", width: 2400, height: 3600 });
    await assert.rejects(exporting, /cancelled during render/);
    assert.equal(commits.length, 0, "an aborted production export must never reach link.click/commit");

    let normalRenderCount = 0;
    await exportNodeAsPng(
      {} as HTMLElement,
      "normal.png",
      640,
      960,
      1,
      undefined,
      {
        renderNode: async (_node, format, options) => {
          normalRenderCount += 1;
          assert.equal(format, "png");
          assert.equal(options.width, 640);
          assert.equal(options.height, 960);
          return { dataUrl: "data:image/png;base64,OK", width: 640, height: 960 };
        },
        commitDownload: (dataUrl, fileName) => { commits.push({ dataUrl, fileName }); }
      }
    );
    assert.equal(normalRenderCount, 1);
    assert.deepEqual(commits, [{ dataUrl: "data:image/png;base64,OK", fileName: "normal.png" }]);

    const clipboardCommits: string[] = [];
    const clipboardDependencies: CopyImageDependencies = {
      renderNode: async (_node, format, options) => {
        assert.equal(format, "png", "clipboard capture always renders the interoperable PNG format");
        assert.equal(options.pixelRatio, 1.4, "clipboard capture keeps the selected export quality");
        return { dataUrl: "data:image/png;base64,CLIPBOARD", width: 896, height: 1344 };
      },
      commitClipboard: (dataUrl) => { clipboardCommits.push(dataUrl); }
    };
    await copyNodeAsPng(
      {} as HTMLElement,
      640,
      960,
      1.4,
      undefined,
      clipboardDependencies
    );
    assert.deepEqual(clipboardCommits, ["data:image/png;base64,CLIPBOARD"]);

    const lateClipboardRender = deferredRender();
    const lateClipboardController = new AbortController();
    const lateClipboardCopy = copyNodeAsPng(
      {} as HTMLElement,
      640,
      960,
      1,
      lateClipboardController.signal,
      {
        renderNode: lateClipboardRender.renderNode,
        commitClipboard: (dataUrl) => { clipboardCommits.push(dataUrl); }
      }
    );
    await lateClipboardRender.started;
    lateClipboardController.abort(new Error("cancelled before clipboard commit"));
    lateClipboardRender.resolve({ dataUrl: "data:image/png;base64,LATE", width: 640, height: 960 });
    await assert.rejects(lateClipboardCopy, /cancelled before clipboard commit/);
    assert.deepEqual(
      clipboardCommits,
      ["data:image/png;base64,CLIPBOARD"],
      "a cancelled render must never replace the clipboard"
    );

    await exportNodeAsImage(
      {} as HTMLElement,
      "normal.webp",
      "webp",
      640,
      960,
      1.4,
      undefined,
      {
        renderNode: async (_node, format, options) => {
          assert.equal(format, "webp");
          assert.equal(options.pixelRatio, 1.4);
          return { dataUrl: "data:image/webp;base64,OK", width: 896, height: 1344 };
        },
        commitDownload: (dataUrl, fileName) => { commits.push({ dataUrl, fileName }); }
      }
    );
    assert.deepEqual(commits[1], { dataUrl: "data:image/webp;base64,OK", fileName: "normal.webp" });

    await exportNodeAsImage(
      {} as HTMLElement,
      "normal.jpg",
      "jpg",
      640,
      960,
      2,
      undefined,
      {
        renderNode: async (_node, format) => {
          assert.equal(format, "jpg");
          return { dataUrl: "data:image/jpeg;base64,OK", width: 1280, height: 1920 };
        },
        commitDownload: (dataUrl, fileName) => { commits.push({ dataUrl, fileName }); }
      }
    );
    assert.deepEqual(commits[2], { dataUrl: "data:image/jpeg;base64,OK", fileName: "normal.jpg" });

    const blobImageNode = {
      querySelectorAll: () => [{ currentSrc: "blob:https://example.test/local-cover", src: "blob:https://example.test/local-cover" }]
    } as unknown as HTMLElement;
    await exportNodeAsPng(
      blobImageNode,
      "local-cover.png",
      640,
      960,
      1,
      undefined,
      {
        renderNode: async (_node, _format, options) => {
          assert.equal(options.cacheBust, false, "blob artwork must retain its exact local URL");
          return { dataUrl: "data:image/png;base64,LOCAL", width: 640, height: 960 };
        },
        commitDownload: (dataUrl, fileName) => { commits.push({ dataUrl, fileName }); }
      }
    );
    assert.deepEqual(commits[3], { dataUrl: "data:image/png;base64,LOCAL", fileName: "local-cover.png" });

    await assert.rejects(
      exportNodeAsImage(
        {} as HTMLElement,
        "mismatch.jpg",
        "jpg",
        640,
        960,
        1,
        undefined,
        {
          renderNode: async () => ({ dataUrl: "data:image/png;base64,WRONG", width: 640, height: 960 }),
          commitDownload: () => assert.fail("a MIME mismatch must not commit a download")
        }
      ),
      /does not match the requested JPG format/
    );

    for (const collision of [
      { format: "png" as const, mimeType: "image/png-fake" },
      { format: "webp" as const, mimeType: "image/webp-fake" },
      { format: "jpg" as const, mimeType: "image/jpeg-fake" }
    ]) {
      await assert.rejects(
        exportNodeAsImage(
          {} as HTMLElement,
          `prefix-collision.${collision.format}`,
          collision.format,
          640,
          960,
          1,
          undefined,
          {
            renderNode: async () => ({
              dataUrl: `data:${collision.mimeType};base64,WRONG`,
              width: 640,
              height: 960
            }),
            commitDownload: () => assert.fail("a MIME prefix collision must not commit a download")
          }
        ),
        new RegExp(`does not match the requested ${collision.format.toUpperCase()} format`)
      );
    }

    assert.deepEqual(getExpectedExportRasterSize(1387, 9399, 1.4), { width: 1941, height: 13158 });
    assert.equal(getClipboardRasterSizeIssue(1440, 6400, 2), null);
    assert.deepEqual(getClipboardRasterSizeIssue(7000, 7000, 1), {
      expected: { width: 7000, height: 7000 },
      dimensionLimit: EXPORT_CANVAS_DIMENSION_LIMIT,
      pixelLimit: CLIPBOARD_IMAGE_PIXEL_LIMIT,
      reason: "area"
    });
    assert.equal(getExportRasterSizeIssue(1387, 8191, 2), null);
    assert.equal(getExportRasterSizeIssue(1387, 8192, 2), null);
    assert.notEqual(getExportRasterSizeIssue(1387, 8192, Number.NaN), null);
    for (const [width, height, pixelRatio] of [
      [-640, -960, -1],
      [0, 960, 1],
      [640, 0, 1],
      [640, 960, 0],
      [Number.NaN, 960, 1],
      [640, Number.POSITIVE_INFINITY, 1],
      [640, 960, Number.NEGATIVE_INFINITY]
    ]) {
      assert.notEqual(
        getExportRasterSizeIssue(width, height, pixelRatio),
        null,
        `invalid raster inputs must be rejected: ${width} x ${height} @ ${pixelRatio}`
      );
    }
    assert.deepEqual(getExportRasterSizeIssue(1387, 8193, 2), {
      expected: { width: 2774, height: 16386 },
      limit: EXPORT_CANVAS_DIMENSION_LIMIT
    });

    await assert.rejects(
      exportNodeAsPng(
        {} as HTMLElement,
        "too-tall.png",
        1387,
        8193,
        2,
        undefined,
        {
          renderNode: async () => assert.fail("an oversized export must fail before rendering"),
          commitDownload: () => assert.fail("an oversized export must not commit a download")
        }
      ),
      ExportRasterSizeLimitError
    );

    let boundaryClipboardCommits = 0;
    await copyNodeAsPng(
      {} as HTMLElement,
      1440,
      6400,
      2,
      undefined,
      {
        renderNode: async () => ({
          dataUrl: "data:image/png;base64,CONTROLLED_BOUNDARY_FIXTURE",
          width: 2880,
          height: 12800
        }),
        commitClipboard: () => { boundaryClipboardCommits += 1; }
      }
    );
    assert.equal(boundaryClipboardCommits, 1, "the legal 2880 x 12800 clipboard path remains reachable");

    await assert.rejects(
      copyNodeAsPng(
        {} as HTMLElement,
        7000,
        7000,
        1,
        undefined,
        {
          renderNode: async () => assert.fail("an over-area clipboard image must fail before rendering"),
          commitClipboard: () => assert.fail("an over-area clipboard image must not commit")
        }
      ),
      ClipboardRasterSizeLimitError
    );

    await assert.rejects(
      exportNodeAsPng(
        {} as HTMLElement,
        "silently-scaled.png",
        1387,
        8192,
        2,
        undefined,
        {
          renderNode: async () => ({
            dataUrl: "data:image/png;base64,SCALED",
            width: 1387,
            height: 8192
          }),
          commitDownload: () => assert.fail("a silently scaled image must not commit a download")
        }
      ),
      ExportRasterSizeMismatchError
    );
  }

  async function transactionTimeoutBlocksLateExportCommitTest() {
    const mutex = new ExportTransactionMutex();
    const snapshot = createExportSnapshot(defaultState, 1, 5);
    const render = deferredRender();
    let commitCount = 0;
    const resultPromise = runExportTransaction({
      mutex,
      snapshot,
      mountSnapshot: async () => ({} as HTMLElement),
      validateSnapshot: () => null,
      captureSnapshot: (current, node, signal) => exportNodeAsPng(
        node,
        current.fileName,
        current.width,
        current.height,
        current.pixelRatio,
        signal,
        {
          renderNode: render.renderNode,
          commitDownload: () => { commitCount += 1; }
        }
      ),
      unmountSnapshot: () => undefined,
      timeoutMs: 20
    });
    await render.started;
    const result = await resultPromise;
    assert.equal(result.ok, false);
    assert.equal(result.ok ? null : result.kind, "error");
    render.resolve({ dataUrl: "data:image/png;base64,LATE", width: 2080, height: 2912 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(commitCount, 0, "a transaction timeout must block a late html-to-image result from downloading");
  }

  async function clipboardIpcErrorPropagationTest() {
    const testWindow = {
      lyricsCardDesktopBridge: {
        copyImageToClipboard: async () => false
      }
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: testWindow });
    try {
      assert.equal(getPngDataUrlEncodedByteLength("data:image/png;base64,AAAA"), 3);
      await assert.rejects(
        writePngDataUrlToClipboard("data:image/png;base64,AAAA"),
        ImageClipboardUnavailableError,
        "a stable false IPC result propagates as the renderer clipboard failure"
      );
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  }

  void (async () => {
    exportSnapshotProtectsBlobUrlTest();
    await concurrencyTest();
    await timeoutReleasesMutexTest();
    await postSettleRevalidationTest();
    await fontReadinessTimeoutTest();
    await exportImageAbortGuardTest();
    await clipboardIpcErrorPropagationTest();
    await transactionTimeoutBlocksLateExportCommitTest();
  })().then(() => {
    console.log("export snapshot and concurrency tests passed");
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
});

test("image-output-controller", async () => {
  async function main() {
    for (const platform of ["desktop"] as const) {
      const mutex = new ExportTransactionMutex();
      let mounted: ExportSnapshot | undefined;
      let captures = 0;
      let leases = 0;
      let loads = 0;
      let block: string | null = null;
      const messages: string[] = [];
      const state = structuredClone(defaultState);
      const options: Parameters<typeof runImageOutputController>[0] = {
        action: "export", state, pixelRatio: 1, revision: 7, format: "webp", mutex,
        blockingMessage: () => block,
        validate: () => null,
        mount: async (snapshot) => { mounted = snapshot; leases++; return {} as HTMLElement; },
        unmount: () => { leases--; },
        loadCapture: async () => {
          loads++;
          return {
            copyNodeAsPng: async () => { captures++; },
            exportNodeAsImage: async (_node, _file, format) => { assert.equal(format, "webp"); captures++; }
          };
        },
        notify: (message) => { messages.push(message); },
        messages: { tooLarge: "size", busy: "busy", failed: "failed", success: "done" }
      };
      block = "blocked";
      await runImageOutputController(options);
      assert.equal(loads, 0);
      assert.deepEqual(messages.splice(0), ["blocked"]);
      block = null;
      const pending = runImageOutputController(options);
      state.song.title = "edited during output";
      await runImageOutputController(options);
      await pending;
      assert.notEqual(mounted?.song.title, state.song.title, `${platform} captures the immutable snapshot`);
      assert.equal(captures, 1);
      assert.equal(leases, 0);
      assert.deepEqual(messages.splice(0), ["busy", "done"]);
      await runImageOutputController({ ...options, action: "copy" });
      assert.equal(mounted?.format, "png");
      assert.equal(captures, 2);
      messages.length = 0;
      await runImageOutputController({ ...options, validate: () => "late-block" });
      assert.deepEqual(messages.splice(0), ["late-block"]);
      assert.equal(leases, 0);
      await runImageOutputController({ ...options, mount: async () => { leases++; throw new Error("mount failure"); } });
      assert.equal(leases, 0);
      assert.deepEqual(messages.splice(0), ["failed"]);
      let aborted: AbortSignal | undefined;
      await runImageOutputController({ ...options, timeoutMs: 5,
        mount: async (_snapshot, signal) => { leases++; aborted = signal; return new Promise(() => {}); }
      });
      assert.equal(aborted?.aborted, true);
      assert.equal(leases, 0);
      assert.deepEqual(messages.splice(0), ["failed"]);
      const release = mutex.tryAcquire();
      assert.ok(release, "timeout always releases the mutex");
      release();
      messages.length = 0;
      await runImageOutputController({ ...options, unmount: () => { leases--; throw new Error("cleanup failure"); } });
      assert.deepEqual(messages, ["failed"]);
      const cleanupRelease = mutex.tryAcquire();
      assert.ok(cleanupRelease, "even a failing cleanup releases the mutex");
      cleanupRelease();
      const failures: ImageOutputFailure[] = [];
      const untouched = structuredClone(state);
      messages.length = 0;
      const retryable = { ...options, onFailure: (failure: ImageOutputFailure) => failures.push(failure) };
      await runImageOutputController({ ...retryable, loadCapture: async () => { throw new Error("controlled disk/capture failure"); } });
      assert.deepEqual(failures.splice(0), [{ action: "export", reason: "failed", message: "failed" }]);
      assert.deepEqual(messages, [], "persistent feedback replaces the transient error toast");
      assert.deepEqual(state, untouched, "failure never alters the authored document");
      const beforeRetry = captures;
      await runImageOutputController(retryable);
      assert.equal(captures, beforeRetry + 1, "a retry uses a fresh transaction after failure cleanup");
      assert.equal(leases, 0);
      await runImageOutputController({ ...retryable, action: "copy", loadCapture: async () => ({
        exportNodeAsImage: async () => undefined,
        copyNodeAsPng: async () => { throw new Error("controlled clipboard failure"); }
      }) });
      assert.deepEqual(failures.splice(0), [{ action: "copy", reason: "failed", message: "failed" }]);
      await runImageOutputController({ ...retryable, timeoutMs: 5, messages: { ...options.messages, timeout: "timeout" },
        mount: async () => { leases++; return new Promise(() => {}); }
      });
      assert.deepEqual(failures, [{ action: "export", reason: "timeout", message: "timeout" }]);
      assert.equal(leases, 0);
    }
    console.log("Shared image output controller contracts passed for both adapters.");
  }

  await main();
});

test("export-card-readiness", async () => {
  type FakeElement = HTMLElement & {
    childrenBySelector: Map<string, HTMLElement | null>;
  };

  function createElement(
    geometry: Partial<Pick<HTMLElement, "offsetWidth" | "offsetHeight" | "clientWidth" | "clientHeight" | "scrollWidth" | "scrollHeight">> = {},
    childrenBySelector = new Map<string, HTMLElement | null>()
  ) {
    return {
      offsetWidth: geometry.offsetWidth ?? 0,
      offsetHeight: geometry.offsetHeight ?? 0,
      clientWidth: geometry.clientWidth ?? geometry.offsetWidth ?? 0,
      clientHeight: geometry.clientHeight ?? geometry.offsetHeight ?? 0,
      scrollWidth: geometry.scrollWidth ?? geometry.clientWidth ?? geometry.offsetWidth ?? 0,
      scrollHeight: geometry.scrollHeight ?? geometry.clientHeight ?? geometry.offsetHeight ?? 0,
      childrenBySelector,
      matches: (selector: string) => selector === "[data-export-card]",
      querySelector: (selector: string) => childrenBySelector.get(selector) ?? null
    } as unknown as FakeElement;
  }

  function fixedState(overrides: Partial<AppState> = {}): AppState {
    const state: AppState = {
      ...defaultState,
      ...overrides,
      song: { ...defaultState.song, ...overrides.song },
      style: {
        ...defaultState.style,
        autoWidth: false,
        autoHeight: false,
        ...overrides.style
      }
    };
    return withLyricPlainText(
      state,
      overrides.lyrics ?? state.lyrics,
      overrides.translationText ?? overrides.style?.translationText ?? state.translationText,
      overrides.translationEnabled ?? overrides.style?.translationEnabled ?? state.translationEnabled
    );
  }

  function createFixedCard(state: AppState, overflow = 0) {
    const size = getCardSize(state.style);
    const lyrics = createElement({
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 500,
      scrollHeight: 500 + overflow
    });
    const viewport = createElement({
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 500,
      scrollHeight: 500
    });
    return createElement(
      { offsetWidth: size.width, offsetHeight: size.height },
      new Map([
        ["[data-card-lyrics]", lyrics],
        ["[data-card-lyrics-viewport]", viewport]
      ])
    );
  }

  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let fontStatus: FontFaceSetLoadStatus = "loaded";

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      fonts: {
        get status() {
          return fontStatus;
        }
      }
    }
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      getComputedStyle: () => ({
        paddingTop: "0px",
        paddingBottom: "0px"
      })
    }
  });

  try {
    const readyState = fixedState({ lyrics: "one\ntwo" });
    const readyCard = createFixedCard(readyState);
    assert.equal(getLiveExportCardValidation(readyState, readyCard).blockingReason, null);

    fontStatus = "loading";
    assert.equal(
      getLiveExportCardValidation(readyState, readyCard).blockingReason,
      "fonts-loading",
      "font readiness remains a distinct export gate"
    );
    fontStatus = "loaded";

    const expectedSize = getCardSize(readyState.style);
    const onePixelRoundingCard = createFixedCard(readyState);
    Object.defineProperty(onePixelRoundingCard, "offsetWidth", { value: expectedSize.width + 1 });
    assert.equal(
      getLiveExportCardValidation(readyState, onePixelRoundingCard).blockingReason,
      null,
      "one physical pixel of card-size rounding remains stable"
    );
    const wrongSizeCard = createFixedCard(readyState);
    Object.defineProperty(wrongSizeCard, "offsetWidth", { value: expectedSize.width + 2 });
    assert.equal(getLiveExportCardValidation(readyState, wrongSizeCard).blockingReason, "card-measuring");
    assert.equal(getLiveExportCardValidation(readyState, readyCard, false).blockingReason, "card-measuring");

    assert.equal(
      getLiveExportCardValidation(
        readyState,
        createFixedCard(readyState, EXPORT_CARD_OVERFLOW_TOLERANCE)
      ).blockingReason,
      null,
      "fractional-layout overflow inside the shared tolerance remains exportable"
    );
    assert.equal(
      getLiveExportCardValidation(
        readyState,
        createFixedCard(readyState, EXPORT_CARD_OVERFLOW_TOLERANCE + 1)
      ).blockingReason,
      "content-overflow"
    );

    const overLimit = fixedState({
      lyrics: Array.from({ length: 37 }, (_, index) => `line ${index + 1}`).join("\n")
    });
    const metadataOverflowCard = createFixedCard(readyState);
    metadataOverflowCard.childrenBySelector.set("[data-instrumental-song-info]", createElement({
      clientWidth: 952, clientHeight: 200, scrollWidth: 952, scrollHeight: 240
    }));
    assert.equal(getLiveExportCardValidation(readyState, metadataOverflowCard).blockingReason,
      "content-overflow", "oversized instrumental metadata is blocked instead of overlapping credits");
    fontStatus = "loading";
    assert.equal(
      getLiveExportCardValidation(overLimit, null, false).blockingReason,
      "lyrics-limit",
      "document policy keeps precedence over every physical readiness gate"
    );
    fontStatus = "loaded";
    assert.equal(getLiveExportCardValidation(readyState, null).blockingReason, "card-unavailable");

    const coverSourceUrl = "https://example.test/irregular-cover.png";
    const artworkPendingState = fixedState({
      lyrics: "artwork readiness",
      song: {
        ...defaultState.song,
        coverUrl: coverSourceUrl,
        proxiedCoverUrl: coverSourceUrl
      }
    });
    assert.equal(
      getLiveExportCardValidation(artworkPendingState, createFixedCard(artworkPendingState)).blockingReason,
      "card-measuring",
      "a visible cover waits for natural dimensions before export"
    );
    const artworkReadyState = {
      ...artworkPendingState,
      coverArtwork: {
        sourceUrl: coverSourceUrl,
        naturalWidth: 1200,
        naturalHeight: 802,
        aspectRatio: 1200 / 802,
        hasTransparency: false,
        status: "ready" as const
      }
    };
    assert.equal(
      getLiveExportCardValidation(artworkReadyState, createFixedCard(artworkReadyState)).blockingReason,
      null,
      "matching artwork dimensions release the export gate"
    );
    const extensionCard = createFixedCard(artworkReadyState);
    extensionCard.childrenBySelector.set('[data-cover-extension-state="pending"]', createElement());
    assert.equal(getLiveExportCardValidation(artworkReadyState, extensionCard).blockingReason,
      "card-measuring", "decoded source pixels do not release an unfinished cover extension");
    extensionCard.childrenBySelector.delete('[data-cover-extension-state="pending"]');
    assert.equal(getLiveExportCardValidation(artworkReadyState, extensionCard).blockingReason,
      null, "a settled extension releases export without another style change");
    assert.equal(
      getLiveExportCardValidation(
        { ...artworkReadyState, song: { ...artworkReadyState.song, proxiedCoverUrl: "https://example.test/new.png" } },
        createFixedCard(artworkReadyState)
      ).blockingReason,
      "card-measuring",
      "stale dimensions cannot resize or release a replacement cover"
    );

    const autoHeightState = fixedState({
      lyrics: "auto height",
      song: { ...defaultState.song, title: "", artist: "", album: "" },
      style: {
        ...defaultState.style,
        autoWidth: false,
        autoHeight: true,
        showCover: false,
        showSongInfo: false,
        showGeneratedWatermark: false,
        showSharedBy: false
      }
    });
    const autoSize = getCardSize(autoHeightState.style);
    const layout = getPortraitLayout(autoSize, autoHeightState.style, autoHeightState.song);
    const autoLyrics = createElement({
      clientWidth: 500,
      clientHeight: layout.safeRect.height,
      scrollWidth: 500,
      scrollHeight: layout.safeRect.height
    });
    const autoViewport = createElement({
      clientWidth: 500,
      clientHeight: layout.safeRect.height,
      scrollWidth: 500,
      scrollHeight: layout.safeRect.height
    });
    const autoContent = createElement();
    const autoFooter = createElement({ scrollHeight: 0 });
    const autoCard = createElement(
      { offsetWidth: autoSize.width, offsetHeight: autoSize.height },
      new Map([
        ["[data-card-content]", autoContent],
        ["[data-card-header]", null],
        ["[data-card-lyrics]", autoLyrics],
        ["[data-card-lyrics-viewport]", autoViewport],
        ["[data-card-footer]", autoFooter]
      ])
    );
    assert.equal(measureAutoCanvasHeight(autoHeightState, autoCard), autoSize.height);
    assert.equal(getLiveExportCardValidation(autoHeightState, autoCard).blockingReason, null);

    Object.defineProperty(autoLyrics, "scrollHeight", {
      configurable: true,
      value: layout.safeRect.height + AUTO_HEIGHT_SETTLE_TOLERANCE + 1
    });
    assert.equal(
      getLiveExportCardValidation(autoHeightState, autoCard).blockingReason,
      "card-measuring",
      "auto-height must settle against the measured DOM before export becomes available"
    );

    const translatedState = fixedState({
      lyrics: Array.from({ length: 18 }, (_, index) => `original ${index + 1}`).join("\n"),
      translationText: Array.from({ length: 19 }, (_, index) => `translation ${index + 1}`).join("\n"),
      translationEnabled: true,
      style: {
        ...defaultState.style,
        autoWidth: false,
        autoHeight: false,
        translationEnabled: true,
        translationText: Array.from({ length: 19 }, (_, index) => `translation ${index + 1}`).join("\n")
      }
    });
    const translatedValidation = getLiveExportCardValidation(
      translatedState,
      createFixedCard(translatedState)
    );
    assert.equal(translatedValidation.lineStatus.totalLineCount, 37);
    assert.equal(translatedValidation.blockingReason, "lyrics-limit");
  } finally {
    Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }

  {
    const base = fixedState({ lyrics: "signature baseline" });
    const signature = createExportCardMeasurementSignature(base, true);
    assert.equal(
      createExportCardMeasurementSignature({ ...base, url: "https://unrelated.example", paletteWarning: "notice" }, true),
      signature,
      "unrendered AppState fields do not invalidate export-card measurements"
    );

    const renderedChanges: Array<[string, AppState]> = [
      ["lyrics", withLyricSource(base, "changed lyrics")],
      ["translation", withLyricPlainText(base, base.lyrics, "translated", true)],
      ["song title", { ...base, song: { ...base.song, title: "Changed title" } }],
      ["song artist", { ...base, song: { ...base.song, artist: "Changed artist" } }],
      ["song album", { ...base, song: { ...base.song, album: "Changed album" } }],
      ["cover", { ...base, song: { ...base.song, coverUrl: "blob:changed-cover" } }],
      ["cover analysis", {
        ...base,
        coverArtwork: {
          sourceUrl: "blob:cover",
          naturalWidth: 879,
          naturalHeight: 1200,
          aspectRatio: 879 / 1200,
          hasTransparency: true,
          status: "ready"
        }
      }],
      ["font", { ...base, style: { ...base.style, font: "serif-heavy" } }],
      ["gradient layout seed", { ...base, style: { ...base.style, gradientLayoutSeed: 17 } }],
      ["custom font", {
        ...base,
        style: { ...base.style, customFontEnabled: true, customFontFamily: "Fixture Font" }
      }],
      ["font size", { ...base, style: { ...base.style, lyricFontSize: base.style.lyricFontSize + 2 } }],
      ["line height", { ...base, style: { ...base.style, lineHeight: base.style.lineHeight + 0.05 } }],
      ["canvas width", { ...base, style: { ...base.style, width: base.style.width + 20 } }],
      ["canvas height", { ...base, style: { ...base.style, height: base.style.height + 20 } }],
      ["automatic width", { ...base, style: { ...base.style, autoWidth: !base.style.autoWidth } }],
      ["automatic height", { ...base, style: { ...base.style, autoHeight: !base.style.autoHeight } }],
      ["locale", { ...base, locale: "en" }]
    ];
    for (const [label, changedState] of renderedChanges) {
      assert.notEqual(
        createExportCardMeasurementSignature(changedState, true),
        signature,
        `${label} invalidates DOM readiness`
      );
    }
    assert.notEqual(
      createExportCardMeasurementSignature(base, false),
      signature,
      "auto-width pending invalidates DOM readiness even before the card DOM changes"
    );
    assert.notEqual(
      autoCanvasHeightMeasurementSignature(base),
      autoCanvasHeightMeasurementSignature({
        ...base,
        style: { ...base.style, lineHeight: base.style.lineHeight + 0.05 }
      }),
      "auto-height writes carry a semantic stale-measurement guard"
    );
  }

  {
    const stale = {
      ...INITIAL_EXPORT_CARD_READINESS,
      lineStatus: getLiveExportCardValidation(fixedState(), null).lineStatus
    };
    const ready = {
      ...stale,
      isReady: true,
      blockingReason: null,
      isCardMounted: true,
      areFontsReady: true,
      isCardSizeStable: true,
      isArtworkReady: true,
      isAutoWidthStable: true,
      isAutoHeightStable: true
    };
    const store = new ExportCardReadinessStore(stale);
    let publications = 0;
    store.subscribe(() => { publications += 1; });
    assert.equal(store.prepareInput("document-a", stale), true);
    assert.equal(store.prepareInput("document-a", stale), false, "same semantic input is not invalidated twice");
    assert.equal(store.publish("document-a", ready), true);
    assert.equal(publications, 1);
    assert.equal(store.publish("document-a", { ...ready }), false, "equal readiness does not publish");
    assert.equal(publications, 1);
    assert.equal(store.prepareInput("document-b", stale), true);
    assert.equal(publications, 1, "input invalidation rides the parent render without notifying it again");
    assert.equal(store.publish("document-a", ready), false, "superseded measurements cannot publish");
    assert.equal(store.publish("document-b", ready), true);
    assert.equal(publications, 2);
    store.dispose();
  }

  class FakeObservedNode {
    readonly childrenBySelector = new Map<string, FakeObservedNode | null>();
    readonly listeners = new Map<string, Set<EventListener>>();

    constructor(private readonly exportCard = false) {}

    matches(selector: string) {
      return this.exportCard && selector === "[data-export-card]";
    }

    querySelector<T extends Element = Element>(selector: string): T | null {
      return (this.childrenBySelector.get(selector) ?? null) as unknown as T | null;
    }

    addEventListener(type: string, listener: EventListener) {
      const listeners = this.listeners.get(type) ?? new Set<EventListener>();
      listeners.add(listener);
      this.listeners.set(type, listeners);
    }

    removeEventListener(type: string, listener: EventListener) {
      this.listeners.get(type)?.delete(listener);
    }

    dispatch(type: string) {
      for (const listener of this.listeners.get(type) ?? []) listener(new Event(type));
    }
  }

  function createObservedTree() {
    const container = new FakeObservedNode();
    const root = new FakeObservedNode(true);
    container.childrenBySelector.set("[data-export-card]", root);
    for (const selector of [
      "[data-card-content]",
      "[data-card-header]",
      "[data-card-lyrics-viewport]",
      "[data-card-lyrics]",
      "[data-card-footer]"
    ]) {
      root.childrenBySelector.set(selector, new FakeObservedNode());
    }
    return { container, root };
  }

  function deferredPromise() {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
  }

  class FakeFontSet implements ExportCardFontSetLike {
    ready: Promise<unknown>;
    readonly listeners = new Map<string, Set<EventListener>>();

    constructor(ready: Promise<unknown>) {
      this.ready = ready;
    }

    addEventListener(type: "loading" | "loadingdone" | "loadingerror", listener: EventListener) {
      const listeners = this.listeners.get(type) ?? new Set<EventListener>();
      listeners.add(listener);
      this.listeners.set(type, listeners);
    }

    removeEventListener(type: "loading" | "loadingdone" | "loadingerror", listener: EventListener) {
      this.listeners.get(type)?.delete(listener);
    }

    dispatch(type: "loading" | "loadingdone" | "loadingerror") {
      for (const listener of this.listeners.get(type) ?? []) listener(new Event(type));
    }
  }

  async function coordinatorLifecycleTest() {
    const firstTree = createObservedTree();
    const secondTree = createObservedTree();
    let currentContainer = firstTree.container as unknown as HTMLElement;
    const resizeObservers: Array<{
      callback: ResizeObserverCallback;
      observed: Set<Element>;
      unobserved: Element[];
      disconnects: number;
    }> = [];
    const mutationObservers: Array<{
      callback: MutationCallback;
      observed: Array<{ target: Node; options: MutationObserverInit }>;
      disconnects: number;
    }> = [];
    const frames = new Map<number, FrameRequestCallback>();
    const cancelledFrames: number[] = [];
    let nextFrame = 1;
    const pendingFonts = deferredPromise();
    const fonts = new FakeFontSet(pendingFonts.promise);
    const environment: ExportCardCoordinatorEnvironment = {
      createResizeObserver: (callback) => {
        const record = { callback, observed: new Set<Element>(), unobserved: [] as Element[], disconnects: 0 };
        resizeObservers.push(record);
        return {
          observe: (target) => record.observed.add(target),
          unobserve: (target) => {
            record.observed.delete(target);
            record.unobserved.push(target);
          },
          disconnect: () => {
            record.observed.clear();
            record.disconnects += 1;
          }
        };
      },
      createMutationObserver: (callback) => {
        const record = {
          callback,
          observed: [] as Array<{ target: Node; options: MutationObserverInit }>,
          disconnects: 0
        };
        mutationObservers.push(record);
        return {
          observe: (target, options) => record.observed.push({ target, options: options ?? {} }),
          disconnect: () => { record.disconnects += 1; }
        };
      },
      requestFrame: (callback) => {
        const frame = nextFrame;
        nextFrame += 1;
        frames.set(frame, callback);
        return frame;
      },
      cancelFrame: (frame) => {
        cancelledFrames.push(frame);
        frames.delete(frame);
      },
      getFontSet: () => fonts
    };
    let evaluations = 0;
    const evaluatedContainers: Array<HTMLElement | null> = [];
    const coordinator = new ExportCardDomCoordinator({
      getContainer: () => currentContainer,
      evaluate: (container) => {
        evaluations += 1;
        evaluatedContainers.push(container);
      },
      environment
    });
    const flushFrame = () => {
      const entry = [...frames.entries()][0];
      assert.ok(entry, "a coordinated animation frame is pending");
      frames.delete(entry[0]);
      entry[1](performance.now());
    };

    coordinator.start();
    assert.equal(resizeObservers.length, 1, "one ResizeObserver owns the export tree");
    assert.equal(mutationObservers.length, 1, "one MutationObserver owns the export tree");
    assert.equal(resizeObservers[0].observed.size, 6, "root and five geometry nodes share one observer");
    assert.deepEqual(
      mutationObservers[0].observed[0].options,
      {
        attributes: true,
        attributeFilter: ["class", "style", "data-cover-extension-state"],
        childList: true,
        characterData: true,
        subtree: true
      },
      "content, fitting styles, and asynchronous cover extension completion retain observation"
    );
    assert.equal(frames.size, 1);
    coordinator.requestEvaluation();
    coordinator.requestEvaluation();
    coordinator.requestEvaluation();
    assert.equal(frames.size, 1, "rapid consecutive input coalesces into one evaluation frame");
    flushFrame();
    assert.equal(evaluations, 1);

    resizeObservers[0].callback([], {} as ResizeObserver);
    resizeObservers[0].callback([], {} as ResizeObserver);
    assert.equal(frames.size, 1, "repeated resize notifications share the pending frame");
    flushFrame();
    assert.equal(evaluations, 2);

    firstTree.container.childrenBySelector.set("[data-export-card]", secondTree.root);
    mutationObservers[0].callback([], {} as MutationObserver);
    assert.equal(resizeObservers[0].unobserved.length, 6, "replaced export nodes are unobserved");
    assert.equal(resizeObservers[0].observed.size, 6, "replacement nodes are observed without a new observer");
    flushFrame();
    assert.equal(evaluations, 3);

    firstTree.container.dispatch("load");
    firstTree.container.dispatch("error");
    assert.equal(frames.size, 1, "cover load and failure settle through the shared scheduler");
    flushFrame();
    assert.equal(evaluations, 4);

    const nextFontCycle = deferredPromise();
    fonts.ready = nextFontCycle.promise;
    fonts.dispatch("loading");
    fonts.dispatch("loadingdone");
    assert.equal(frames.size, 1, "font pending/done events coalesce");
    flushFrame();
    nextFontCycle.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(frames.size, 1, "the current FontFaceSet.ready cycle schedules a settle check");
    flushFrame();

    currentContainer = secondTree.container as unknown as HTMLElement;
    coordinator.requestEvaluation();
    assert.equal(firstTree.container.listeners.get("load")?.size ?? 0, 0, "old container load listener is removed");
    assert.equal(secondTree.container.listeners.get("load")?.size ?? 0, 1, "replacement container is tracked");
    assert.equal(resizeObservers.length, 1, "container replacement still reuses the single ResizeObserver");
    flushFrame();
    assert.equal(evaluatedContainers.at(-1), currentContainer);

    coordinator.requestEvaluation();
    assert.equal(frames.size, 1);
    const evaluationsBeforeStop = evaluations;
    const cancellationsBeforeStop = cancelledFrames.length;
    coordinator.stop();
    assert.equal(frames.size, 0);
    assert.equal(
      cancelledFrames.length,
      cancellationsBeforeStop + 1,
      "unmount cancels the pending coordinated frame"
    );
    assert.equal(secondTree.container.listeners.get("load")?.size ?? 0, 0);
    resizeObservers[0].callback([], {} as ResizeObserver);
    mutationObservers[0].callback([], {} as MutationObserver);
    fonts.dispatch("loadingdone");
    assert.equal(frames.size, 0, "late observer/font notifications cannot revive an unmounted coordinator");
    assert.equal(evaluations, evaluationsBeforeStop);

    // Strict Mode's setup-cleanup-setup sequence owns fresh observers while the
    // stopped instance remains inert.
    const strictCoordinator = new ExportCardDomCoordinator({
      getContainer: () => currentContainer,
      evaluate: () => { evaluations += 1; },
      environment
    });
    strictCoordinator.start();
    assert.equal(resizeObservers.length, 2);
    assert.equal(mutationObservers.length, 2);
    strictCoordinator.stop();
    assert.equal(resizeObservers[0].disconnects, 1);
    assert.equal(resizeObservers[1].disconnects, 1);
    assert.equal(mutationObservers[0].disconnects, 2, "replacement and final cleanup each disconnect once");
    assert.equal(mutationObservers[1].disconnects, 1);
  }

  void coordinatorLifecycleTest().then(
    () => console.log(JSON.stringify({ ok: true, exportCardReadinessTests: 56 }, null, 2)),
    (error) => {
      console.error(error);
      process.exitCode = 1;
    }
  );
});
