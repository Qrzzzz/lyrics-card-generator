"use client";

import { motion, useReducedMotion, type Transition } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { createEditorStore, EditorStoreContext, shallowEqual, useEditorSelector, type DeferredSurface } from "@/components/editor/editor-store";
import { useInterfaceTextSize } from "@/components/settings/useInterfaceTextSize";
import { EditorHeaderActions } from "@/components/editor/EditorHeader";
import {
  selectLyricEditorRootSlice,
  StoreDeferredExamplesAndHistory,
  StoreDeferredSettings,
  StoreEditorNotices,
  StorePreviewPane
} from "@/components/editor/EditorStoreSlices";
import { ExportCelebration } from "@/components/effects/ExportCelebration";
import { AppToast } from "@/components/feedback/AppToast";
import { editorRecoveryCopy } from "@/lib/editor-recovery-copy";
import { useToastQueue } from "@/components/feedback/useToastQueue";
import {
  DEFAULT_INSTRUMENTAL_TEXT,
  applyNewCardFooterDefaults
} from "@/components/editor/editor-defaults";
import { useEditorSteps } from "@/components/editor/useEditorSteps";
import {
  useEditorAiTranslation
} from "@/components/editor/hooks/useEditorAiTranslation";
import {
  useEditorActions
} from "@/components/editor/hooks/useEditorActions";
import { useEditorPreferences } from "@/components/editor/hooks/useEditorPreferences";
import { useEditorAutosave } from "@/components/editor/hooks/useEditorAutosave";
import { AppMotionProvider } from "@/components/motion/AppMotionProvider";
import { MotionPanel } from "@/components/motion/AppMotionProvider";
import {
  AutoWidthMeasurementHost,
  ExportCardHost,
  LandscapeLayoutMeasurementHost
} from "@/components/editor/CardOffscreenHosts";
import { SettingsStepper, type SettingsStep } from "@/components/editor/SettingsStepper";
import type { SettingsTabId } from "@/components/settings/settings-model";
import {
  useCoverPalette,
  useResolvedTextColor,
  useSongCoverObjectUrlLifecycle,
  useSyncedCoverProxy
} from "@/components/editor/hooks/useLyricEditorEffects";
import { resolveEditorThemeTokens } from "@/components/editor/resolveEditorThemeTokens";
import { useMeasuredAutoCanvasWidth } from "@/components/editor/hooks/useMeasuredCardLayout";
import { useMeasuredLandscapeLayout } from "@/components/editor/hooks/useMeasuredCardLayout";
import {
  getLiveExportCardValidation,
  useExportCardReadiness,
} from "@/components/editor/hooks/useExportCardReadiness";
import { ClickSpark } from "@/components/layout/ClickSpark";
import { DesktopTitleBar } from "@/components/layout/DesktopTitleBar";
import { DynamicAppBackground } from "@/components/layout/DynamicAppBackground";
import { createT } from "@/lib/i18n";
import { proxiedImageUrl } from "@/lib/image-utils";
import { DEFAULT_PALETTE } from "@/lib/palette-background";
import { settingsCopy } from "@/lib/settings/copy";
import { systemDialogCopy } from "@/lib/system-dialog-copy";
import { showSystemConfirm } from "@/lib/system-dialog";
import { resolveUiAccentColor } from "@/lib/settings/user-settings";
import { getExportPixelRatio } from "@/lib/settings/types";
import { resolveEffectiveUiThemeId } from "@/lib/settings/user-settings";
import type { AppState, Locale } from "@/lib/types";
import { cn } from "@/lib/utils";
import { snapshotAsAppState } from "@/lib/export-transaction";
import { resolveExportSafetyMessage } from "@/lib/export-transaction";
import { getExportLyricLineStatus } from "@/lib/lyrics-document";
import { reconcileLyricDocumentV2 } from "@/lib/lyrics-document";
import { hasCurrentLandscapePlan } from "@/lib/landscape-measurement-key";
import { EditorAILifecycle } from "@/lib/editor/ai-translation-orchestrator";
import { useStableEvent } from "@/components/editor/hooks/useStableEvent";
import type { AISettingsSummary } from "@/lib/ai/client";
import { hasAuthoredDocument } from "@/lib/editor/document-transactions";
import type {
  SettingsPersistenceIssue,
  SettingsPersistenceSource
} from "@/lib/settings/user-settings";

