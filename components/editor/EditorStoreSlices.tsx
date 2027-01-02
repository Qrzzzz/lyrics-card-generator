"use client";

import { memo, useCallback, type ComponentProps, type RefObject } from "react";
import type { Transition } from "framer-motion";
import {
  shallowEqual,
  useEditorStore,
  useEditorStoreSelector,
  type EditorStoreState
} from "@/components/editor/editor-store";
import {
  DeferredExamplesSurface,
  DeferredHistorySurface,
  DeferredSettingsSurface
} from "@/components/editor/DeferredEditorSurfaces";
import { PreviewPane } from "@/components/editor/PreviewPane";
import { AppNotifications, type AppNotification } from "@/components/feedback/AppNotifications";
import type { AISettingsSummary } from "@/lib/ai/client";
import { editorAutosaveCopy } from "@/lib/editor-autosave-copy";
import type { AutosaveStatus } from "@/lib/editor-draft";
import type { ExampleLoadPayload } from "@/lib/examples";
import type { createT } from "@/lib/i18n";
import { importHistoryCopy } from "@/lib/import-history-copy";
import type { LyricDocumentV2 } from "@/lib/lyrics-document";
import { notificationCopy } from "@/lib/notification-copy";
import type { UserSettings } from "@/lib/settings/types";
import type {
  SettingsPersistenceIssue,
  SettingsPersistenceSource
} from "@/lib/settings/user-settings";
import type { CardStyle, CoverArtworkAnalysis, Locale, SongInfo } from "@/lib/types";

/**
 * Root LyricEditor subscribes only to document/navigation/export-option fields,
 * delegating preview toggles, font-scheme hover previews, deferred surface mount
 * state, and persistence/recovery notices to isolated store-connected slices.
 */
export function selectLyricEditorRootSlice(s: EditorStoreState) {
  return {
    doc: s.doc,
    currentStep: s.currentStep,
    activeSurface: s.activeSurface,
    landscapeLineLimitNoticeRevision: s.landscapeLineLimitNoticeRevision,
    songLinkAutoParseVisitIntent: s.songLinkAutoParseVisitIntent,
    exportFormat: s.exportFormat,
    exportQuality: s.exportQuality,
    songInfoDraft: s.songInfoDraft,
    restoredSongInfoDraft: s.restoredSongInfoDraft
  };
}

export const StorePreviewPane = memo(function StorePreviewPane({
  song,
  lyricDocument,
  style,
  coverArtwork,
  cardRef,
  clearTransitionKey,
  pressureEnabled,
  locale,
  t
}: {
  song: SongInfo;
  lyricDocument: LyricDocumentV2;
  style: CardStyle;
  coverArtwork?: CoverArtworkAnalysis;
  cardRef: RefObject<HTMLElement | null>;
  clearTransitionKey: number;
  pressureEnabled: boolean;
  locale: Locale;
  t: ReturnType<typeof createT>;
}) {
  const store = useEditorStore();
  const { isPreviewVisible, fontSchemePreview, previewMeasurementKey } = useEditorStoreSelector(
    (s) => ({
      isPreviewVisible: s.isPreviewVisible,
      fontSchemePreview: s.fontSchemePreview,
      previewMeasurementKey: s.previewMeasurementKey
    }),
    shallowEqual
  );
  const handlePreviewVisibleChange = useCallback(
    (updater: (visible: boolean) => boolean) => {
      store.dispatch({ type: "SET_PREVIEW_VISIBLE", updater });
    },
    [store]
  );

  return (
    <PreviewPane
      isPreviewVisible={isPreviewVisible}
      onPreviewVisibleChange={handlePreviewVisibleChange}
      song={song}
      lyricDocument={lyricDocument}
      style={style}
      coverArtwork={coverArtwork}
      cardRef={cardRef}
      fontSchemePreview={fontSchemePreview}
      clearTransitionKey={clearTransitionKey}
      measurementKey={previewMeasurementKey}
      pressureEnabled={pressureEnabled}
      locale={locale}
      t={t}
    />
  );
});

