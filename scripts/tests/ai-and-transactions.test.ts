import test from "node:test";
import assert from "node:assert/strict";
import { defaultState } from "../../components/editor/editor-defaults";
import { canApplyLyricsCandidate, DocumentTransactionController, replaceSongDocument, requestDocumentImport, songDocumentIdentity, canonicalSongInfo } from "../../lib/editor/document-transactions";
import type { AppState, ParsedSongData, Locale } from "../../lib/types";
import { consumeOpenAICompatibleSSE } from "../../shared/ai-stream";
import { parseStructuredTranslation } from "../../lib/ai/structured-translation";
import { clearLyricContent } from "../../lib/clear-content";
import { AITranslationOrchestrator, type AITranslationRunOptions, type AITranslationStreamEvents } from "../../lib/editor/ai-translation-orchestrator";
import { EditorDocumentStateAdapter, type TranslationValue as DocumentTranslationValue } from "../../lib/editor/editor-document-state-adapter";
import { applyEditorStyleChange, isDocumentSemanticStyleChange } from "../../lib/editor/apply-style-change";
import { createLyricDocumentV2, reconcileLyricDocumentV2, serializeLyricDocumentTranslation } from "../../lib/lyrics-document";
import { streamAITranslation, AITranslationError, testAIConnection, getChatCompletionMessage, getProviderErrorMessage, readProviderResponseBody, type DesktopAIStreamEvent } from "../../lib/ai/client";
import type { LyricsCardDesktopApi } from "../../lib/desktop-api";
import { AI_ERROR_CODES, getAIErrorMessage, parseSerializedAIError } from "../../lib/ai/error-copy";
import { normalizeAIErrorMessage } from "../../components/editor/utils/normalizeAIErrorMessage";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { POST as testConnectionRoute } from "../../app/api/ai/test-connection/route";
import { AIProviderConnectionError, buildChatCompletionsRequestBody, buildConnectionTestRequestBody, getChatCompletionsUrl, INSECURE_BASE_URL_ERROR_CODE, INVALID_BASE_URL_ERROR_CODE, readProviderError, testAIProviderConnection, usesDeepSeekThinking } from "../../lib/ai/provider-request";
import { createLatestSaveController, type SaveSnapshot, type SaveState } from "../../lib/ai/ai-settings-save-controller";
import { readFileSync } from "node:fs";
import { rankLyricsCandidate, stripLrcTimestamps } from "../../lib/lyrics";
import { POST as parseLocalAudio } from "../../app/api/parse-local-audio/route";
import { buildNeteaseSongUrl, normalizeNeteaseDetail, normalizeNeteaseLyrics, normalizeNeteaseSearchSongs, searchNeteaseSongs } from "../../lib/music-search/netease";

test("document-transactions", async () => {
  const songA: ParsedSongData = {
    source: "netease",
    title: "Song A",
    artist: "Artist A",
    album: "Album A",
    explicit: true,
    coverUrl: "https://example.com/a.jpg",
    originalUrl: "https://music.example/a",
    finalUrl: "https://music.example/final-a",
    parseMethod: "fixture"
  };
  const songB: ParsedSongData = {
    source: "qq",
    title: "Song B",
    artist: "Artist B",
    originalUrl: "https://music.example/b"
  };

  // Later intents own the commit slot even when an earlier asynchronous import
  // resolves first.
  {
    const controller = new DocumentTransactionController();
    const a = controller.begin("link");
    const b = controller.begin("search");
    assert.equal(a.signal.aborted, true);
    assert.equal(controller.tryCommit(a), null, "A cannot commit after the later B intent");
    assert.equal(controller.tryCommit(b), 1, "B wins even when A completes later");
  }

  {
    // Synchronous document mutations invalidate pending imports immediately.
    const controller = new DocumentTransactionController();
    const pending = controller.begin("local-audio");
    assert.equal(controller.mutate(), 1, "clear/manual replacement advances the document revision");
    assert.equal(pending.signal.aborted, true);
    assert.equal(controller.tryCommit(pending), null);
  }

  {
    const controller = new DocumentTransactionController();
    const existing: AppState = {
      ...defaultState,
      song: { ...songA },
      lyrics: "original A",
      translationText: "translation A",
      translationEnabled: true,
      style: {
        ...defaultState.style,
        translationText: "translation A",
        translationEnabled: true
      }
    };
    let confirms = 0;
    const cancelled = requestDocumentImport(controller, existing, "search", () => {
      confirms += 1;
      return false;
    });
    assert.equal(cancelled, null);
    assert.equal(confirms, 1);
    assert.equal(controller.currentRevision, 0, "cancelled replacement leaves the document untouched");
  }

  {
    const existing: AppState = {
      ...defaultState,
      song: { ...songA, proxiedCoverUrl: "/api/image-proxy?a" },
      lyrics: "original A",
      translationText: "translation A",
      translationEnabled: true,
      style: {
        ...defaultState.style,
        translationText: "translation A",
        translationEnabled: true
      }
    };
    const replaced = replaceSongDocument(existing, songB, "original B");
    assert.equal(replaced.lyrics, "original B");
    assert.equal(replaced.translationText, "");
    assert.equal(replaced.translationEnabled, false);
    assert.equal(replaced.style.translationText, "");
    assert.equal(replaced.song.coverUrl, "");
    assert.equal(replaced.song.proxiedCoverUrl, "");
    assert.equal(replaced.song.explicit, false);
    assert.equal(replaced.song.finalUrl, "");
    assert.equal(replaced.song.parseMethod, "");

    const noLyrics = replaceSongDocument(existing, songB);
    assert.equal(noLyrics.lyrics, "", "a no-lyrics import cannot retain song A's original text");
    assert.equal(noLyrics.translationText, "", "a no-lyrics import cannot retain song A's translation");
  }

  {
    const controller = new DocumentTransactionController();
    const token = controller.begin("search");
    assert.equal(controller.tryCommit(token), 1);
    const current = replaceSongDocument(defaultState, songB, "original B");
    const identity = songDocumentIdentity(current.song);
    assert.equal(canApplyLyricsCandidate({ controller, revision: 1, expectedSongIdentity: identity, currentSong: current.song }), true);
    controller.mutate();
    assert.equal(canApplyLyricsCandidate({ controller, revision: 1, expectedSongIdentity: identity, currentSong: current.song }), false);
    assert.equal(canApplyLyricsCandidate({ controller, revision: 2, expectedSongIdentity: identity, currentSong: songA }), false);
  }

  console.log("document transaction race tests passed");
});