const surfaceTransition: Transition = {
  type: "spring",
  stiffness: 165,
  damping: 28,
  mass: 1.05,
  restDelta: 0.001
};

const reducedSurfaceTransition: Transition = {
  duration: 0.01
};

export function LyricEditor() {
  const [store] = useState(createEditorStore);
  const storeState = useEditorSelector(store, selectLyricEditorRootSlice, shallowEqual);
  const {
    doc: state,
    currentStep,
    activeSurface,
    landscapeLineLimitNoticeRevision,
    songLinkAutoParseVisitIntent,
    exportFormat,
    exportQuality,
    songInfoDraft,
    restoredSongInfoDraft
  } = storeState;
  const setState = useCallback((updater: SetStateAction<AppState>) => {
    store.dispatch({ type: "SET_DOC", updater });
  }, [store]);
  const newCardDefaultsAppliedRef = useRef(false);
  const {
    notices: toastNotices,
    announcement: toastAnnouncement,
    notify: showToast
  } = useToastQueue();
  const handleSettingsPersistenceIssueChange = useCallback((
    source: SettingsPersistenceSource,
    issue: SettingsPersistenceIssue | null
  ) => {
    store.dispatch({ type: "SET_PERSISTENCE_ISSUE", source, issue });
  }, [store]);
  const handleHistoryRecoveryNotice = useCallback((message: string) => {
    store.dispatch({ type: "SET_HISTORY_RECOVERY_MESSAGE", message });
  }, [store]);
  const exportCardRef = useRef<HTMLElement | null>(null);
  const autoWidthMeasurementRef = useRef<HTMLDivElement | null>(null);
  const landscapeMeasurementRef = useRef<HTMLDivElement | null>(null);
  const captureCardRef = useRef<HTMLElement | null>(null);
  const previewCardRef = useRef<HTMLElement | null>(null);
  const editorSurfaceRef = useRef<HTMLDivElement | null>(null);
  const examplesButtonRef = useRef<HTMLButtonElement | null>(null);
  const historyButtonRef = useRef<HTMLButtonElement | null>(null);
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const surfaceReturnFocusRef = useRef<HTMLButtonElement | null>(null);
  const [aiLifecycle] = useState(() => new EditorAILifecycle());
  const t = useMemo(() => createT(state.locale), [state.locale]);
  const systemShouldReduceMotion = useReducedMotion() ?? false;
  const isExamplesSurfaceOpen = activeSurface === "examples";
  const isHistorySurfaceOpen = activeSurface === "history";
  const isSettingsSurfaceOpen = activeSurface === "settings";
  const isEditorSurfaceActive = activeSurface === "editor";

  // Keep resolved style reference stable across lyric-only edits so background layers stay memoized.
  const resolvedLandscapePlan = hasCurrentLandscapePlan(state) ? state.style.landscapePlan : undefined;
  const resolvedPalette = state.palette ?? DEFAULT_PALETTE;
  const resolvedStyle = useMemo(
    () => ({
      ...state.style,
      landscapePlan: resolvedLandscapePlan,
      extractedPalette: resolvedPalette
    }),
    [state.style, resolvedLandscapePlan, resolvedPalette]
  );

  // Inject the resolved palette into render/export state without mutating the editable document.
  const parsedState = useMemo(
    () => ({
      ...state,
      style: resolvedStyle
    }),
    [state, resolvedStyle]
  );
  const landscapeCandidateLineStatus = useMemo(() => getExportLyricLineStatus({
    lyricDocument: reconcileLyricDocumentV2(
      state.lyricDocument,
      state.lyrics,
      state.style.translationText
    ),
    translationEnabled: state.style.translationEnabled,
    contentMode: state.style.contentMode,
    layoutMode: "landscape"
  }), [
    state.lyricDocument,
    state.lyrics,
    state.style.contentMode,
    state.style.translationEnabled,
    state.style.translationText
  ]);
  const landscapeLineLimitNotice = useMemo(() => (
    landscapeLineLimitNoticeRevision === null || landscapeCandidateLineStatus.canExport
      ? null
      : {
          revision: landscapeLineLimitNoticeRevision,
          total: landscapeCandidateLineStatus.totalLineCount,
          max: landscapeCandidateLineStatus.maxLineCount
        }
  ), [landscapeCandidateLineStatus, landscapeLineLimitNoticeRevision]);
  const coverForPalette = state.song.proxiedCoverUrl || proxiedImageUrl(state.song.coverUrl);
  const canFetchLyrics = Boolean(state.song.originalUrl && state.song.title.trim());

  const applyLocale = useCallback((locale: Locale) => {
    setState((current) => {
      const previousDefaultInstrumentalTexts = Object.values(DEFAULT_INSTRUMENTAL_TEXT);
      const shouldUpdateInstrumentalText = previousDefaultInstrumentalTexts.includes(current.style.instrumentalText);

      return {
        ...current,
        locale,
        style: {
          ...current.style,
          instrumentalText: shouldUpdateInstrumentalText ? DEFAULT_INSTRUMENTAL_TEXT[locale] : current.style.instrumentalText
        }
      };
    });
  }, []);

  const openSurface = useCallback((surface: DeferredSurface, settingsTab?: SettingsTabId) => {
    store.dispatch({ type: "OPEN_SURFACE", surface, settingsTab });
  }, [store]);
  const openExamples = useCallback(() => openSurface("examples"), [openSurface]);
  const openHistory = useCallback(() => openSurface("history"), [openSurface]);
  const openSettings = useCallback((tab?: SettingsTabId) => openSurface("settings", tab), [openSurface]);

  const closeSurface = useCallback((button: HTMLButtonElement | null) => {
    surfaceReturnFocusRef.current = button;
    store.dispatch({ type: "CLOSE_SURFACE" });
  }, [store]);
  const closeExamples = useCallback(() => closeSurface(examplesButtonRef.current), [closeSurface]);
  const closeHistory = useCallback(() => closeSurface(historyButtonRef.current), [closeSurface]);
  const closeSettings = useCallback(() => closeSurface(settingsButtonRef.current), [closeSurface]);
  const dismissLandscapeLineLimitNotice = useCallback(() => {
    store.dispatch({ type: "DISMISS_LANDSCAPE_NOTICE" });
  }, [store]);
  const handleSongInfoDraftChange = useCallback(
    (draft: AppState["song"] | undefined) => store.dispatch({ type: "SET_SONG_INFO_DRAFT", draft }),
    [store]
  );
  const handleFontSchemePreviewChange = useCallback(
    (preview: Parameters<typeof store.dispatch>[0] extends never ? never : AppState["style"]["fontScheme"] | null) =>
      store.dispatch({ type: "SET_FONT_SCHEME_PREVIEW", preview: preview ?? null }),
    [store]
  );
  const handleExportFormatChange = useCallback(
    (format: typeof exportFormat) => store.dispatch({ type: "SET_EXPORT_FORMAT", format }),
    [store]
  );
  const handleExportQualityChange = useCallback(
    (quality: typeof exportQuality) => store.dispatch({ type: "SET_EXPORT_QUALITY", quality }),
    [store]
  );
  const handleNavigationBlocked = useCallback(
    (message: string) => showToast(message, "warning"),
    [showToast]
  );

  useSyncedCoverProxy(state, setState);
  useCoverPalette(coverForPalette, setState);
  useResolvedTextColor(state, setState);
  const autoWidthReadiness = useMeasuredAutoCanvasWidth(state, setState, autoWidthMeasurementRef);
  const landscapeLayoutReadiness = useMeasuredLandscapeLayout(state, setState, landscapeMeasurementRef);
  const {
    store: exportReadinessStore,
    lineStatus: exportLineStatus
  } = useExportCardReadiness({
    state: parsedState,
    setState,
    exportCardRef,
    isAutoWidthStable: autoWidthReadiness.isStable && landscapeLayoutReadiness.isStable
  });
  useEffect(() => {
    if (landscapeLineLimitNoticeRevision !== null && landscapeCandidateLineStatus.canExport) {
      store.dispatch({ type: "DISMISS_LANDSCAPE_NOTICE" });
    }
  }, [landscapeCandidateLineStatus.canExport, landscapeLineLimitNoticeRevision]);
  const {
    userSettings,
    systemDark,
    isDesktopShell,
    preferencesLoaded,
    previewUserSettings,
    commitUserSettings: updateUserSettings,
    setLocale
  } = useEditorPreferences({
    currentLocale: state.locale,
    applyLocale
  });
  const shouldReduceMotion = userSettings.reduceMotionEnabled || systemShouldReduceMotion;
  useInterfaceTextSize(userSettings.uiTextSize);
  const activeSurfaceTransition = shouldReduceMotion ? reducedSurfaceTransition : surfaceTransition;
  const resolvedAccentColor = resolveUiAccentColor({
    settings: userSettings,
    palette: state.palette
  });
  const effectiveUiThemeId = resolveEffectiveUiThemeId(userSettings, systemDark);
  const exportPixelRatio = getExportPixelRatio(exportQuality);

  useEffect(() => {
    if (!preferencesLoaded || newCardDefaultsAppliedRef.current) return;
    newCardDefaultsAppliedRef.current = true;
    setState((current) => hasAuthoredDocument(current)
      ? current
      : applyNewCardFooterDefaults(current, userSettings));
  }, [preferencesLoaded, userSettings]);

  const autosaveView = useMemo(() => ({ step: currentStep, exportFormat, exportQuality, songInfoDraft }),
    [currentStep, exportFormat, exportQuality, songInfoDraft]);
  const autosave = useEditorAutosave({
    state, view: autosaveView,
    enabled: preferencesLoaded ? isDesktopShell && userSettings.importHistoryLimit !== "none" : undefined,
    onRestore: (restored, view) => {
      newCardDefaultsAppliedRef.current = true;
      store.dispatch({
        type: "RESTORE_AUTOSAVE",
        doc: restored,
        step: view.step,
        exportFormat: view.exportFormat,
        exportQuality: view.exportQuality,
        songInfoDraft: view.songInfoDraft
      });
    }
  });

  const {
    celebrationKey,
    isCompleteExporting,
    activeOutputAction,
    clearTransitionKey,
    activeExportSnapshot,
    outputFailure,
    retryOutput,
    documentRevision,
    createSongLinkAutoParseVisitIntent,
    beginSongImport,
    clearAllContent,
    handleStyleChange: applyStyleChange,
    beginAITranslation,
    getCurrentDocumentSnapshot,
    applyAIPartial,
    commitAITranslation,
    setUrl,
    applyParsedSong,
    applyLocalAudio,
    applySearchedSong,
    saveSongInfo,
    setSong,
    setLyrics,
    setTranslationEnabled,
    setTranslationText,
    setLyricsDocument,
    applyFetchedLyrics,
    loadExample,
    reimportHistory,
    handleHistoryRecordRemoved,
    handleHistoryCleared,
    completeAndExport,
    copyImageToClipboard,
    flushRemoteHistory
  } = useEditorActions({
    autosave,
    parsedState,
    setState,
    cardRef: captureCardRef,
    exportPixelRatio,
    exportFormat,
    getExportBlockMessage: (snapshot) => {
      const validationState = snapshot ? snapshotAsAppState(snapshot, parsedState) : parsedState;
      const validation = getLiveExportCardValidation(
        validationState,
        snapshot ? captureCardRef.current : exportCardRef.current,
        snapshot ? true : autoWidthReadiness.isStable && landscapeLayoutReadiness.isStable
      );
      return validation.blockingReason
        ? resolveExportSafetyMessage(validation.blockingReason, validation.lineStatus.totalLineCount, t, validation.lineStatus.maxLineCount)
        : undefined;
    },
    exampleLoadedMessage: settingsCopy[state.locale].exampleLoaded,
    clearAlreadyEmptyMessage: settingsCopy[state.locale].clearAlreadyEmpty,
    exportBusyMessage: t("exportBusy"),
    exportFailedMessage: t("exportFailed"),
    copyImageSuccessMessage: t("imageCopied"),
    copyImageFailedMessage: t("copyImageFailed"),
    exportImageTooLargeMessage: t("exportImageTooLarge"),
    confirmReplaceDocument: () => {
      const dialogCopy = systemDialogCopy[state.locale];
      return showSystemConfirm({
        type: "warning",
        title: dialogCopy.appTitle,
        message: dialogCopy.replaceDocumentTitle,
        detail: t("replaceDocumentConfirm"),
        confirmLabel: dialogCopy.replace,
        cancelLabel: dialogCopy.cancel
      });
    },
    confirmClearDocument: () => {
      const copy = editorRecoveryCopy[state.locale];
      return showSystemConfirm({
        type: "warning", title: systemDialogCopy[state.locale].appTitle,
        message: copy.clearTitle, detail: copy.clearDetail,
        confirmLabel: copy.clear, cancelLabel: systemDialogCopy[state.locale].cancel
      });
    },
    onNotify: showToast,
    onCloseExamples: closeExamples,
    onCloseHistory: closeHistory,
    onClearTransientState: () => store.dispatch({ type: "CLEAR_TRANSIENT" }),
    aiLifecycle
  });

  useSongCoverObjectUrlLifecycle(
    state.song.coverUrl,
    activeExportSnapshot?.song.coverUrl
  );

  useEffect(() => {
    store.dispatch({ type: "SET_EXPORT_FORMAT", format: userSettings.defaultExportFormat });
  }, [userSettings.defaultExportFormat]);

  useEffect(() => {
    store.dispatch({ type: "SET_EXPORT_QUALITY", quality: userSettings.defaultExportQuality });
  }, [userSettings.defaultExportQuality]);

  useEffect(() => {
    if (!isExamplesSurfaceOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        surfaceReturnFocusRef.current = examplesButtonRef.current;
        store.dispatch({ type: "CLOSE_SURFACE" });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isExamplesSurfaceOpen]);

  useEffect(() => {
    if (!isEditorSurfaceActive || !surfaceReturnFocusRef.current) return;
    // Return focus only after the editor surface is interactive again.
    const returnFocus = surfaceReturnFocusRef.current;
    surfaceReturnFocusRef.current = null;
    store.dispatch({ type: "RESET_REQUESTED_SETTINGS_TAB" });
    const frame = window.requestAnimationFrame(() => returnFocus.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [isEditorSurfaceActive]);

  const {
    aiCopy,
    aiSettings,
    isAITranslateOpen,
    isAITranslating,
    aiStreamingText,
    aiReasoningText,
    aiTranslationPhase,
    aiError,
    openAITranslate,
    closeAITranslate,
    translateWithAI,
    cancelAITranslation,
    setAISettings
  } = useEditorAiTranslation({
    locale: state.locale,
    lyrics: state.lyrics,
    aiLifecycle,
    beginAITranslation,
    getCurrentDocumentSnapshot,
    applyPartial: applyAIPartial,
    commitTerminal: commitAITranslation,
    onNotify: showToast,
    onRequireSettings: () => openSettings("ai")
  });

  function handleStyleChange(nextStyle: AppState["style"]) {
    if (
      (state.style.layoutMode ?? "portrait") !== "landscape" &&
      (nextStyle.layoutMode ?? "portrait") === "landscape"
    ) {
      const nextLandscapeStatus = getExportLyricLineStatus({
        lyricDocument: reconcileLyricDocumentV2(
          state.lyricDocument,
          state.lyrics,
          nextStyle.translationText
        ),
        translationEnabled: nextStyle.translationEnabled,
        contentMode: nextStyle.contentMode,
        layoutMode: "landscape"
      });
      if (!nextLandscapeStatus.canExport) {
        store.dispatch({ type: "BUMP_LANDSCAPE_NOTICE" });
        store.dispatch({ type: "CHANGE_STEP", step: 1 });
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLTextAreaElement>("[data-testid='lyrics-editor-original']")?.focus({ preventScroll: true });
        });
        return;
      }
    }
    applyStyleChange(nextStyle);
  }

  function changeEditorStep(nextStep: number) {
    store.dispatch({
      type: "CHANGE_STEP",
      step: nextStep,
      autoParseVisitIntent: nextStep === 0 && currentStep !== 0 ? createSongLinkAutoParseVisitIntent() : undefined
    });
  }

  const settingsSteps: SettingsStep[] = useEditorSteps({
    restoredSongInfoDraft,
    onSongInfoDraftChange: handleSongInfoDraftChange,
    state,
    t,
    canFetchLyrics,
    themeColor: resolvedAccentColor,
    isExporting: isCompleteExporting,
    activeOutputAction,
    exportReadinessStore,
    outputFailure,
    exportFormat,
    exportQuality,
    lyricsLayout: {
      lineStatus: exportLineStatus,
      landscapeLineLimitNotice,
      onDismissLandscapeLineLimitNotice: dismissLandscapeLineLimitNotice
    },
    documentRevision,
    songLinkAutoParseVisitIntent,
    ai: {
      isOpen: isAITranslateOpen,
      isTranslating: isAITranslating,
      streamingText: aiStreamingText,
      reasoningText: aiReasoningText,
      phase: aiTranslationPhase,
      error: aiError,
      defaultStyle: aiSettings.defaultStyle,
      reasoningEnabled: aiSettings.reasoningEnabled,
      promptLibrary: aiSettings.promptLibrary
    },
    handlers: {
      onUrlChange: setUrl,
      onBeginSongImport: beginSongImport,
      onSearchedSongResolved: applySearchedSong,
      onSongParsed: applyParsedSong,
      onLocalAudioParsed: applyLocalAudio,
      onSaveSongInfo: saveSongInfo,
      onSongChange: setSong,
      onUseFetchedLyrics: applyFetchedLyrics,
      onLyricsChange: setLyrics,
      onTranslationEnabledChange: setTranslationEnabled,
      onTranslationTextChange: setTranslationText,
      onLyricsDocumentChange: setLyricsDocument,
      onOpenAiTranslate: openAITranslate,
      onCloseAiTranslate: closeAITranslate,
      onCancelAiTranslate: cancelAITranslation,
      onConfirmAiTranslate: translateWithAI,
      onStyleChange: handleStyleChange,
      onFontSchemePreviewChange: handleFontSchemePreviewChange,
      onExportFormatChange: handleExportFormatChange,
      onExportQualityChange: handleExportQualityChange,
      onExport: completeAndExport,
      onCopyImage: copyImageToClipboard,
      onRetryOutput: retryOutput
    }
  });
  const loadExampleEvent = useStableEvent(loadExample);
  const reimportHistoryEvent = useStableEvent(reimportHistory);
  const flushRemoteHistoryEvent = useStableEvent(flushRemoteHistory);
  const recordRemovedEvent = useStableEvent(handleHistoryRecordRemoved);
  const historyClearedEvent = useStableEvent(handleHistoryCleared);
  const localeChangeEvent = useStableEvent(setLocale);
  const settingsPreviewEvent = useStableEvent(previewUserSettings);
  const settingsChangeEvent = useStableEvent(updateUserSettings);
  const settingsSavedEvent = useStableEvent((settings: AISettingsSummary, message?: string) => {
    setAISettings(settings);
    showToast(message || aiCopy.settingsSaved, "success");
  });
  const activeSettingsStep = settingsSteps[currentStep] ?? settingsSteps[0];
  const activePresentation = activeSettingsStep?.presentation ?? "preview-workbench";
  const isLyricsWorkspace = activePresentation === "lyrics-workspace";
  const showVisiblePreview = activePresentation === "preview-workbench";

  const retryAutosaveEvent = useStableEvent(() => {
    void autosave.retry().catch(() => undefined);
  });
  const { resolvedThemeTokens, customThemeTokens } = useMemo(
    () =>
      resolveEditorThemeTokens({
        userSettings,
        systemDark,
        palette: state.palette
      }),
    [userSettings, systemDark, state.palette]
  );

  return (
    <EditorStoreContext.Provider value={store}>
    <AppMotionProvider reduceMotion={userSettings.reduceMotionEnabled} ready={preferencesLoaded}>
      <div
        className="app-shell min-h-screen"
        aria-busy={!preferencesLoaded}
        data-preferences-loaded={preferencesLoaded ? "true" : "false"}
        data-ui-theme={effectiveUiThemeId}
        data-ui-text-size={userSettings.uiTextSize}
        data-desktop-shell={isDesktopShell ? "true" : "false"}
        data-reduce-motion={!preferencesLoaded || shouldReduceMotion ? "true" : "false"}
        style={{
          "--app-font-family": userSettings.uiFontFamily || undefined,
          "--app-accent": resolvedAccentColor,
          ...resolvedThemeTokens,
          ...customThemeTokens
        } as unknown as React.CSSProperties}
      >
      <DesktopTitleBar locale={state.locale} titlebarStyle={userSettings.uiTitlebarStyle} autosaveStatus={autosave.status}
        onRetryAutosave={retryAutosaveEvent} />
      <DynamicAppBackground palette={state.palette} settings={userSettings} systemDark={systemDark} />
      <ClickSpark enabled={userSettings.sparkCursorEnabled} themeColor={resolvedAccentColor}>
        <main className="app-main-content lyric-editor-main relative z-10 min-h-screen px-4 py-5 sm:px-6 lg:px-8">
          <div className="lyric-editor-stage relative mx-auto min-w-0 max-w-[1520px] overflow-clip">
            <StoreDeferredExamplesAndHistory
              isDesktopShell={isDesktopShell}
              locale={state.locale}
              transition={activeSurfaceTransition}
              reduceMotion={shouldReduceMotion}
              onLoadExample={loadExampleEvent}
              onCloseExamples={closeExamples}
              onRecoveryNotice={handleHistoryRecoveryNotice}
              onCloseHistory={closeHistory}
              onReplay={reimportHistoryEvent}
              onNotify={showToast}
              onRecordRemoved={recordRemovedEvent}
              onHistoryCleared={historyClearedEvent}
              onBeforeTransfer={flushRemoteHistoryEvent}
            />

            <motion.div
              ref={editorSurfaceRef}
              data-testid="editor-surface"
              data-surface-work="running"
              aria-hidden={!isEditorSurfaceActive}
              className={cn(
                "relative z-10 h-full min-h-0",
                isLyricsWorkspace ? "overflow-hidden" : "overflow-y-auto",
                isEditorSurfaceActive ? "pointer-events-auto" : "pointer-events-none"
              )}
              animate={{
                x: isSettingsSurfaceOpen ? "-100%" : "0%",
                y: isExamplesSurfaceOpen || isHistorySurfaceOpen ? "100%" : "0%",
                opacity: isEditorSurfaceActive ? 1 : shouldReduceMotion ? 0 : 0.35,
                scale: isEditorSurfaceActive ? 1 : shouldReduceMotion ? 1 : 0.985
              }}
              initial={false}
              inert={!isEditorSurfaceActive || (isDesktopShell && !autosave.ready && autosave.status !== "error") ? true : undefined}
              transition={activeSurfaceTransition}
              onAnimationStart={() => {
                editorSurfaceRef.current?.setAttribute("data-surface-work", "running");
              }}
              onAnimationComplete={() => {
                if (isEditorSurfaceActive) {
                  editorSurfaceRef.current?.setAttribute("data-surface-work", "running");
                  // A returning preview must remeasure after its sliding surface reaches final geometry.
                  store.dispatch({ type: "BUMP_PREVIEW_MEASUREMENT" });
                } else {
                  // Decorative work is paused only after the editor is fully offscreen,
                  // so the existing exit pixels and timing remain unchanged.
                  editorSurfaceRef.current?.setAttribute("data-surface-work", "paused");
                }
              }}
            >
              <MotionPanel
                className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]"
                data-editor-presentation={activePresentation}
                data-lyrics-viewport-mode={isLyricsWorkspace ? "immersive" : undefined}
              >
                <SettingsStepper
                  pendingDraft={isDesktopShell && !autosave.ready}
                  notices={isDesktopShell && (
                    <StoreEditorNotices
                      locale={state.locale}
                      autosaveStatus={autosave.status}
                      autosaveReady={autosave.ready}
                      autosaveFailureCode={autosave.failureCode}
                      autosaveRestoredDraft={autosave.restoredDraft}
                      onRetryAutosave={autosave.retry}
                      onOpenHistory={openHistory}
                    />
                  )}
                  steps={settingsSteps}
                  currentStep={currentStep}
                  onStepChange={changeEditorStep}
                  backText={t("step.back")}
                  nextText={t("step.next")}
                  themeColor={resolvedAccentColor}
                  compactChrome
                  workbenchResizeLabel={t("step.resizeWorkbench")}
                  onNavigationBlocked={handleNavigationBlocked}
                  headerActions={
                    <EditorHeaderActions
                      locale={state.locale}
                      density="compact"
                      placement="stepper"
                      onOpenExamples={openExamples}
                      onOpenHistory={isDesktopShell ? openHistory : undefined}
                      onClearAll={clearAllContent}
                      onOpenSettings={openSettings}
                      examplesButtonRef={examplesButtonRef}
                      historyButtonRef={historyButtonRef}
                      settingsButtonRef={settingsButtonRef}
                    />
                  }
                  companionAside={
                    showVisiblePreview ? (
                      <StorePreviewPane
                        song={parsedState.song}
                        lyricDocument={parsedState.lyricDocument}
                        style={parsedState.style}
                        coverArtwork={parsedState.coverArtwork}
                        cardRef={previewCardRef}
                        clearTransitionKey={clearTransitionKey}
                        pressureEnabled={currentStep >= 2 && userSettings.previewMotionEnabled}
                        locale={state.locale}
                        t={t}
                      />
                    ) : activeSettingsStep?.aside
                  }
                />
              </MotionPanel>
            </motion.div>

            <ExportCardHost
              song={parsedState.song}
              lyricDocument={parsedState.lyricDocument}
              style={parsedState.style}
              coverArtwork={parsedState.coverArtwork}
              exportCardRef={exportCardRef}
              locale={parsedState.locale}
            />
            <AutoWidthMeasurementHost state={state} hostRef={autoWidthMeasurementRef} />
            <LandscapeLayoutMeasurementHost state={state} hostRef={landscapeMeasurementRef} />
            {/* Snapshot capture is isolated from both the visible preview and live readiness host. */}
            {activeExportSnapshot ? (
              <ExportCardHost
                song={activeExportSnapshot.song as AppState["song"]}
                lyricDocument={activeExportSnapshot.lyricDocument}
                style={activeExportSnapshot.style as AppState["style"]}
                coverArtwork={activeExportSnapshot.coverArtwork as AppState["coverArtwork"]}
                exportCardRef={captureCardRef}
                locale={activeExportSnapshot.locale}
                snapshotId={activeExportSnapshot.id}
              />
            ) : null}

            <StoreDeferredSettings
              locale={state.locale}
              userSettings={userSettings}
              isDesktopShell={isDesktopShell}
              transition={activeSurfaceTransition}
              onLocaleChange={localeChangeEvent}
              onUserSettingsPreview={settingsPreviewEvent}
              onUserSettingsChange={settingsChangeEvent}
              onClose={closeSettings}
              onSaved={settingsSavedEvent}
              onNotify={showToast}
              onPersistenceIssueChange={handleSettingsPersistenceIssueChange}
            />
          </div>
        </main>
      </ClickSpark>
      <AppToast notices={toastNotices} announcement={toastAnnouncement} />
        <ExportCelebration burstKey={celebrationKey} accentColor={resolvedAccentColor} />
      </div>
    </AppMotionProvider>
    </EditorStoreContext.Provider>
  );
}