export const StoreEditorNotices = memo(function StoreEditorNotices({
  locale,
  autosaveStatus,
  autosaveReady,
  autosaveFailureCode,
  autosaveRestoredDraft,
  onRetryAutosave,
  onOpenHistory
}: {
  locale: Locale;
  autosaveStatus: AutosaveStatus;
  autosaveReady: boolean;
  autosaveFailureCode: string | null;
  autosaveRestoredDraft: { recordId: string; title: string } | null;
  onRetryAutosave: () => Promise<void>;
  onOpenHistory: () => void;
}) {
  const store = useEditorStore();
  const { settingsPersistenceIssues, historyRecoveryMessage } = useEditorStoreSelector(
    (s) => ({
      settingsPersistenceIssues: s.settingsPersistenceIssues,
      historyRecoveryMessage: s.historyRecoveryMessage
    }),
    shallowEqual
  );

  const noticeCopy = notificationCopy[locale];
  const importantNotices: AppNotification[] = Object.entries(settingsPersistenceIssues).map(([source, issue]) => ({
    id: `settings-${source}`,
    title: noticeCopy.settingsFailed,
    message: issue.message,
    tone: "error",
    persistenceSource: source,
    action: { label: issue.retryLabel, run: issue.retry }
  }));

  if (autosaveStatus === "error") {
    importantNotices.push({
      id: "draft-save-error",
      title: autosaveReady ? noticeCopy.saveFailed : noticeCopy.loadFailed,
      message: autosaveFailureCode === "history_storage_limit"
        ? editorAutosaveCopy[locale].storageLimit
        : autosaveReady ? noticeCopy.saveDetail : importHistoryCopy[locale].loadFailed,
      tone: "error",
      action: autosaveFailureCode === "history_storage_limit" && autosaveReady
        ? { label: noticeCopy.history, run: onOpenHistory }
        : { label: autosaveReady ? noticeCopy.retry : importHistoryCopy[locale].retry, run: onRetryAutosave }
    });
  }

  if (historyRecoveryMessage) {
    importantNotices.push({
      id: "history-recovered",
      title: noticeCopy.historyRecovered,
      message: importHistoryCopy[locale].corruptRecovered,
      tone: "warning",
      action: {
        label: noticeCopy.history,
        run: () => {
          onOpenHistory();
          store.dispatch({ type: "SET_HISTORY_RECOVERY_MESSAGE", message: "" });
        }
      }
    });
  }

  if (autosaveRestoredDraft) {
    importantNotices.push({
      id: `restored-${autosaveRestoredDraft.recordId}`,
      title: noticeCopy.restored,
      message: `${autosaveRestoredDraft.title.trim() || editorAutosaveCopy[locale].untitled} — ${noticeCopy.restoredDetail}`,
      tone: "success",
      action: { label: noticeCopy.history, run: onOpenHistory }
    });
  }

  return <AppNotifications notices={importantNotices} closeLabel={noticeCopy.close} />;
});

export const StoreDeferredExamplesAndHistory = memo(function StoreDeferredExamplesAndHistory({
  isDesktopShell,
  locale,
  transition,
  reduceMotion,
  onLoadExample,
  onCloseExamples,
  onRecoveryNotice,
  onCloseHistory,
  onReplay,
  onNotify,
  onRecordRemoved,
  onHistoryCleared,
  onBeforeTransfer
}: {
  isDesktopShell: boolean;
  locale: Locale;
  transition: Transition;
  reduceMotion: boolean;
  onLoadExample: (example: ExampleLoadPayload) => Promise<void>;
  onCloseExamples: () => void;
  onRecoveryNotice: (message: string) => void;
  onCloseHistory: () => void;
  onReplay: ComponentProps<typeof DeferredHistorySurface>["onReplay"];
  onNotify: (message: string, tone: "success" | "warning" | "error") => void;
  onRecordRemoved: (recordId: string) => void;
  onHistoryCleared: () => void;
  onBeforeTransfer: () => Promise<void>;
}) {
  const { activeSurface, examplesMounted, historyMounted } = useEditorStoreSelector(
    (s) => ({
      activeSurface: s.activeSurface,
      examplesMounted: s.mountedSurfaces.examples,
      historyMounted: s.mountedSurfaces.history
    }),
    shallowEqual
  );

  return (
    <>
      <DeferredExamplesSurface
        mounted={examplesMounted}
        isActive={activeSurface === "examples"}
        locale={locale}
        onLoad={onLoadExample}
        onClose={onCloseExamples}
        transition={transition}
      />
      {isDesktopShell ? (
        <DeferredHistorySurface
          onRecoveryNotice={onRecoveryNotice}
          mounted={historyMounted}
          isActive={activeSurface === "history"}
          locale={locale}
          transition={transition}
          reduceMotion={reduceMotion}
          onClose={onCloseHistory}
          onReplay={onReplay}
          onNotify={onNotify}
          onRecordRemoved={onRecordRemoved}
          onHistoryCleared={onHistoryCleared}
          onBeforeTransfer={onBeforeTransfer}
        />
      ) : null}
    </>
  );
});

export const StoreDeferredSettings = memo(function StoreDeferredSettings({
  locale,
  userSettings,
  isDesktopShell,
  transition,
  onLocaleChange,
  onUserSettingsPreview,
  onUserSettingsChange,
  onClose,
  onSaved,
  onNotify,
  onPersistenceIssueChange
}: {
  locale: Locale;
  userSettings: UserSettings;
  isDesktopShell: boolean;
  transition: Transition;
  onLocaleChange: (locale: Locale) => void;
  onUserSettingsPreview: (settings: UserSettings) => void;
  onUserSettingsChange: (settings: UserSettings) => Promise<void>;
  onClose: () => void;
  onSaved: (settings: AISettingsSummary, message?: string) => void;
  onNotify: (message: string, tone: "success" | "warning" | "error") => void;
  onPersistenceIssueChange: (source: SettingsPersistenceSource, issue: SettingsPersistenceIssue | null) => void;
}) {
  const { activeSurface, settingsMounted, requestedSettingsTab } = useEditorStoreSelector(
    (s) => ({
      activeSurface: s.activeSurface,
      settingsMounted: s.mountedSurfaces.settings,
      requestedSettingsTab: s.requestedSettingsTab
    }),
    shallowEqual
  );

  return (
    <DeferredSettingsSurface
      mounted={settingsMounted}
      isActive={activeSurface === "settings"}
      requestedTab={requestedSettingsTab}
      locale={locale}
      userSettings={userSettings}
      isDesktopShell={isDesktopShell}
      transition={transition}
      onLocaleChange={onLocaleChange}
      onUserSettingsPreview={onUserSettingsPreview}
      onUserSettingsChange={onUserSettingsChange}
      onClose={onClose}
      onSaved={onSaved}
      onNotify={onNotify}
      onPersistenceIssueChange={onPersistenceIssueChange}
    />
  );
});