test("ai-translation-transactions", async () => {
  type TranslationValue = { text: string; enabled: boolean };
  type Phase = "connecting" | "streaming" | "idle";

  // The harness exposes provider events independently from promise settlement so
  // document mutations can be interleaved with realistic late stream activity.
  function deferredStream(onAbort?: () => void) {
    let events!: AITranslationStreamEvents<Phase>;
    let signal!: AbortSignal;
    let resolve!: (value: string) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<string>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return {
      run(nextSignal: AbortSignal, nextEvents: AITranslationStreamEvents<Phase>) {
        signal = nextSignal;
        events = nextEvents;
        nextSignal.addEventListener("abort", () => onAbort?.(), { once: true });
        // Deliberately ignore abort. Provider and desktop IPC cancellation may
        // settle late, which is the production race this test must cover.
        return promise;
      },
      emitPartial(value: string) {
        events.onDelta(value, value);
      },
      emitReasoning(value: string) {
        events.onReasoningDelta(value, value);
      },
      emitStatus(value: Phase) {
        events.onStatus(value);
      },
      resolve,
      reject,
      get signal() { return signal; }
    };
  }

  function createManualFrameScheduler() {
    let nextId = 0;
    const callbacks = new Map<number, () => void>();
    return {
      schedule(flush: () => void) {
        const id = ++nextId;
        callbacks.set(id, flush);
        return () => callbacks.delete(id);
      },
      flushFrame() {
        const pending = [...callbacks.values()];
        callbacks.clear();
        pending.forEach((flush) => flush());
      },
      get pendingCount() {
        return callbacks.size;
      }
    };
  }

  function createHarness() {
    const orchestrator = new AITranslationOrchestrator<TranslationValue, Phase>();
    let document = { revision: 0, songIdentity: "song-a" };
    let translation: TranslationValue = { text: "old A", enabled: true };
    const writes: string[] = [];
    const events = {
      starts: 0,
      successes: 0,
      failures: 0,
      cancellations: 0,
      invalidations: 0,
      settlements: 0,
      streaming: [] as string[],
      reasoning: [] as string[]
    };

    function options(stream: ReturnType<typeof deferredStream>): AITranslationRunOptions<TranslationValue, Phase> {
      return {
        ...document,
        previousTranslation: { ...translation },
        getCurrentDocument: () => ({ ...document }),
        applyPartial: (value, expectedRevision, expectedSongIdentity) => {
          if (document.revision !== expectedRevision || document.songIdentity !== expectedSongIdentity) return false;
          translation = { ...value };
          writes.push(value.text);
          return true;
        },
        commitTerminal: (value, expectedRevision, expectedSongIdentity) => {
          if (document.revision !== expectedRevision || document.songIdentity !== expectedSongIdentity) return false;
          translation = { ...value };
          writes.push(value.text);
          return true;
        },
        stream: stream.run,
        clean: (value) => value.trim(),
        toValue: (text) => ({ text, enabled: true }),
        createEmptyResponseError: () => new Error("empty"),
        onStart: () => { events.starts += 1; },
        onStatus: () => undefined,
        onReasoning: (value) => { events.reasoning.push(value); },
        onStreaming: (value) => { events.streaming.push(value); },
        onSuccess: () => { events.successes += 1; },
        onFailure: () => { events.failures += 1; },
        onCancelled: () => { events.cancellations += 1; },
        onInvalidated: () => { events.invalidations += 1; },
        onSettled: () => { events.settlements += 1; }
      };
    }

    return {
      orchestrator,
      options,
      events,
      writes,
      get document() { return document; },
      set document(value) { document = value; },
      get translation() { return translation; },
      set translation(value) { translation = value; }
    };
  }

  function createDeferredEditorHarness() {
    const controller = new DocumentTransactionController();
    const lyricDocument = createLyricDocumentV2("lyrics A", "old A");
    let state: AppState = {
      ...defaultState,
      url: "https://music.example/song-a",
      song: canonicalSongInfo({
        source: "netease",
        title: "Song A",
        artist: "Artist A",
        album: "Album A",
        originalUrl: "https://music.example/song-a"
      }),
      lyrics: "lyrics A",
      translationText: "old A",
      translationEnabled: true,
      lyricDocument,
      style: {
        ...defaultState.style,
        translationText: "old A",
        translationEnabled: true
      }
    };
    const queuedUpdates: Array<(current: AppState) => AppState> = [];
    const enqueuedAtRevision: number[] = [];
    const enqueue = (updater: (current: AppState) => AppState) => {
      enqueuedAtRevision.push(controller.currentRevision);
      queuedUpdates.push(updater);
    };

    function flushReactQueue() {
      while (queuedUpdates.length) {
        state = queuedUpdates.shift()!(state);
      }
    }

    const commitSynchronously = (updater: (current: AppState) => AppState) => {
      flushReactQueue();
      state = updater(state);
    };
    const adapter = new EditorDocumentStateAdapter(controller, enqueue, commitSynchronously, () => state);
    const orchestrator = new AITranslationOrchestrator<DocumentTranslationValue, Phase>();
    const ui = {
      translating: false,
      starts: 0,
      settlements: 0,
      cancellations: 0,
      invalidations: 0,
      failures: 0,
      translationAtCancellation: "",
      translationAtFailure: "",
      translationAtSettlement: ""
    };

    function options(stream: ReturnType<typeof deferredStream>): AITranslationRunOptions<DocumentTranslationValue, Phase> {
      return {
        revision: controller.currentRevision,
        songIdentity: songDocumentIdentity(state.song),
        previousTranslation: {
          text: state.style.translationText,
          enabled: state.style.translationEnabled,
          document: state.lyricDocument
        },
        getCurrentDocument: () => ({
          revision: controller.currentRevision,
          songIdentity: songDocumentIdentity(state.song)
        }),
        applyPartial: (value, expectedRevision, expectedSongIdentity) => adapter.applyAIPartial(
          value,
          expectedRevision,
          expectedSongIdentity
        ),
        commitTerminal: (value, expectedRevision, expectedSongIdentity) => adapter.commitAITranslation(
          value,
          expectedRevision,
          expectedSongIdentity
        ),
        stream: stream.run,
        clean: (value) => value.trim(),
        toValue: (text) => ({
          text,
          enabled: true,
          document: reconcileLyricDocumentV2(state.lyricDocument, state.lyrics, text)
        }),
        createEmptyResponseError: () => new Error("empty"),
        onStart: () => {
          ui.translating = true;
          ui.starts += 1;
        },
        onStatus: () => undefined,
        onReasoning: () => undefined,
        onStreaming: () => undefined,
        onSuccess: () => undefined,
        onFailure: () => {
          ui.failures += 1;
          ui.translationAtFailure = state.translationText;
        },
        onCancelled: () => {
          ui.translating = false;
          ui.cancellations += 1;
          ui.translationAtCancellation = state.translationText;
        },
        onInvalidated: () => {
          ui.translating = false;
          ui.invalidations += 1;
        },
        onSettled: () => {
          ui.translating = false;
          ui.settlements += 1;
          ui.translationAtSettlement = state.translationText;
        }
      };
    }

    return {
      adapter,
      controller,
      enqueue,
      enqueuedAtRevision,
      flushReactQueue,
      options,
      orchestrator,
      ui,
      get state() { return state; },
      get queuedUpdateCount() { return queuedUpdates.length; }
    };
  }

  async function userCancelBlocksLateProviderTest() {
    const harness = createHarness();
    let cancelUiCountAtAbort = -1;
    let translationAtAbort = "";
    const stream = deferredStream(() => {
      cancelUiCountAtAbort = harness.events.cancellations;
      translationAtAbort = harness.translation.text;
    });
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial A");
    assert.equal(harness.translation.text, "partial A");

    assert.equal(harness.orchestrator.cancel(), true);
    assert.equal(harness.translation.text, "old A", "cancel synchronously restores the current document");
    assert.equal(harness.events.cancellations, 1, "cancel updates the current generation UI exactly once");
    assert.equal(stream.signal.aborted, true, "generation invalidation is followed by transport cancellation");
    assert.equal(cancelUiCountAtAbort, 1, "cancelled UI state is committed before aborting the transport");
    assert.equal(translationAtAbort, "old A", "partial recovery is committed before aborting the transport");

    stream.emitPartial("late delta A");
    stream.emitReasoning("late reasoning A");
    stream.resolve("late final A");
    await running;
    assert.equal(harness.translation.text, "old A");
    assert.deepEqual(harness.writes, ["partial A", "old A"], "late callbacks cannot write or self-cancel twice");
    assert.equal(harness.events.successes, 0);
    assert.equal(harness.events.failures, 0);
    assert.equal(harness.events.settlements, 0, "late finally cannot settle UI after synchronous cancellation");
    assert.deepEqual(harness.events.reasoning, []);
  }

  async function switchAndClearWinTest() {
    for (const next of [
      { revision: 1, songIdentity: "song-b", label: "switch" },
      { revision: 1, songIdentity: "song-a", label: "clear" }
    ]) {
      const harness = createHarness();
      const stream = deferredStream();
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial("partial A");
      const rollback = harness.orchestrator.invalidate();
      assert.deepEqual(rollback, { text: "old A", enabled: true });
      harness.document = { revision: next.revision, songIdentity: next.songIdentity };
      harness.translation = { text: "", enabled: false };
      stream.emitPartial(`late ${next.label}`);
      stream.resolve(`late final ${next.label}`);
      await running;
      assert.equal(harness.translation.text, "", `${next.label} must beat late delta/final/recovery`);
      assert.equal(harness.events.invalidations, 1);
      assert.equal(harness.events.successes, 0);
    }

    const staleHarness = createHarness();
    const staleStream = deferredStream();
    const staleRun = staleHarness.orchestrator.run(staleHarness.options(staleStream));
    staleStream.emitPartial("partial A");
    staleHarness.document = { revision: 1, songIdentity: "song-b" };
    staleHarness.translation = { text: "song B", enabled: true };
    staleHarness.orchestrator.invalidate();
    staleStream.resolve("late A");
    await staleRun;
    assert.equal(staleHarness.translation.text, "song B", "invalidation never rolls back a different revision/identity");
  }

  async function deferredReactMutationRollbackTest() {
    const songBParsed = {
      source: "qq",
      title: "Song B",
      artist: "Artist B",
      album: "Album B",
      originalUrl: "https://music.example/song-b"
    } satisfies ParsedSongData;
    const songB = canonicalSongInfo(songBParsed);
    const cases: Array<{
      label: string;
      mutation: (current: AppState) => AppState;
      assertResult: (state: AppState) => void;
    }> = [
      {
        label: "manual song metadata",
        mutation: (current) => ({ ...current, song: songB }),
        assertResult: (state) => {
          assert.equal(state.song.title, "Song B");
          assert.equal(state.translationText, "old A");
        }
      },
      {
        label: "manual lyrics",
        mutation: (current) => ({ ...current, lyrics: "user lyrics" }),
        assertResult: (state) => {
          assert.equal(state.lyrics, "user lyrics");
          assert.equal(state.translationText, "old A");
        }
      },
      {
        label: "manual url",
        mutation: (current) => ({ ...current, url: "https://music.example/manual" }),
        assertResult: (state) => {
          assert.equal(state.url, "https://music.example/manual");
          assert.equal(state.translationText, "old A");
        }
      },
      {
        label: "manual translation text",
        mutation: (current) => ({
          ...current,
          translationText: "user translation",
          style: { ...current.style, translationText: "user translation" }
        }),
        assertResult: (state) => assert.equal(state.translationText, "user translation")
      },
      {
        label: "manual translation toggle",
        mutation: (current) => ({
          ...current,
          translationEnabled: false,
          style: { ...current.style, translationEnabled: false }
        }),
        assertResult: (state) => {
          assert.equal(state.translationText, "old A");
          assert.equal(state.translationEnabled, false);
        }
      },
      {
        label: "instrumental content mode",
        mutation: (current) => applyEditorStyleChange(current, {
          ...current.style,
          contentMode: "instrumental",
          translationEnabled: false
        }),
        assertResult: (state) => {
          assert.equal(state.style.contentMode, "instrumental");
          assert.equal(state.translationText, "old A");
          assert.equal(state.style.translationText, "old A");
          assert.equal(state.translationEnabled, false);
          assert.equal(state.style.translationEnabled, false);
        }
      },
      {
        label: "clear",
        mutation: clearLyricContent,
        assertResult: (state) => {
          assert.equal(state.song.title, "");
          assert.equal(state.translationText, "");
          assert.equal(state.style.translationText, "");
        }
      },
      {
        label: "canonical import",
        mutation: (current) => replaceSongDocument(current, songBParsed, "lyrics B"),
        assertResult: (state) => {
          assert.equal(state.song.title, "Song B");
          assert.equal(state.lyrics, "lyrics B");
          assert.equal(state.translationText, "", "new documents cannot inherit song A's translation");
          assert.equal(state.style.translationText, "");
        }
      }
    ];

    for (const testCase of cases) {
      const harness = createDeferredEditorHarness();
      const stream = deferredStream();
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial("partial A");
      assert.equal(harness.queuedUpdateCount, 1, `${testCase.label}: AI partial is deferred by React`);
      assert.equal(harness.state.translationText, "old A");
      harness.flushReactQueue();
      assert.equal(harness.state.translationText, "partial A");

      const rollback = harness.orchestrator.invalidate();
      assert.equal(rollback?.text, "old A");
      assert.equal(rollback?.enabled, true);
      assert.equal(
        rollback && serializeLyricDocumentTranslation(rollback.document),
        "old A"
      );
      const revision = harness.adapter.queueDocumentMutation(rollback, testCase.mutation);
      assert.equal(revision, 1);
      assert.equal(
        harness.enqueuedAtRevision.at(-1),
        0,
        `${testCase.label}: atomic rollback+mutation updater is queued before synchronous revision mutation`
      );
      assert.equal(harness.controller.currentRevision, 1);
      assert.equal(harness.state.translationText, "partial A", `${testCase.label}: React updater is still deferred`);

      harness.flushReactQueue();
      assert.notEqual(harness.state.translationText, "partial A", `${testCase.label}: partial A cannot survive`);
      assert.equal(harness.state.style.translationText, harness.state.translationText);
      testCase.assertResult(harness.state);

      stream.emitPartial(`late ${testCase.label}`);
      stream.resolve(`late final ${testCase.label}`);
      await running;
      harness.flushReactQueue();
      assert.notEqual(harness.state.translationText, `late ${testCase.label}`);
      assert.notEqual(harness.state.translationText, `late final ${testCase.label}`);
    }
  }

  async function deferredImportRollbackTest() {
    const harness = createDeferredEditorHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial A");
    harness.flushReactQueue();
    assert.equal(harness.state.translationText, "partial A");

    const intent = harness.controller.begin("link");
    const rollback = harness.orchestrator.invalidate();
    assert.equal(harness.adapter.queueRollback(rollback), true);
    assert.equal(harness.enqueuedAtRevision.at(-1), 0);
    const revision = harness.controller.tryCommit(intent);
    assert.equal(revision, 1);
    harness.enqueue((current) => replaceSongDocument(current, {
      source: "qq",
      title: "Song B",
      artist: "Artist B",
      originalUrl: "https://music.example/song-b"
    }, "lyrics B"));
    assert.equal(harness.state.translationText, "partial A");

    harness.flushReactQueue();
    assert.equal(harness.state.song.title, "Song B");
    assert.equal(harness.state.translationText, "");
    assert.equal(harness.state.style.translationText, "");
    stream.resolve("late song A final");
    await running;
    harness.flushReactQueue();
    assert.equal(harness.state.translationText, "");
  }

  async function failedHistoryReplayPreservesActiveAIPartialTest() {
    const harness = createDeferredEditorHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial before failed replay");
    harness.flushReactQueue();

    const replayIntent = harness.controller.begin("history-replay");
    replayIntent.cancel();
    assert.equal(
      harness.state.translationText,
      "partial before failed replay",
      "starting and failing a history replay does not roll back the current document"
    );
    assert.equal(harness.ui.invalidations, 0, "failed history replay leaves the active AI generation intact");

    stream.emitPartial("partial after failed replay");
    harness.flushReactQueue();
    assert.equal(harness.state.translationText, "partial after failed replay");
    stream.resolve("final after failed replay");
    await running;
    assert.equal(harness.state.translationText, "final after failed replay");
  }

  async function successfulHistoryReplayInvalidatesAIAtCommitTest() {
    const harness = createDeferredEditorHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial before committed replay");
    harness.flushReactQueue();

    const replayIntent = harness.controller.begin("history-replay");
    assert.equal(harness.controller.tryCommit(replayIntent), 1);
    assert.equal(
      harness.orchestrator.invalidate(),
      undefined,
      "the committed document revision makes the old AI partial ineligible for rollback"
    );
    harness.enqueue((current) => replaceSongDocument(current, {
      source: "qq",
      title: "History song",
      artist: "History artist",
      originalUrl: "https://music.example/history-song"
    }, "history lyrics"));
    harness.flushReactQueue();
    assert.equal(harness.state.song.title, "History song");
    assert.equal(harness.state.translationText, "");

    stream.emitPartial("late replay partial");
    stream.resolve("late replay final");
    await running;
    harness.flushReactQueue();
    assert.equal(harness.state.translationText, "", "late AI writes cannot overwrite a committed history replay");
  }

  async function manualCoverProjectionUsesRolledBackTranslationTest() {
    const harness = createDeferredEditorHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("uncommitted AI partial");
    harness.flushReactQueue();

    const rollback = harness.orchestrator.invalidate();
    const mutation = (current: AppState) => ({
      ...current,
      song: canonicalSongInfo({
        ...current.song,
        coverUrl: "blob:manual-cover"
      })
    });
    const projected = harness.adapter.projectDocumentMutation(rollback, mutation);
    assert.equal(projected.translationText, "old A");
    assert.equal(projected.style.translationText, "old A");
    assert.notEqual(projected.translationText, "uncommitted AI partial");
    assert.equal(harness.state.translationText, "uncommitted AI partial", "projection does not require an early React commit");

    harness.adapter.queueDocumentMutation(rollback, mutation);
    harness.flushReactQueue();
    stream.resolve("late manual-cover final");
    await running;
    assert.equal(harness.state.translationText, "old A");
  }

  async function batchedPartialAndMutationTest() {
    const harness = createDeferredEditorHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial A");
    assert.equal(harness.state.translationText, "old A");
    assert.equal(harness.queuedUpdateCount, 1);

    const rollback = harness.orchestrator.invalidate();
    const revision = harness.adapter.queueDocumentMutation(
      rollback,
      (current) => ({ ...current, lyrics: "latest user lyrics" })
    );
    assert.equal(revision, 1);
    assert.equal(harness.queuedUpdateCount, 2);
    harness.flushReactQueue();
    assert.equal(harness.state.lyrics, "latest user lyrics");
    assert.equal(harness.state.translationText, "old A");
    assert.equal(harness.state.style.translationText, "old A");

    stream.resolve("late final A");
    await running;
    harness.flushReactQueue();
    assert.equal(harness.state.translationText, "old A");
  }

  async function deferredCancelAndFailureRollbackTest() {
    {
      const harness = createDeferredEditorHarness();
      let translationAtAbort = "";
      const stream = deferredStream(() => {
        translationAtAbort = harness.state.translationText;
      });
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial("partial A");
      harness.flushReactQueue();
      assert.equal(harness.state.translationText, "partial A");

      assert.equal(harness.orchestrator.cancel(), true);
      assert.equal(harness.state.translationText, "old A", "cancel commits rollback before returning");
      assert.equal(harness.queuedUpdateCount, 0);
      assert.equal(harness.state.translationText, "old A");
      assert.equal(harness.state.style.translationText, "old A");
      assert.equal(harness.ui.translationAtCancellation, "old A");
      assert.equal(translationAtAbort, "old A", "cancel rollback commits before abort");

      stream.emitPartial("late cancel delta");
      stream.resolve("late cancel final");
      await running;
      harness.flushReactQueue();
      assert.equal(harness.state.translationText, "old A");
    }

    {
      const harness = createDeferredEditorHarness();
      const stream = deferredStream();
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial("partial A");
      harness.flushReactQueue();
      stream.reject(new Error("provider failed"));
      await running;
      assert.equal(harness.state.translationText, "old A", "failure rollback commits before run settles");
      assert.equal(harness.queuedUpdateCount, 0);
      assert.equal(harness.state.translationText, "old A");
      assert.equal(harness.state.style.translationText, "old A");
      assert.equal(harness.ui.translationAtFailure, "old A");
      assert.equal(harness.ui.translationAtSettlement, "old A");
    }
  }

  async function aiStartSupersedesPendingDocumentIntentsTest() {
    for (const kind of ["link", "example-enrichment"] as const) {
      const harness = createDeferredEditorHarness();
      const pendingIntent = harness.controller.begin(kind);
      const start = harness.adapter.beginAITranslation();

      assert.equal(start.revision, 1, `${kind}: AI start advances the shared document revision exactly once`);
      assert.equal(harness.controller.currentRevision, 1);
      assert.equal(pendingIntent.signal.aborted, true, `${kind}: AI start aborts the older import transport`);
      assert.equal(harness.controller.tryCommit(pendingIntent), null, `${kind}: older intent cannot commit after AI start`);

      const stream = deferredStream();
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial(`partial after ${kind}`);
      harness.flushReactQueue();
      assert.equal(harness.state.translationText, `partial after ${kind}`);
      stream.resolve(`final after ${kind}`);
      await running;

      assert.equal(harness.state.translationText, `final after ${kind}`);
      assert.equal(harness.queuedUpdateCount, 0, `${kind}: final is committed before run settles`);
      assert.equal(harness.ui.translating, false);
      assert.equal(harness.ui.settlements, 1);
    }

    // A pending import may itself have queued rollback for an older AI run.
    // The newer AI start must drain that queue before taking its snapshot so
    // the old rollback cannot render over generation 2.
    {
      const harness = createDeferredEditorHarness();
      const oldStream = deferredStream();
      const oldRun = harness.orchestrator.run(harness.options(oldStream));
      oldStream.emitPartial("partial generation 1");
      harness.flushReactQueue();
      const pendingImport = harness.controller.begin("link");
      const rollback = harness.orchestrator.invalidate();
      assert.equal(harness.adapter.queueRollback(rollback), true);
      assert.equal(harness.queuedUpdateCount, 1);

      const start = harness.adapter.beginAITranslation();
      assert.equal(start.revision, 1);
      assert.equal(start.translation.text, "old A", "AI start snapshots after draining older rollback");
      assert.equal(harness.state.translationText, "old A");
      assert.equal(harness.queuedUpdateCount, 0);
      assert.equal(pendingImport.signal.aborted, true);
      assert.equal(harness.controller.tryCommit(pendingImport), null);

      const nextStream = deferredStream();
      const nextRun = harness.orchestrator.run(harness.options(nextStream));
      nextStream.emitPartial("partial generation 2");
      harness.flushReactQueue();
      oldStream.resolve("late final generation 1");
      await oldRun;
      assert.equal(harness.state.translationText, "partial generation 2");
      nextStream.resolve("final generation 2");
      await nextRun;
      assert.equal(harness.state.translationText, "final generation 2");
    }
  }

  async function terminalCommitPrecedesLaterDocumentMutationsTest() {
    const mutations: Array<{
      label: string;
      apply: (current: AppState) => AppState;
      assertResult: (state: AppState) => void;
    }> = [
      {
        label: "song",
        apply: (current) => ({
          ...current,
          song: canonicalSongInfo({ source: "qq", title: "Song B", artist: "Artist B" })
        }),
        assertResult: (state) => assert.equal(state.song.title, "Song B")
      },
      {
        label: "lyrics",
        apply: (current) => ({ ...current, lyrics: "manual lyrics B" }),
        assertResult: (state) => assert.equal(state.lyrics, "manual lyrics B")
      },
      {
        label: "url",
        apply: (current) => ({ ...current, url: "https://music.example/manual-b" }),
        assertResult: (state) => assert.equal(state.url, "https://music.example/manual-b")
      }
    ];

    for (const mutation of mutations) {
      const harness = createDeferredEditorHarness();
      const start = harness.adapter.beginAITranslation();
      assert.equal(start.revision, 1);
      const stream = deferredStream();
      const running = harness.orchestrator.run(harness.options(stream));
      stream.emitPartial("partial A");
      harness.flushReactQueue();
      assert.equal(harness.state.translationText, "partial A");

      stream.resolve("final A");
      await running;
      assert.equal(harness.state.translationText, "final A", `${mutation.label}: terminal write is committed before run resolves`);
      assert.equal(harness.queuedUpdateCount, 0);

      const rollback = harness.orchestrator.invalidate();
      assert.equal(rollback, undefined, `${mutation.label}: completed generation is no longer active`);
      assert.equal(harness.adapter.queueDocumentMutation(rollback, mutation.apply), 2);
      harness.flushReactQueue();
      mutation.assertResult(harness.state);
      assert.equal(harness.state.translationText, "final A");

      stream.emitPartial(`late ${mutation.label}`);
      assert.equal(harness.queuedUpdateCount, 0, `${mutation.label}: late delta cannot enqueue after terminal finish`);
      assert.equal(harness.state.translationText, "final A");
    }
  }

  async function replacementCommitsRollbackBeforeAbortTest() {
    const harness = createDeferredEditorHarness();
    const firstStart = harness.adapter.beginAITranslation();
    assert.equal(firstStart.revision, 1);
    let translationAtAbort = "";
    const first = deferredStream(() => {
      translationAtAbort = harness.state.translationText;
    });
    const firstRun = harness.orchestrator.run(harness.options(first));
    first.emitPartial("partial generation 1");
    harness.flushReactQueue();

    assert.equal(harness.orchestrator.prepareReplacement(), true);
    assert.equal(harness.state.translationText, "old A", "replacement rollback commits synchronously");
    assert.equal(translationAtAbort, "old A", "replacement rollback commits before transport abort");
    assert.equal(harness.queuedUpdateCount, 0);

    const secondStart = harness.adapter.beginAITranslation();
    assert.equal(secondStart.revision, 2, "replacement generation advances one new shared revision");
    const second = deferredStream();
    const secondRun = harness.orchestrator.run(harness.options(second));
    second.emitPartial("partial generation 2");
    harness.flushReactQueue();
    first.emitPartial("late generation 1");
    first.resolve("late final generation 1");
    await firstRun;
    assert.equal(harness.state.translationText, "partial generation 2");

    second.resolve("final generation 2");
    await secondRun;
    assert.equal(harness.state.translationText, "final generation 2");
    assert.equal(harness.ui.translating, false);
    assert.equal(harness.ui.settlements, 1, "only the current generation settles the shared UI");
  }

  async function streamFrameCoalescingAndUrgentTerminalTest() {
    const baseline = {
      contentChunks: 240,
      reasoningChunks: 120,
      partialCommits: 240,
      streamingStateSubmissions: 240,
      reasoningStateSubmissions: 120
    };
    const frames = createManualFrameScheduler();
    const harness = createHarness();
    const stream = deferredStream();
    const options = harness.options(stream);
    options.scheduleStreamFlush = frames.schedule;
    const running = harness.orchestrator.run(options);

    stream.emitStatus("connecting");
    let reasoning = "";
    for (let index = 1; index <= baseline.reasoningChunks; index += 1) {
      reasoning += "思";
      stream.emitReasoning(reasoning);
      if (index < baseline.reasoningChunks && index % 30 === 0) frames.flushFrame();
    }
    assert.equal(harness.events.reasoning.length, 3, "only completed frames submit intermediate reasoning state");

    // A phase transition flushes the preceding kind before the new phase is visible.
    stream.emitStatus("streaming");
    assert.equal(harness.events.reasoning.length, 4);
    assert.equal(harness.events.reasoning.at(-1), reasoning);

    let finalText = "";
    for (let index = 1; index <= baseline.contentChunks; index += 1) {
      finalText += "译";
      stream.emitPartial(finalText);
      if (index < baseline.contentChunks && index % 30 === 0) frames.flushFrame();
    }
    assert.equal(harness.events.streaming.length, 7, "the final pending frame has not run yet");
    assert.equal(frames.pendingCount, 1);

    stream.resolve(finalText);
    await running;
    assert.equal(frames.pendingCount, 0, "terminal settlement cancels the scheduled frame");
    assert.equal(harness.events.streaming.length, 8, "240 content chunks submit at most once per deterministic frame");
    assert.equal(harness.events.streaming.at(-1), finalText, "the final streamed text is byte-for-byte identical");
    assert.equal(harness.events.reasoning.at(-1), reasoning, "the final reasoning text is byte-for-byte identical");
    assert.equal(harness.translation.text, finalText, "the terminal document text is byte-for-byte identical");
    assert.equal(harness.writes.length, 9, "eight partial document commits plus one terminal commit");
    assert.equal(harness.events.successes, 1);
    assert.equal(harness.events.settlements, 1);

    const failureFrames = createManualFrameScheduler();
    const failureHarness = createHarness();
    const failureStream = deferredStream();
    const failureOptions = failureHarness.options(failureStream);
    failureOptions.scheduleStreamFlush = failureFrames.schedule;
    const failed = failureHarness.orchestrator.run(failureOptions);
    failureStream.emitPartial("latest before failure");
    failureStream.reject(new Error("provider failed"));
    await failed;
    assert.equal(failureFrames.pendingCount, 0);
    assert.deepEqual(failureHarness.events.streaming, ["latest before failure"]);
    assert.deepEqual(failureHarness.writes, ["latest before failure", "old A"]);
    assert.equal(failureHarness.events.failures, 1, "errors settle without waiting for a frame");
    assert.equal(failureHarness.events.settlements, 1);

    const cancelFrames = createManualFrameScheduler();
    const cancelHarness = createHarness();
    const cancelStream = deferredStream();
    const cancelOptions = cancelHarness.options(cancelStream);
    cancelOptions.scheduleStreamFlush = cancelFrames.schedule;
    const cancelled = cancelHarness.orchestrator.run(cancelOptions);
    cancelStream.emitPartial("latest before cancel");
    assert.equal(cancelHarness.orchestrator.cancel(), true);
    assert.equal(cancelFrames.pendingCount, 0);
    assert.deepEqual(cancelHarness.events.streaming, ["latest before cancel"]);
    assert.deepEqual(cancelHarness.writes, ["latest before cancel", "old A"]);
    assert.equal(cancelHarness.events.cancellations, 1, "cancellation settles synchronously without a frame");
    assert.equal(cancelHarness.events.settlements, 0, "the existing cancellation contract uses onCancelled as its terminal callback");
    cancelStream.resolve("late final after cancel");
    await cancelled;
    assert.equal(cancelHarness.translation.text, "old A", "late completion cannot escape cancellation rollback");

    console.log(JSON.stringify({
      aiStreamPerformance: {
        before: baseline,
        after: {
          contentChunks: baseline.contentChunks,
          reasoningChunks: baseline.reasoningChunks,
          partialCommits: 8,
          streamingStateSubmissions: 8,
          reasoningStateSubmissions: 4
        }
      }
    }));
  }

  function styleMutationClassificationTest() {
    const current = defaultState.style;
    assert.equal(isDocumentSemanticStyleChange(current, { ...current, lyricFontSize: current.lyricFontSize + 1 }), false);
    assert.equal(isDocumentSemanticStyleChange(current, { ...current, contentMode: "instrumental" }), true);
    assert.equal(isDocumentSemanticStyleChange(current, { ...current, translationEnabled: true }), true);
    assert.equal(isDocumentSemanticStyleChange(current, { ...current, translationText: "translated" }), true);
  }

  async function providerFailureRestoresCurrentDocumentTest() {
    const harness = createHarness();
    const stream = deferredStream();
    const running = harness.orchestrator.run(harness.options(stream));
    stream.emitPartial("partial A");
    stream.reject(new Error("provider failed"));
    await running;
    assert.equal(harness.translation.text, "old A");
    assert.deepEqual(harness.writes, ["partial A", "old A"]);
    assert.equal(harness.events.failures, 1);
    assert.equal(harness.events.settlements, 1);
  }

  async function newerGenerationWinsTest() {
    const harness = createHarness();
    const first = deferredStream();
    const firstRun = harness.orchestrator.run(harness.options(first));
    first.emitPartial("partial generation 1");

    const second = deferredStream();
    const secondRun = harness.orchestrator.run(harness.options(second));
    assert.equal(first.signal.aborted, true);
    assert.equal(harness.translation.text, "old A", "starting generation 2 restores generation 1's partial first");
    second.emitPartial("partial generation 2");
    first.emitPartial("late generation 1 delta");
    first.resolve("late generation 1 final");
    await firstRun;
    assert.equal(harness.translation.text, "partial generation 2");

    second.reject(new Error("generation 2 failed"));
    await secondRun;
    assert.equal(harness.translation.text, "old A", "generation 2 failure restores the pre-generation value");
    assert.equal(harness.events.successes, 0);
    assert.equal(harness.events.failures, 1);
  }

  await (async () => {
    const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
    const lyricDocument = createLyricDocumentV2("lyrics A", "old A");
    const payload = JSON.stringify([{ id: lyricDocument.blocks[0]!.units[0]!.id, translation: ["complete new translation"] }]);
    const content = event({ choices: [{ delta: { content: payload } }] });
    const stop = event({ choices: [{ finish_reason: "stop" }] });
    const error = event({ error: { message: "failed after complete content" } });
    for (const [tail, success] of [[error, false], [error + "data: [DONE]\n\n", false], ["", false], [stop, true], [stop + "data: [DONE]\n\n", true]] as const) {
      const harness = createHarness();
      const options = harness.options(deferredStream());
      options.toValue = (raw) => ({ text: parseStructuredTranslation(raw, lyricDocument).text, enabled: true });
      options.stream = async (signal, events) => (await consumeOpenAICompatibleSSE(new Response(content + tail), events, { signal })).content;
      await harness.orchestrator.run(options);
      assert.ok(harness.writes.includes("complete new translation"), "a complete-looking partial was displayed");
      assert.equal(harness.translation.text, success ? "complete new translation" : "old A");
      assert.equal(harness.events.successes, success ? 1 : 0);
      assert.equal(harness.events.failures, success ? 0 : 1);
    }
    await userCancelBlocksLateProviderTest();
    await switchAndClearWinTest();
    await deferredReactMutationRollbackTest();
    await deferredImportRollbackTest();
    await failedHistoryReplayPreservesActiveAIPartialTest();
    await successfulHistoryReplayInvalidatesAIAtCommitTest();
    await manualCoverProjectionUsesRolledBackTranslationTest();
    await batchedPartialAndMutationTest();
    await deferredCancelAndFailureRollbackTest();
    await aiStartSupersedesPendingDocumentIntentsTest();
    await terminalCommitPrecedesLaterDocumentMutationsTest();
    await replacementCommitsRollbackBeforeAbortTest();
    await streamFrameCoalescingAndUrgentTerminalTest();
    await providerFailureRestoresCurrentDocumentTest();
    await newerGenerationWinsTest();
    styleMutationClassificationTest();
  })().then(() => {
    console.log("AI translation production orchestration race tests passed");
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
});

test("ai-desktop-cancellation", async () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
  }

  // Model the desktop provider settling after cancellation to prove that late IPC
  // chunks and the final result cannot mutate the renderer transaction.
  async function lateDesktopDataIsRejectedAfterAbort() {
    const final = deferred<string>();
    let listener: ((event: DesktopAIStreamEvent) => void) | undefined;
    let requestId = "";
    let cancelCount = 0;
    const desktop = {
      startAITranslation: (nextRequestId: string) => {
        requestId = nextRequestId;
        return final.promise;
      },
      cancelAITranslation: async () => {
        cancelCount += 1;
        return { cancelled: true, active: true };
      },
      onAITranslationChunk: (callback: (event: DesktopAIStreamEvent) => void) => {
        listener = callback;
        return () => { listener = undefined; };
      }
    } as Pick<LyricsCardDesktopApi, "startAITranslation" | "cancelAITranslation" | "onAITranslationChunk">;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { lyricsCardDesktop: desktop as LyricsCardDesktopApi }
    });

    const controller = new AbortController();
    const received: string[] = [];
    const running = streamAITranslation({
      prompt: "translate",
      reasoning: false,
      signal: controller.signal,
      onDelta: (delta) => received.push(delta)
    });
    listener?.({ requestId, kind: "content", delta: "before abort" });
    controller.abort();
    listener?.({ requestId, kind: "content", delta: "late chunk" });
    final.resolve("late final");

    await assert.rejects(running, (error: unknown) => error instanceof DOMException && error.name === "AbortError");
    assert.deepEqual(received, ["before abort"]);
    assert.equal(cancelCount, 1);
  }

  async function alreadyAbortedSignalNeverStartsProvider() {
    // A pre-aborted signal must be rejected before any privileged desktop call.
    let starts = 0;
    let cancels = 0;
    const desktop = {
      startAITranslation: async () => {
        starts += 1;
        return "unexpected";
      },
      cancelAITranslation: async () => {
        cancels += 1;
        return { cancelled: true, active: false };
      },
      onAITranslationChunk: () => () => undefined
    } as Pick<LyricsCardDesktopApi, "startAITranslation" | "cancelAITranslation" | "onAITranslationChunk">;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { lyricsCardDesktop: desktop as LyricsCardDesktopApi }
    });
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(streamAITranslation({
      prompt: "translate",
      reasoning: false,
      signal: controller.signal
    }), (error: unknown) => error instanceof DOMException && error.name === "AbortError");
    assert.equal(starts, 0);
    assert.equal(cancels, 1);
  }

  async function desktopTransportPolicyErrorIsPreserved() {
    const desktop = {
      startAITranslation: async () => {
        throw new Error(
          "Error invoking remote method 'lyrics-card:ai-translate': Error: AI_ERROR:insecure_base_url"
        );
      },
      cancelAITranslation: async () => ({ cancelled: false, active: false }),
      onAITranslationChunk: () => () => undefined
    } as Pick<LyricsCardDesktopApi, "startAITranslation" | "cancelAITranslation" | "onAITranslationChunk">;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { lyricsCardDesktop: desktop as LyricsCardDesktopApi }
    });

    await assert.rejects(
      streamAITranslation({ prompt: "translate", reasoning: false }),
      (error: unknown) => error instanceof Error && error.message === "AI_ERROR:insecure_base_url"
    );
  }

  await (async () => {
    await lateDesktopDataIsRejectedAfterAbort();
    await alreadyAbortedSignalNeverStartsProvider();
    await desktopTransportPolicyErrorIsPreserved();
    console.log("AI desktop cancellation behavior tests passed");
  })();
});

test("ai-desktop-errors", async () => {
  async function main() {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const locales: Locale[] = ["zh", "zh-TW", "en", "fr", "ja", "es"];
    const entries = [
      { channel: "ai-connection-test", run: () => testAIConnection(), success: true },
      { channel: "ai-translate", run: () => streamAITranslation({ prompt: "fixture", reasoning: false }), success: "translated" }
    ];
    let failure: unknown;
    let unsubscribed = 0;
    Object.defineProperty(globalThis, "window", { configurable: true, value: { lyricsCardDesktop: {
      startAIConnectionTest: async () => { if (failure) throw failure; return true; },
      cancelAIConnectionTest: async () => ({ cancelled: false, active: false }),
      startAITranslation: async () => { if (failure) throw failure; return "translated"; },
      cancelAITranslation: async () => ({ cancelled: false, active: false }),
      onAITranslationChunk: () => () => { unsubscribed += 1; }
    } } });
    try {
      for (const entry of entries) {
        for (const code of AI_ERROR_CODES.filter((value) => value !== "unknown")) {
          const diagnostic = code === "provider_error" ? "quota exhausted" : undefined;
          const serialized = `AI_ERROR:${code}${diagnostic ? `:${diagnostic}` : ""}`;
          const typed = new AITranslationError("fixture", code, diagnostic);
          for (const source of [new Error(serialized), new Error(`Error invoking remote method 'lyrics-card:${entry.channel}': Error: ${serialized}`), typed]) {
            failure = source;
            await assert.rejects(entry.run(), (error: unknown) => {
              assert.ok(error instanceof AITranslationError);
              assert.equal(error.code, code);
              assert.equal(error.diagnostic, diagnostic);
              if (source === typed) assert.equal(error, typed);
              for (const locale of locales) {
                assert.equal(normalizeAIErrorMessage(error, locale), getAIErrorMessage(locale, code, diagnostic));
              }
              return true;
            });
          }
        }
        for (const [source, code] of [
          [new Error("AI_ERROR:not_a_known_code:untrusted detail"), "request_failed"],
          [new Error("something failed"), "request_failed"],
          [new Error("fetch failed"), "network"],
          [new Error("timeout"), "timeout"],
          [new Error("AI_ERROR:provider_error"), "provider_error"],
          [{ code: "missing_api_key" }, "request_failed"],
          [new Error("AI_ERROR:missing_model:network timeout must not override this code"), "missing_model"]
        ] as const) {
          failure = source;
          await assert.rejects(entry.run(), (error: unknown) => error instanceof AITranslationError && error.code === code && error.diagnostic === undefined);
        }
        const unsafeDiagnostic = `Authorization: Bearer fake-ipc-token\r\nsk-fakeSecretOnly123 ${"x".repeat(600)}`;
        for (const source of [new Error(`AI_ERROR:provider_error:${unsafeDiagnostic}`), new AITranslationError("provider", "provider_error", unsafeDiagnostic)]) {
          failure = source;
          await assert.rejects(entry.run(), (error: unknown) => {
            assert.ok(error instanceof AITranslationError);
            assert.equal(error.code, "provider_error");
            assert.doesNotMatch(`${error.message} ${error.diagnostic}`, /fake-ipc-token|sk-fakeSecretOnly123|[\r\n]/);
            assert.ok((error.diagnostic?.length ?? 0) <= 300);
            return true;
          });
        }
        failure = new DOMException("aborted", "AbortError");
        await assert.rejects(entry.run(), (error: unknown) => error === failure);
        failure = undefined;
        assert.equal(await entry.run(), entry.success);
      }
      assert.ok(unsubscribed > 0);
      assert.deepEqual(parseSerializedAIError("AI_ERROR:not_a_known_code:unsafe"), { code: "unknown", diagnostic: undefined });
      console.log("Desktop AI error propagation passed: both client entries, all known codes, six locales, unknown errors, redaction and AbortError identity");
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  }

  await main();
});

test("ai-provider-response", async () => {
  type ProviderRequestOptions = {
    baseUrl: string;
    model: string;
    prompt: string;
    reasoning?: boolean;
    temperature: number;
  };

  type ElectronProviderModule = {
    buildChatCompletionsRequestBody: (options: ProviderRequestOptions) => unknown;
    buildConnectionTestRequestBody: (model: string) => unknown;
    getChatCompletionsUrl: (baseUrl: string) => string;
    readProviderError: (response: Response) => Promise<string>;
    testProviderConnection: (options: {
      baseUrl: string;
      model: string;
      apiKey: string;
      signal?: AbortSignal;
      fetchImpl?: typeof fetch;
      timeoutMs?: number;
    }) => Promise<boolean>;
    usesDeepSeekThinking: (baseUrl: string, model: string) => boolean;
  };

  const require = createRequire(import.meta.url);
  // The renderer and Electron implementations must normalize the same provider
  // payloads so moving a request across the IPC boundary cannot change semantics.
  const electronProvider = { ...require("../../dist-electron/shared/provider-request.js"), ...require("../../dist-electron/shared/provider-response.js") } as ElectronProviderModule;

  async function read(body: BodyInit | null, init?: ResponseInit) {
    return readProviderResponseBody(new Response(body, init));
  }

  async function main() {
    const jsonSuccess = await read(JSON.stringify({
      choices: [{ message: { content: "translated", reasoning_content: "reasoned" } }]
    }), { headers: { "content-type": "application/json" } });
    assert.deepEqual(getChatCompletionMessage(jsonSuccess), {
      content: "translated",
      reasoningContent: "reasoned"
    });

    const jsonError = await read(JSON.stringify({ error: { message: "bad key" } }), {
      status: 401,
      headers: { "content-type": "application/json" }
    });
    assert.equal(getProviderErrorMessage(jsonError, 401), "AI 接口请求失败：bad key");

    const textError = await read("provider overloaded", {
      status: 503,
      headers: { "content-type": "text/plain" }
    });
    assert.equal(getProviderErrorMessage(textError, 503), "AI 接口请求失败：provider overloaded");

    const malformedJson = await read("<html>nope</html>", {
      status: 502,
      headers: { "content-type": "application/json" }
    });
    assert.equal(malformedJson.kind, "text");
    assert.equal(getProviderErrorMessage(malformedJson, 502), "AI 接口请求失败：<html>nope</html>");

    const empty = await read("", { status: 500 });
    assert.equal(empty.kind, "empty");
    assert.equal(getProviderErrorMessage(empty, 500), "AI 接口请求失败（HTTP 500）。");

    const openAiEndpoint = "https://api.openai.com/v1";
    assert.equal(getChatCompletionsUrl(openAiEndpoint), "https://api.openai.com/v1/chat/completions");
    assert.equal(getChatCompletionsUrl(openAiEndpoint), electronProvider.getChatCompletionsUrl(openAiEndpoint));

    const acceptedHttpLoopbackUrls = [
      ["http://localhost:11434/v1", "http://localhost:11434/v1/chat/completions"],
      ["http://localhost.:11434/v1", "http://localhost.:11434/v1/chat/completions"],
      ["http://127.255.255.254:11434/v1", "http://127.255.255.254:11434/v1/chat/completions"],
      ["http://127.1:11434/v1", "http://127.0.0.1:11434/v1/chat/completions"],
      ["http://[0:0:0:0:0:0:0:1]:11434/v1", "http://[::1]:11434/v1/chat/completions"]
    ] as const;
    for (const [baseUrl, expected] of acceptedHttpLoopbackUrls) {
      assert.equal(getChatCompletionsUrl(baseUrl), expected, `${baseUrl} is normalized as loopback`);
      assert.equal(electronProvider.getChatCompletionsUrl(baseUrl), expected, `${baseUrl} matches Electron`);
    }

    const rejectedRemoteHttpUrls = [
      "http://api.example.com/v1",
      "http://192.168.1.20:11434/v1",
      "http://localhost.evil.example/v1",
      "http://127.0.0.1.example/v1",
      "http://127.0.0.1@evil.example/v1",
      "http://128.0.0.1/v1",
      "http://[::ffff:127.0.0.1]/v1"
    ];
    for (const baseUrl of rejectedRemoteHttpUrls) {
      assert.equal(captureThrownMessage(() => getChatCompletionsUrl(baseUrl)), INSECURE_BASE_URL_ERROR_CODE);
      assert.equal(
        captureThrownMessage(() => electronProvider.getChatCompletionsUrl(baseUrl)),
        INSECURE_BASE_URL_ERROR_CODE,
        `${baseUrl} matches Electron rejection`
      );
    }

    const openAiReasoningRequest = {
      baseUrl: openAiEndpoint,
      model: "gpt-4.1-mini",
      prompt: "hello",
      reasoning: true,
      temperature: 0.7
    } satisfies ProviderRequestOptions;
    assert.deepEqual(
      buildChatCompletionsRequestBody(openAiReasoningRequest),
      electronProvider.buildChatCompletionsRequestBody(openAiReasoningRequest)
    );

    const deepSeekRequest = {
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      prompt: "hello",
      reasoning: false,
      temperature: 0.3
    } satisfies ProviderRequestOptions;
    assert.deepEqual(
      buildChatCompletionsRequestBody(deepSeekRequest),
      electronProvider.buildChatCompletionsRequestBody(deepSeekRequest)
    );

    assert.equal(usesDeepSeekThinking(openAiEndpoint, "deepseek-reasoner"), false,
      "model names alone never authorize DeepSeek-private request fields");
    assert.equal(usesDeepSeekThinking("https://evil-deepseek.com/v1", "deepseek-chat"), false,
      "lookalike host suffixes are not official DeepSeek endpoints");
    assert.equal(usesDeepSeekThinking("https://api.deepseek.com/v1", "gpt-4.1-mini"), true,
      "the official DeepSeek API host is recognized independent of model name");
    assert.equal(usesDeepSeekThinking("https://deepseek.com/v1", "gpt-4.1-mini"), true);
    assert.equal(usesDeepSeekThinking("https://api.deepseek.com.evil.example/v1", "deepseek-chat"), false);

    const thirdPartyDeepSeekRequest = {
      baseUrl: "https://openrouter.ai/api/v1",
      model: "deepseek-chat",
      prompt: "hello",
      reasoning: false,
      temperature: 0.3
    } satisfies ProviderRequestOptions;
    assert.equal(usesDeepSeekThinking(thirdPartyDeepSeekRequest.baseUrl, thirdPartyDeepSeekRequest.model), false);
    const thirdPartyBody = buildChatCompletionsRequestBody(thirdPartyDeepSeekRequest);
    assert.deepEqual(thirdPartyBody, {
      model: "deepseek-chat",
      messages: [{ role: "user", content: "hello" }],
      stream: true,
      temperature: 0.3
    });
    assert.deepEqual(thirdPartyBody, electronProvider.buildChatCompletionsRequestBody(thirdPartyDeepSeekRequest));
    assert.equal("thinking" in thirdPartyBody, false,
      "OpenAI-compatible gateways receive no DeepSeek-private field");
    assert.equal(
      usesDeepSeekThinking("https://api.deepseek.com/v1", "gpt-4.1-mini"),
      electronProvider.usesDeepSeekThinking("https://api.deepseek.com/v1", "gpt-4.1-mini")
    );
    const officialDeepSeekBody = buildChatCompletionsRequestBody(deepSeekRequest);
    assert.deepEqual(officialDeepSeekBody.thinking, { type: "disabled" });
    assert.deepEqual(officialDeepSeekBody, electronProvider.buildChatCompletionsRequestBody(deepSeekRequest));

    const webProviderError = await readProviderError(new Response("provider overloaded", {
      status: 503,
      headers: { "content-type": "text/plain" }
    }));
    const electronProviderError = await electronProvider.readProviderError(new Response("provider overloaded", {
      status: 503,
      headers: { "content-type": "text/plain" }
    }));
    assert.equal(webProviderError, electronProviderError);

    assert.equal(captureThrownMessage(() => getChatCompletionsUrl("mailto:test")), INVALID_BASE_URL_ERROR_CODE);
    assert.equal(
      captureThrownMessage(() => electronProvider.getChatCompletionsUrl("mailto:test")),
      INVALID_BASE_URL_ERROR_CODE
    );

    assert.deepEqual(
      buildConnectionTestRequestBody("  test-model  "),
      electronProvider.buildConnectionTestRequestBody("  test-model  "),
      "web and Electron use the same content-free, one-token probe"
    );

    for (const testConnection of [
      testAIProviderConnection,
      electronProvider.testProviderConnection
    ]) {
      let upstreamCalls = 0;
      await assert.rejects(
        testConnection({
          baseUrl: "http://attacker.example/v1",
          model: "test-model",
          apiKey: "test-key-never-log",
          fetchImpl: async () => {
            upstreamCalls += 1;
            return Response.json({ ok: true });
          }
        }),
        (error: unknown) => connectionErrorCode(error) === "insecure_base_url",
        "an unsafe Base URL is rejected by the final request boundary"
      );
      assert.equal(upstreamCalls, 0, "unsafe Base URLs cannot reach the injected upstream transport");

      let requestBody = "";
      await testConnection({
        baseUrl: "https://api.example.com/v1",
        model: "test-model",
        apiKey: "test-key-never-log",
        fetchImpl: async (_input, init) => {
          upstreamCalls += 1;
          assert.equal(init?.redirect, "error", "direct HTTPS calls use the same no-redirect policy");
          requestBody = String(init?.body ?? "");
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key-never-log");
          return Response.json({ choices: [{ message: { content: "OK" } }] });
        }
      });
      assert.deepEqual(JSON.parse(requestBody), {
        model: "test-model",
        messages: [{ role: "user", content: "Reply with exactly OK." }],
        stream: false,
        temperature: 0,
        max_tokens: 1
      });
      assert.doesNotMatch(requestBody, /test-key-never-log|lyrics|歌词/i);
      assert.equal(upstreamCalls, 1);

      await assert.rejects(
        testConnection({
          baseUrl: "https://api.example.com/v1",
          model: "test-model",
          apiKey: "test-key-never-log",
          fetchImpl: async () => Response.json({
            error: { message: "provider echoed test-key-never-log" }
          }, { status: 401 })
        }),
        (error: unknown) => {
          const diagnostic = connectionErrorDiagnostic(error);
          assert.doesNotMatch(diagnostic, /test-key-never-log/);
          assert.match(diagnostic, /\[redacted\]/);
          return connectionErrorCode(error) === "provider_error";
        },
        "provider diagnostics cannot reflect the API key into the UI"
      );

      await assert.rejects(
        testConnection({
          baseUrl: "https://api.example.com/v1",
          model: "test-model",
          apiKey: "test-key-never-log",
          timeoutMs: 10,
          fetchImpl: abortAwarePendingFetch
        }),
        (error: unknown) => connectionErrorCode(error) === "timeout",
        "the connection probe has its own strict timeout"
      );

      const userController = new AbortController();
      userController.abort(new Error("fixture cancellation"));
      await assert.rejects(
        testConnection({
          baseUrl: "https://api.example.com/v1",
          model: "test-model",
          apiKey: "test-key-never-log",
          signal: userController.signal,
          fetchImpl: abortAwarePendingFetch
        }),
        (error: unknown) => connectionErrorCode(error) === "cancelled",
        "user cancellation is distinct from timeout"
      );
    }

    await testConnectionResponseContracts();

    console.log(JSON.stringify({
      ok: true,
      transportPolicyCases: acceptedHttpLoopbackUrls.length + rejectedRemoteHttpUrls.length + 6
    }, null, 2));
  }

  function captureThrownMessage(fn: () => unknown) {
    try {
      fn();
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  function connectionErrorCode(error: unknown) {
    if (error instanceof AIProviderConnectionError) return error.code;
    if (error && typeof error === "object" && "connectionTestCode" in error) {
      return String(error.connectionTestCode);
    }
    if (error && typeof error === "object" && "code" in error && error.code === "response_too_large") {
      return "response_too_large";
    }
    return "";
  }

  function connectionErrorDiagnostic(error: unknown) {
    if (error instanceof AIProviderConnectionError) return error.diagnostic ?? "";
    if (error && typeof error === "object" && "diagnostic" in error) {
      return String(error.diagnostic ?? "");
    }
    return "";
  }

  const abortAwarePendingFetch: typeof fetch = async (_input, init) => await new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

  async function testConnectionResponseContracts() {
    const completion = (message: unknown, finish_reason = "stop") => ({ choices: [{ message, finish_reason }] });
    const fixtures = [
      { name: "completion", body: completion({ content: "A" }) },
      { name: "empty-content", body: completion({ content: "" }, "length") },
      { name: "null-content", body: completion({ content: null }, "length") },
      { name: "reasoning", body: completion({ reasoning_content: "thinking" }, "length") },
      { name: "truncated-message", body: completion({}, "length") },
      { name: "refusal", body: completion({ content: null, refusal: "Cannot comply" }) },
      { name: "html", text: "<!doctype html><title>Dashboard</title>", code: "invalid_response" },
      { name: "malformed-json", text: "{broken", code: "invalid_response" },
      { name: "empty", text: "", status: 204, code: "invalid_response" },
      { name: "json-null", body: null, code: "invalid_response" },
      { name: "json-array", body: [], code: "invalid_response" },
      { name: "unrelated-json", body: { ok: true }, code: "invalid_response" },
      { name: "empty-choices", body: { choices: [] }, code: "invalid_response" },
      { name: "object-choices", body: { choices: { 0: { message: { content: "OK" } } } }, code: "invalid_response" },
      { name: "null-choice", body: { choices: [null] }, code: "invalid_response" },
      { name: "stream-delta", body: { choices: [{ delta: { content: "OK" } }] }, code: "invalid_response" },
      { name: "string-message", body: completion("OK"), code: "invalid_response" },
      { name: "empty-message", body: completion({}), code: "invalid_response" },
      { name: "wrong-content-type", body: completion({ content: 123 }), code: "invalid_response" },
      { name: "error-json", body: { error: { message: "Invalid model" } }, code: "provider_error" },
      { name: "error-string", body: { error: "Invalid model" }, code: "provider_error" },
      { name: "error-with-completion", body: { ...completion({ content: "OK" }), error: {} }, code: "provider_error" },
      { name: "unauthorized", body: { error: { message: "Invalid key" } }, status: 401, code: "provider_error" },
      { name: "echoed-secret", body: { error: { message: "Rejected fake-contract-secret\n" + "x".repeat(600) } }, code: "provider_error" },
      { name: "secret-at-limit", text: "x".repeat(280) + "fake-contract-secret", status: 401, code: "provider_error" },
      { name: "oversized-response", text: "x".repeat(65537), code: "response_too_large" }
    ];
    let upstreamCalls = 0;
    const server = createServer((request, response) => {
      upstreamCalls += 1;
      request.resume();
      const fixture = fixtures.find((row) => request.url === `/${row.name}/chat/completions`);
      assert.ok(fixture);
      response.writeHead(fixture.status ?? 200, { "content-type": fixture.name === "html" ? "text/html" : "application/json" });
      response.end("text" in fixture ? fixture.text : JSON.stringify(fixture.body));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const originalOrigin = process.env.LYRICS_CARD_APP_ORIGIN;
    process.env.LYRICS_CARD_APP_ORIGIN = origin;
    try {
      for (const fixture of fixtures) {
        const settings = { baseUrl: `${origin}/${fixture.name}`, model: "test-model", apiKey: "fake-contract-secret" };
        for (const testConnection of [testAIProviderConnection, electronProvider.testProviderConnection]) {
          if (fixture.code) {
            await assert.rejects(testConnection(settings), (error: unknown) => {
              assert.equal(connectionErrorCode(error), fixture.code, fixture.name);
              assert.doesNotMatch(connectionErrorDiagnostic(error), /fake-contract-secret/);
              assert.doesNotMatch(connectionErrorDiagnostic(error), /fake-/);
              assert.ok(connectionErrorDiagnostic(error).length <= 300);
              return true;
            });
          } else {
            assert.equal(await testConnection(settings), true, fixture.name);
          }
        }
        const response = await testConnectionRoute(new Request(`${origin}/api/ai/test-connection`, {
          method: "POST",
          headers: { origin, "x-lyrics-card-request": "1", "content-type": "application/json" },
          body: JSON.stringify({ settings })
        }));
        const result = await response.json();
        assert.equal(response.status, fixture.code ? 502 : 200, `${fixture.name}: route status`);
        if (fixture.code) {
          assert.equal(result.error.code, fixture.code, `${fixture.name}: route code`);
          assert.doesNotMatch(JSON.stringify(result), /fake-contract-secret/);
        } else {
          assert.deepEqual(result, { ok: true });
        }
      }
      const callsBeforeRejections = upstreamCalls;
      for (const headers of [
        { origin: "https://wrong.example", "x-lyrics-card-request": "1", "content-type": "application/json" },
        { origin, "content-type": "application/json" }
      ]) {
        const response = await testConnectionRoute(new Request(`${origin}/api/ai/test-connection`, {
          method: "POST", headers: headers as HeadersInit,
          body: JSON.stringify({ settings: { baseUrl: `${origin}/completion`, model: "test-model", apiKey: "fake-contract-secret" } })
        }));
        assert.equal(response.status, 403);
      }
      assert.equal(upstreamCalls, callsBeforeRejections, "rejected origins/markers never reach the provider");
      console.log(`Connection response contracts passed: ${fixtures.length} fixtures across Electron, TypeScript and Next route`);
    } finally {
      if (originalOrigin === undefined) delete process.env.LYRICS_CARD_APP_ORIGIN;
      else process.env.LYRICS_CARD_APP_ORIGIN = originalOrigin;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }

  await main();
});

test("ai-settings-save-controller", async () => {
  type Deferred = {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
  };

  type SaveRequest = {
    snapshot: SaveSnapshot<string>;
    deferred: Deferred;
  };

  function createDeferred(): Deferred {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  function snapshot(signature: string): SaveSnapshot<string> {
    return { signature, value: signature };
  }

  function createHarness(initialSignature = "B") {
    // Deferred persistence lets each test choose completion order and reproduce
    // stale-success and stale-failure races deterministically.
    const requests: SaveRequest[] = [];
    const states: SaveState[] = [];
    const persistedCallbacks: Array<{ signature: string; isLatest: boolean }> = [];
    let backendSignature = initialSignature;
    let activeRequests = 0;
    let maxActiveRequests = 0;

    const controller = createLatestSaveController<string, string>({
      persist: async (nextSnapshot) => {
        const deferred = createDeferred();
        requests.push({ snapshot: nextSnapshot, deferred });
        activeRequests += 1;
        maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
        try {
          await deferred.promise;
          backendSignature = nextSnapshot.signature;
          return nextSnapshot.signature;
        } finally {
          activeRequests -= 1;
        }
      },
      onStateChange: (state) => states.push(state),
      onPersisted: (_result, savedSnapshot, isLatest) => {
        persistedCallbacks.push({ signature: savedSnapshot.signature, isLatest });
      }
    });
    controller.resetPersisted(snapshot(initialSignature));

    return {
      controller,
      requests,
      states,
      persistedCallbacks,
      getBackendSignature: () => backendSignature,
      getMaxActiveRequests: () => maxActiveRequests
    };
  }

  async function waitForRequestCount(requests: SaveRequest[], expected: number) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (requests.length >= expected) return;
      await Promise.resolve();
    }
    assert.fail(`Expected ${expected} save requests, received ${requests.length}`);
  }

  async function testRestoringPersistedValueDuringInflightSave() {
    const harness = createHarness("B");
    harness.controller.setDesired(snapshot("A"));
    assert.equal(harness.controller.getState().status, "pending");

    const drain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 1);
    assert.equal(harness.requests[0].snapshot.signature, "A");

    harness.controller.setDesired(snapshot("B"));
    const stateCountAfterRestore = harness.states.length;
    assert.equal(harness.controller.getState().status, "saving");

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.equal(harness.getBackendSignature(), "A");
    assert.equal(harness.requests[1].snapshot.signature, "B");
    assert.equal(harness.controller.getState().status, "saving");
    assert.equal(harness.states.slice(stateCountAfterRestore).includes("saved"), false);
    assert.deepEqual(harness.persistedCallbacks, [{ signature: "A", isLatest: false }]);

    harness.requests[1].deferred.resolve();
    await drain;
    assert.equal(harness.getBackendSignature(), "B");
    assert.equal(harness.controller.getState().status, "saved");
    assert.equal(harness.getMaxActiveRequests(), 1);
    assert.deepEqual(harness.persistedCallbacks, [
      { signature: "A", isLatest: false },
      { signature: "B", isLatest: true }
    ]);
  }

  async function testCloseFlushKeepsReconciliationAlive() {
    const harness = createHarness("B");
    harness.controller.setDesired(snapshot("A"));
    const initialDrain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 1);

    harness.controller.setDesired(snapshot("B"));
    const closeDrain = harness.controller.flushLatest();
    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.equal(harness.requests[1].snapshot.signature, "B");
    assert.equal(harness.controller.getState().status, "saving");

    harness.requests[1].deferred.resolve();
    await Promise.all([initialDrain, closeDrain]);
    assert.equal(harness.getBackendSignature(), "B");
    assert.equal(harness.controller.getState().status, "saved");
    assert.equal(harness.getMaxActiveRequests(), 1);
  }

  async function testStaleFailureStillReplaysLatestValue() {
    const harness = createHarness("B");
    harness.controller.setDesired(snapshot("A"));
    const drain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 1);
    harness.controller.setDesired(snapshot("B"));

    harness.requests[0].deferred.reject(new Error("response lost"));
    await waitForRequestCount(harness.requests, 2);
    assert.equal(harness.requests[1].snapshot.signature, "B");
    assert.equal(harness.controller.getState().status, "saving");

    harness.requests[1].deferred.resolve();
    await drain;
    assert.equal(harness.getBackendSignature(), "B");
    assert.equal(harness.controller.getState().status, "saved");
  }

  async function testLatestSlotSkipsObsoleteIntermediateValues() {
    const harness = createHarness("B");
    harness.controller.setDesired(snapshot("A"));
    const drain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 1);
    harness.controller.setDesired(snapshot("C"));
    harness.controller.setDesired(snapshot("D"));

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.deepEqual(harness.requests.map((request) => request.snapshot.signature), ["A", "D"]);
    harness.requests[1].deferred.resolve();
    await drain;
    assert.equal(harness.getBackendSignature(), "D");
    assert.equal(harness.controller.getState().status, "saved");
  }

  async function testLatestFailureStopsUntilExplicitRetry() {
    const harness = createHarness("B");
    harness.controller.setDesired(snapshot("A"));
    const failedDrain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 1);
    harness.requests[0].deferred.reject(new Error("save failed"));
    await failedDrain;
    assert.equal(harness.controller.getState().status, "error");
    assert.equal(harness.requests.length, 1);

    const retryDrain = harness.controller.flushLatest();
    await waitForRequestCount(harness.requests, 2);
    harness.requests[1].deferred.resolve();
    await retryDrain;
    assert.equal(harness.getBackendSignature(), "A");
    assert.equal(harness.controller.getState().status, "saved");
  }

  async function main() {
    await testRestoringPersistedValueDuringInflightSave();
    await testCloseFlushKeepsReconciliationAlive();
    await testStaleFailureStillReplaysLatestValue();
    await testLatestSlotSkipsObsoleteIntermediateValues();
    await testLatestFailureStopsUntilExplicitRetry();

    console.log(JSON.stringify({ ok: true, aiSettingsSaveControllerTests: 5 }, null, 2));
  }

  await main();
});

test("netease-search-normalize", async () => {
  function rawSearchSong(id: number, name: string, artists: string[]) {
    return {
      id,
      name,
      ar: artists.map((artist) => ({ name: artist })),
      al: { name: `Album ${id}` }
    };
  }

  // Keep legacy and current upstream payload shapes covered because NetEase has
  // shipped both field conventions in otherwise successful responses.
  const legacyShape = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          {
            id: 186016,
            name: "晴天",
            artists: [{ name: "周杰伦" }],
            album: { name: "叶惠美", picUrl: "https://example.com/a.jpg" },
            duration: 269000
          }
        ]
      }
    },
    8
  );

  assert.equal(legacyShape.length, 1);
  assert.equal(legacyShape[0].id, "186016");
  assert.equal(legacyShape[0].title, "晴天");
  assert.equal(legacyShape[0].artist, "周杰伦");
  assert.deepEqual(legacyShape[0].artists, ["周杰伦"]);
  assert.equal(legacyShape[0].album, "叶惠美");
  assert.equal(legacyShape[0].durationMs, 269000);
  assert.equal(legacyShape[0].coverUrl, "https://example.com/a.jpg");
  assert.equal(legacyShape[0].pageUrl, "https://music.163.com/song?id=186016");

  const modernShape = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          {
            id: "123",
            name: "Song",
            ar: [{ name: "Artist A" }, { name: "Artist B" }],
            al: { name: "Album", blurPicUrl: "https://example.com/blur.jpg" },
            dt: 1000
          },
          { name: "Missing ID" },
          { id: 456 }
        ]
      }
    },
    8
  );

  assert.equal(modernShape.length, 1);
  assert.equal(modernShape[0].artist, "Artist A / Artist B");
  assert.equal(modernShape[0].durationMs, 1000);
  assert.equal(modernShape[0].coverUrl, "https://example.com/blur.jpg");

  const limited = normalizeNeteaseSearchSongs(
    { result: { songs: [{ id: 1, name: "A" }, { id: 2, name: "B" }] } },
    1
  );
  assert.equal(limited.length, 1);

  const canonicalRanking = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(101, "晴天", ["周杰伦-", "A-LNK"]),
          rawSearchSong(102, "晴天", ["周杰伦."]),
          rawSearchSong(103, "晴天（正式版）", ["周杰伦、"]),
          rawSearchSong(186016, "晴天", ["周杰伦"]),
          rawSearchSong(104, "晴天", ["周杰伦、"]),
          rawSearchSong(105, "晴天", ["周杰伦", "A-LNK"])
        ]
      }
    },
    6,
    "晴天 周杰伦"
  );
  assert.equal(canonicalRanking[0].id, "186016");
  assert.deepEqual(
    canonicalRanking.map((song) => song.id),
    ["186016", "105", "101", "102", "104", "103"]
  );

  const unicodeRanking = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(201, "Café", ["THE BAND."]),
          rawSearchSong(202, "Ｃａｆｅ\u0301", ["The  Band"])
        ]
      }
    },
    2,
    "  Café   THE BAND  "
  );
  assert.equal(unicodeRanking[0].id, "202");
  assert.deepEqual(
    unicodeRanking.map((song) => song.id),
    ["202", "201"]
  );

  const versionCandidates = [
    rawSearchSong(301, "Orbit", ["Artist"]),
    rawSearchSong(302, "Orbit (Acoustic)", ["Artist"]),
    rawSearchSong(303, "Orbit (Live)", ["Artist"])
  ];
  assert.equal(
    normalizeNeteaseSearchSongs({ result: { songs: versionCandidates } }, 3, "Orbit Artist")[0].id,
    "301"
  );
  assert.equal(
    normalizeNeteaseSearchSongs({ result: { songs: versionCandidates } }, 3, "Orbit (Live) Artist")[0]
      .id,
    "303"
  );

  const multiArtistRanking = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(401, "Duet", ["Artist A"]),
          rawSearchSong(402, "Duet", ["Artist A", "Artist B."]),
          rawSearchSong(403, "Duet", ["Artist A", "Artist B"])
        ]
      }
    },
    3,
    "Artist B / DUET / Artist A"
  );
  assert.deepEqual(
    multiArtistRanking.map((song) => song.id),
    ["403", "401", "402"]
  );

  const artistOnlyRanking = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(501, "First", ["Artist A."]),
          rawSearchSong(502, "Second", ["Artist A", "Artist B"]),
          rawSearchSong(503, "Third", ["Artist A"])
        ]
      }
    },
    3,
    " artist a "
  );
  assert.deepEqual(
    artistOnlyRanking.map((song) => song.id),
    ["503", "502", "501"]
  );

  const titleOnlyRanking = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(601, "Orbit (Live)", ["First"]),
          rawSearchSong(602, "Orbit", ["Second"]),
          rawSearchSong(603, "Orbit", ["Third"])
        ]
      }
    },
    3,
    " orbit "
  );
  assert.deepEqual(
    titleOnlyRanking.map((song) => song.id),
    ["602", "603", "601"]
  );

  const weakFallback = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(701, "Alpha", ["One"]),
          rawSearchSong(702, "Beta", ["Two"]),
          rawSearchSong(703, "Gamma", ["Three"])
        ]
      }
    },
    3,
    "no semantic overlap"
  );
  assert.deepEqual(
    weakFallback.map((song) => song.id),
    ["701", "702", "703"]
  );

  const rankedThenLimited = normalizeNeteaseSearchSongs(
    {
      result: {
        songs: [
          rawSearchSong(801, "Other", ["Else"]),
          rawSearchSong(802, "晴天", ["周杰伦."]),
          rawSearchSong(803, "晴天", ["周杰伦"]),
          rawSearchSong(804, "晴天 (Live)", ["周杰伦"])
        ]
      }
    },
    2,
    "晴天 周杰伦"
  );
  assert.deepEqual(
    rankedThenLimited.map((song) => song.id),
    ["803", "802"]
  );

  const lyrics = normalizeNeteaseLyrics({
    lrc: {
      lyric: "[ar:周杰伦]\n[ti:晴天]\n[00:01.00]故事的小黄花\n[00:02.12][00:03.12]从出生那年就飘着"
    }
  });
  assert.equal(lyrics, "故事的小黄花\n从出生那年就飘着");

  const detail = normalizeNeteaseDetail(
    {
      songs: [
        {
          name: "晴天",
          artists: [{ name: "周杰伦" }],
          album: { name: "叶惠美", picUrl: "https://example.com/a.jpg" }
        }
      ]
    },
    "186016"
  );
  assert.equal(detail.source, "netease");
  assert.equal(detail.title, "晴天");
  assert.equal(detail.artist, "周杰伦");
  assert.equal(detail.album, "叶惠美");
  assert.equal(detail.originalUrl, buildNeteaseSongUrl("186016"));
  assert.equal(detail.finalUrl, buildNeteaseSongUrl("186016"));
  assert.equal(detail.parseMethod, "netease-search");

  async function testCandidatePool() {
    // Ranking may promote a strong canonical match, but weak matches must preserve
    // the provider's original order.
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    let requestedLimit = "";

    globalThis.fetch = (async (_input, init) => {
      fetchCalls += 1;
      const form = init?.body;
      assert.ok(form instanceof URLSearchParams);
      requestedLimit = form.get("limit") || "";
      assert.equal(form.get("s"), "晴天 周杰伦");
      assert.equal(form.get("offset"), "0");
      assert.equal(form.get("type"), "1");

      return Response.json({
        result: {
          songs: [
            rawSearchSong(901, "晴天", ["周杰伦."]),
            rawSearchSong(186016, "晴天", ["周杰伦"]),
            rawSearchSong(902, "Other", ["Else"])
          ]
        }
      });
    }) as typeof fetch;

    try {
      const results = await searchNeteaseSongs("晴天 周杰伦", 2);
      assert.equal(requestedLimit, "100");
      assert.deepEqual(
        results.map((song) => song.id),
        ["186016", "901"]
      );
      assert.equal(fetchCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  void testCandidatePool()
    .then(() => {
      console.log(JSON.stringify({ ok: true, neteaseSearchNormalizeTests: 40 }, null, 2));
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });

  // Boundary checks for unified LRC cleaning across LRCLIB, NetEase, and local audio imports.
  const boundaryLrc = [
    "[ar:周杰伦]",
    "[ti:晴天]",
    "[al:叶惠美]",
    "[by:LRC]",
    "[offset:+500]",
    "[length:04:29]",
    "[00:01.00][Chorus]",
    "[00:02.50] [合] Hello <00:03.00>world [00:03.50]again",
    "[00:04.00]你<00:04.20>好<00:04.50>世界",
    "[00:05.00]",
    "[00:06.00]",
    "[Verse 1]",
    "[00:07.12][00:08.12][男] 第一句",
    "[00:09.00][女] 第二句"
  ].join("\n");

  const expectedCleanedLrc = [
    "[Chorus]",
    "[合] Hello world again",
    "你好世界",
    "",
    "[Verse 1]",
    "[男] 第一句",
    "[女] 第二句"
  ].join("\n");

  assert.equal(stripLrcTimestamps(boundaryLrc), expectedCleanedLrc);

  const lrclibCandidate = rankLyricsCandidate(
    { trackName: "晴天", artistName: "周杰伦", syncedLyrics: boundaryLrc },
    "晴天",
    "周杰伦"
  );
  assert.ok(lrclibCandidate, "LRCLIB candidate with bracketed lyric markers should be ranked");
  assert.equal(lrclibCandidate.lyrics, expectedCleanedLrc);

  const neteaseBoundaryLyrics = normalizeNeteaseLyrics({ lrc: { lyric: boundaryLrc } });
  assert.equal(neteaseBoundaryLyrics, expectedCleanedLrc);

  function buildMp3WithUsltLyrics(title: string, lyricsText: string): ArrayBuffer {
    const toSynchsafe = (value: number) => [
      (value >> 21) & 0x7f,
      (value >> 14) & 0x7f,
      (value >> 7) & 0x7f,
      value & 0x7f
    ];
    const makeFrame = (id: string, payload: Buffer) => {
      const header = Buffer.alloc(10);
      header.write(id, 0, "ascii");
      header.writeUInt32BE(payload.length, 4);
      return Buffer.concat([header, payload]);
    };
    const tit2 = makeFrame("TIT2", Buffer.concat([Buffer.from([0x03]), Buffer.from(title, "utf8")]));
    const uslt = makeFrame(
      "USLT",
      Buffer.concat([Buffer.from([0x03]), Buffer.from("zho", "ascii"), Buffer.from([0x00]), Buffer.from(lyricsText, "utf8")])
    );
    const body = Buffer.concat([tit2, uslt]);
    const tagHeader = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, ...toSynchsafe(body.length)]);
    const mpegFrame = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...new Array(413).fill(0)]);
    const bytes = Buffer.concat([tagHeader, body, mpegFrame]);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  async function verifyLocalAudioBoundaryConsistency() {
    const previousOrigin = process.env.LYRICS_CARD_APP_ORIGIN;
    process.env.LYRICS_CARD_APP_ORIGIN = "http://localhost:3000";
    try {
    const form = new FormData();
    form.set("file", new File([buildMp3WithUsltLyrics("晴天", boundaryLrc)], "sample.mp3", { type: "audio/mpeg" }));
    const response = await parseLocalAudio(
      new Request("http://localhost:3000/api/parse-local-audio", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "x-lyrics-card-request": "1"
        },
        body: form
      })
    );
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok?: boolean; data?: { lyrics?: string } };
    assert.equal(payload.ok, true);
    assert.equal(payload.data?.lyrics, expectedCleanedLrc);
    } finally {
      if (previousOrigin === undefined) delete process.env.LYRICS_CARD_APP_ORIGIN;
      else process.env.LYRICS_CARD_APP_ORIGIN = previousOrigin;
    }
  }

  for (const file of ["lib/music-search/netease.ts", "app/api/parse-local-audio/route.ts"]) {
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /function\s+stripLrcTimestamps\b/,
      `${file} must reuse shared stripLrcTimestamps from lib/lyrics.ts`
    );
  }

  await verifyLocalAudioBoundaryConsistency();
});
