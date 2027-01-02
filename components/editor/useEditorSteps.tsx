"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ClipboardCopy } from "lucide-react";
import { DeferredAiTranslatePanel, DeferredExportPanel } from "@/components/editor/DeferredEditorStepPanels";
import type { LandscapeLineLimitNotice } from "@/components/editor/LandscapeLineLimitAlert";
import { LocalAudioParser } from "@/components/editor/LocalAudioParser";
import { LyricsFetchPanel } from "@/components/editor/LyricsFetchPanel";
import { LyricsWorkspace } from "@/components/editor/LyricsWorkspace";
import { SettingsStep } from "@/components/editor/SettingsStepper";
import { SongImportAside } from "@/components/editor/SongImportAside";
import { SongInfoForm } from "@/components/editor/SongInfoForm";
import { SongLinkParser } from "@/components/editor/SongLinkParser";
import { SongSearchParser } from "@/components/editor/SongSearchParser";
import { FontSchemeSettingsPanel, LayoutSettingsPanel, VisualSettingsPanel } from "@/components/editor/StylePanel";
import type { SongLinkAutoParseVisitIntent } from "@/components/editor/hooks/useEditorActions";
import type { ExportCardReadinessStore } from "@/components/editor/hooks/useExportCardReadiness";
import { useStableEvent } from "@/components/editor/hooks/useStableEvent";
import type { AISettingsSummary, AITranslationPhase } from "@/lib/ai/client";
import { normalizeInstrumentalLayout } from "@/lib/card-style-normalize";
import type { DocumentImportIntent, DocumentImportKind } from "@/lib/editor/document-transactions";
import { productivityCopy } from "@/lib/editor-productivity-copy";
import type { ImageOutputFailure } from "@/lib/export-image";
import type { createT } from "@/lib/i18n";
import type {
  LinkImportHistoryContext,
  LocalAudioImportHistoryContext,
  ManualCoverImportHistoryContext,
  SearchImportHistoryContext
} from "@/lib/import-history";
import type { ExportLyricLineStatus, LyricsDocumentSnapshot, LyricsSidebarTab } from "@/lib/lyrics-document";
import { revokeReplacedBlobUrl } from "@/lib/object-url-lifecycle";
import type { ExportFormatId, ExportQualityId } from "@/lib/settings/types";
import type { AppState, CardStyle, FontScheme, ParsedSongData, SongInfo } from "@/lib/types";

export type EditorStepsAiState = {
  isOpen: boolean;
  isTranslating: boolean;
  streamingText: string;
  reasoningText: string;
  phase: AITranslationPhase;
  error: string;
  defaultStyle: AISettingsSummary["defaultStyle"];
  reasoningEnabled: AISettingsSummary["reasoningEnabled"];
  promptLibrary: AISettingsSummary["promptLibrary"];
};

export type EditorStepHandlers = {
  onUrlChange: (url: string) => void;
  onBeginSongImport: (kind: DocumentImportKind, signal?: AbortSignal) => Promise<DocumentImportIntent | null>;
  onSearchedSongResolved: (
    song: ParsedSongData,
    lyrics: string | undefined,
    intent: DocumentImportIntent,
    context: SearchImportHistoryContext
  ) => boolean;
  onSongParsed: (song: ParsedSongData, intent: DocumentImportIntent, context: LinkImportHistoryContext) => boolean;
  onLocalAudioParsed: (
    song: ParsedSongData,
    embeddedLyrics: string | undefined,
    intent: DocumentImportIntent,
    context: LocalAudioImportHistoryContext
  ) => boolean;
  onSaveSongInfo: (song: SongInfo, context: ManualCoverImportHistoryContext) => void;
  onSongChange: (song: SongInfo) => void;
  onUseFetchedLyrics: (lyrics: string, revision: number, songIdentity: string) => boolean;
  onLyricsChange: (lyrics: string) => void;
  onTranslationEnabledChange: (enabled: boolean) => void;
  onTranslationTextChange: (translationText: string) => void;
  onLyricsDocumentChange: (snapshot: LyricsDocumentSnapshot) => void;
  onOpenAiTranslate: () => void;
  onCloseAiTranslate: () => void;
  onCancelAiTranslate: () => void;
  onConfirmAiTranslate: (presetId: string, reasoning: boolean) => void | Promise<void>;
  onStyleChange: (style: CardStyle) => void;
  onFontSchemePreviewChange: (scheme: FontScheme | null) => void;
  onExportFormatChange: (format: ExportFormatId) => void;
  onExportQualityChange: (quality: ExportQualityId) => void;
  onExport: () => void | Promise<void>;
  onCopyImage: () => void | Promise<void>;
  onRetryOutput: () => void | Promise<void>;
};

type UseEditorStepsInput = {
  restoredSongInfoDraft?: { song: SongInfo; generation: number } | null;
  onSongInfoDraftChange?: (song: SongInfo | undefined) => void;
  state: AppState;
  t: ReturnType<typeof createT>;
  canFetchLyrics: boolean;
  themeColor: string;
  isExporting: boolean;
  activeOutputAction: "export" | "copy" | null;
  outputFailure: ImageOutputFailure | null;
  exportReadinessStore: ExportCardReadinessStore;
  exportFormat: ExportFormatId;
  exportQuality: ExportQualityId;
  lyricsLayout: {
    lineStatus: ExportLyricLineStatus;
    landscapeLineLimitNotice: LandscapeLineLimitNotice | null;
    onDismissLandscapeLineLimitNotice: () => void;
  };
  documentRevision: number;
  songLinkAutoParseVisitIntent: SongLinkAutoParseVisitIntent;
  ai: EditorStepsAiState;
  handlers: EditorStepHandlers;
};

/** Keeps a single stable dispatch table across renders without 20+ individual hook allocations. */
function useStableHandlers<T extends Record<string, (...args: never[]) => unknown>>(handlers: T): T {
  const ref = useRef(handlers);
  useLayoutEffect(() => {
    ref.current = handlers;
  });
  return useMemo(() => {
    const stable = {} as Record<string, (...args: unknown[]) => unknown>;
    for (const key of Object.keys(ref.current)) {
      stable[key] = (...args: unknown[]) => (ref.current[key] as (...a: unknown[]) => unknown)(...args);
    }
    return stable as unknown as T;
  }, []);
}

function useSongInfoDraftEditor({
  song,
  documentRevision,
  restoredSongInfoDraft,
  onSongInfoDraftChange,
  onSaveSongInfo
}: {
  song: SongInfo;
  documentRevision: number;
  restoredSongInfoDraft?: { song: SongInfo; generation: number } | null;
  onSongInfoDraftChange?: (song: SongInfo | undefined) => void;
  onSaveSongInfo: (song: SongInfo, context: ManualCoverImportHistoryContext) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<SongInfo>(() => ({ ...song }));
  const [editRevision, setEditRevision] = useState<number | null>(null);
  const [manualCoverPending, setManualCoverPending] = useState(false);
  const regionId = useId();
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const draftCoverRef = useRef(song.coverUrl ?? "");
  const manualCoverContextRef = useRef<ManualCoverImportHistoryContext>({ uploaded: false });
  const restoredGenerationRef = useRef<number | null>(null);
  const notifySongDraft = useStableEvent((next: SongInfo | undefined) => onSongInfoDraftChange?.(next));

  const focusToggle = () => window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));

  const syncDraft = (next: SongInfo) => {
    draftCoverRef.current = next.coverUrl ?? "";
    manualCoverContextRef.current = { uploaded: false };
    setManualCoverPending(false);
    setDraft(next);
  };

  const close = useStableEvent(() => {
    notifySongDraft(undefined);
    revokeReplacedBlobUrl(draftCoverRef.current, song.coverUrl);
    syncDraft(song);
    setEditRevision(null);
    setExpanded(false);
    focusToggle();
  });

  const toggle = useStableEvent(() => {
    if (expanded) {
      close();
      return;
    }
    syncDraft(song);
    setEditRevision(documentRevision);
    setExpanded(true);
  });

  const update = useStableEvent((next: SongInfo) => {
    const nextCoverUrl = next.coverUrl ?? "";
    revokeReplacedBlobUrl(draftCoverRef.current, nextCoverUrl, song.coverUrl);
    draftCoverRef.current = nextCoverUrl;
    setDraft(next);
    notifySongDraft(next);
  });

  const save = useStableEvent(() => {
    // Never apply a draft opened against a document that has since been replaced.
    if (editRevision !== documentRevision) {
      close();
      return;
    }
    onSaveSongInfo({ ...draft }, manualCoverContextRef.current);
    notifySongDraft(undefined);
    manualCoverContextRef.current = { uploaded: false };
    setEditRevision(null);
    setExpanded(false);
    focusToggle();
  });

  const onManualCoverChange = useStableEvent((context: ManualCoverImportHistoryContext) => {
    manualCoverContextRef.current = context;
  });

  useEffect(() => {
    if (!expanded) {
      syncDraft(song);
      return;
    }
    if (editRevision === documentRevision) return;
    // External document changes invalidate the draft and any pending cover registration.
    notifySongDraft(undefined);
    revokeReplacedBlobUrl(draftCoverRef.current, song.coverUrl);
    syncDraft(song);
    setEditRevision(null);
    setExpanded(false);
    focusToggle();
  }, [documentRevision, editRevision, expanded, notifySongDraft, song]);

  useEffect(() => {
    if (!restoredSongInfoDraft || restoredGenerationRef.current === restoredSongInfoDraft.generation) return;
    restoredGenerationRef.current = restoredSongInfoDraft.generation;
    syncDraft(restoredSongInfoDraft.song);
    setEditRevision(documentRevision);
    setExpanded(true);
    notifySongDraft(restoredSongInfoDraft.song);
  }, [documentRevision, notifySongDraft, restoredSongInfoDraft]);

  return {
    expanded,
    draft,
    regionId,
    toggleRef,
    manualCoverPending,
    setManualCoverPending,
    onManualCoverChange,
    toggle,
    update,
    save,
    close
  };
}

export function useEditorSteps({
  restoredSongInfoDraft,
  onSongInfoDraftChange,
  state,
  t,
  canFetchLyrics,
  themeColor,
  isExporting,
  activeOutputAction,
  outputFailure,
  exportReadinessStore,
  exportFormat,
  exportQuality,
  lyricsLayout,
  documentRevision,
  songLinkAutoParseVisitIntent,
  ai,
  handlers
}: UseEditorStepsInput): SettingsStep[] {
  const [fontSchemeEditing, setFontSchemeEditing] = useState(false);
  const [lyricsSidebarTab, setLyricsSidebarTab] = useState<LyricsSidebarTab>("cleanup");
  const h = useStableHandlers(handlers);
  const onFontSchemeEditingChange = useStableEvent(setFontSchemeEditing);
  const songDraft = useSongInfoDraftEditor({
    song: state.song,
    documentRevision,
    restoredSongInfoDraft,
    onSongInfoDraftChange,
    onSaveSongInfo: h.onSaveSongInfo
  });

  const linkStep = useMemo<SettingsStep>(() => ({
    id: "link",
    title: t("step.chooseSong"),
    description: t("songSearchDescription"),
    presentation: "focus",
    isComplete: Boolean(state.url.trim() || state.song.title.trim() || state.song.artist.trim() || state.song.coverUrl?.trim()),
    navigationGuard: {
      active: songDraft.expanded,
      message: t("songInfoNavigationBlocked"),
      focusTarget: "[data-testid='song-info-cancel']"
    },
    content: (
      <div className="song-import-primary grid gap-4" data-testid="song-search-primary">
        <SongSearchParser
          idPrefix="editor-song-search"
          t={t}
          beginImport={(signal) => h.onBeginSongImport("search", signal)}
          onResolved={h.onSearchedSongResolved}
        />
        <div
          className="song-import-primary__alternates grid min-w-0 gap-4 min-[1180px]:grid-cols-2 [&>section]:min-w-0"
          data-testid="song-import-alternates"
        >
          <SongLinkParser
            url={state.url}
            onUrlChange={h.onUrlChange}
            beginImport={(signal) => h.onBeginSongImport("link", signal)}
            onParsed={h.onSongParsed}
            t={t}
            autoParseOnMount
            autoParseVisitIntent={songLinkAutoParseVisitIntent}
          />
          <LocalAudioParser
            t={t}
            beginImport={(signal) => h.onBeginSongImport("local-audio", signal)}
            onParsed={h.onLocalAudioParsed}
          />
        </div>
      </div>
    ),
    aside: (
      <SongImportAside
        song={state.song}
        locale={state.locale}
        t={t}
        manualForm={(
          <SongInfoForm
            song={songDraft.draft}
            onSongChange={songDraft.update}
            onManualCoverChange={songDraft.onManualCoverChange}
            onManualCoverPendingChange={songDraft.setManualCoverPending}
            t={t}
            showToggle={false}
            forceEnabled
          />
        )}
        manualExpanded={songDraft.expanded}
        manualRegionId={songDraft.regionId}
        manualButtonRef={songDraft.toggleRef}
        manualSavePending={songDraft.manualCoverPending}
        onEdit={songDraft.toggle}
        onSave={songDraft.save}
        onCancel={songDraft.close}
      />
    )
  }), [
    h,
    songDraft.close,
    songDraft.draft,
    songDraft.expanded,
    songDraft.manualCoverPending,
    songDraft.onManualCoverChange,
    songDraft.regionId,
    songDraft.save,
    songDraft.setManualCoverPending,
    songDraft.toggle,
    songDraft.toggleRef,
    songDraft.update,
    songLinkAutoParseVisitIntent,
    state.locale,
    state.song,
    state.url,
    t
  ]);

  const lyricsStep = useMemo<SettingsStep>(() => ({
    id: "lyrics",
    title: t("step.lyrics"),
    description: t("manualText"),
    presentation: "lyrics-workspace",
    managesOwnScroll: true,
    isComplete: state.style.contentMode === "instrumental" || Boolean(state.lyrics.trim()),
    content: (
      <div className="h-full min-h-0">
        <LyricsWorkspace
          lyricDocument={state.lyricDocument}
          lyrics={state.lyrics}
          lineStatus={lyricsLayout.lineStatus}
          landscapeLineLimitNotice={lyricsLayout.landscapeLineLimitNotice}
          onDismissLandscapeLineLimitNotice={lyricsLayout.onDismissLandscapeLineLimitNotice}
          sidebarTab={lyricsSidebarTab}
          onSidebarTabChange={setLyricsSidebarTab}
          onLyricsChange={h.onLyricsChange}
          translationEnabled={state.style.translationEnabled}
          translationText={state.style.translationText}
          onTranslationEnabledChange={h.onTranslationEnabledChange}
          onTranslationTextChange={h.onTranslationTextChange}
          onLyricsDocumentChange={h.onLyricsDocumentChange}
          onAITranslate={h.onOpenAiTranslate}
          onCloseAITranslate={h.onCloseAiTranslate}
          onCancelAITranslate={h.onCancelAiTranslate}
          isAITranslating={ai.isTranslating}
          aiPanel={ai.isOpen ? (
            <DeferredAiTranslatePanel
              backLabel={t("step.back")}
              locale={state.locale}
              initialStyle={ai.defaultStyle}
              initialReasoning={ai.reasoningEnabled}
              promptLibrary={ai.promptLibrary}
              loading={ai.isTranslating}
              streamingText={ai.streamingText}
              reasoningText={ai.reasoningText}
              phase={ai.phase}
              themeColor={themeColor}
              error={ai.error}
              onClose={h.onCloseAiTranslate}
              onCancel={h.onCancelAiTranslate}
              onConfirm={h.onConfirmAiTranslate}
            />
          ) : null}
          canFetchLyrics={canFetchLyrics}
          onSwitchToLyricsMode={() => h.onStyleChange({
            ...state.style,
            contentMode: "lyrics",
            ratio: state.style.ratio === "4:5" ? "custom" : state.style.ratio
          })}
          onContentModeChange={(nextMode) => {
            if (nextMode === "instrumental") {
              h.onStyleChange(normalizeInstrumentalLayout({ ...state.style, contentMode: "instrumental" }));
              return;
            }
            h.onStyleChange({
              ...state.style,
              contentMode: "lyrics",
              ratio: state.style.ratio === "4:5" ? "custom" : state.style.ratio
            });
          }}
          lyricsFetchPanel={(
            <LyricsFetchPanel
              song={state.song}
              available={canFetchLyrics}
              unavailableReason={productivityCopy[state.locale].fetchRequiresSongLink}
              documentRevision={documentRevision}
              onUseLyrics={h.onUseFetchedLyrics}
              t={t}
            />
          )}
          themeColor={themeColor}
          contentMode={state.style.contentMode}
          locale={state.locale}
          t={t}
        />
      </div>
    )
  }), [
    ai.defaultStyle,
    ai.error,
    ai.isOpen,
    ai.isTranslating,
    ai.phase,
    ai.promptLibrary,
    ai.reasoningEnabled,
    ai.reasoningText,
    ai.streamingText,
    canFetchLyrics,
    documentRevision,
    h,
    lyricsLayout.landscapeLineLimitNotice,
    lyricsLayout.lineStatus,
    lyricsLayout.onDismissLandscapeLineLimitNotice,
    lyricsSidebarTab,
    state.locale,
    state.lyricDocument,
    state.lyrics,
    state.song,
    state.style,
    t,
    themeColor
  ]);

  const layoutStep = useMemo<SettingsStep>(() => ({
    id: "layout",
    title: t("step.layout"),
    description: t("layoutCompatibility"),
    presentation: "preview-workbench",
    isComplete: true,
    content: <LayoutSettingsPanel style={state.style} onStyleChange={h.onStyleChange} locale={state.locale} t={t} />
  }), [h, state.locale, state.style, t]);

  const fontStep = useMemo<SettingsStep>(() => ({
    id: "font",
    title: t("step.fontScheme"),
    description: [t("fontSchemeTitle"), t("fontSize"), t("customCanvas")].join(" · "),
    presentation: "preview-workbench",
    isComplete: true,
    navigationGuard: {
      active: fontSchemeEditing,
      message: t("fontSchemeNavigationBlocked"),
      focusTarget: "[data-testid='cancel-custom-font-scheme']"
    },
    content: (
      <FontSchemeSettingsPanel
        style={state.style}
        onStyleChange={h.onStyleChange}
        onFontSchemePreviewChange={h.onFontSchemePreviewChange}
        onFontSchemeEditingChange={onFontSchemeEditingChange}
        locale={state.locale}
        t={t}
      />
    )
  }), [fontSchemeEditing, h, onFontSchemeEditingChange, state.locale, state.style, t]);

  const visualStep = useMemo<SettingsStep>(() => ({
    id: "visual",
    title: t("step.visual"),
    description: t("settings.visibleContent"),
    presentation: "preview-workbench",
    isComplete: true,
    content: (
      <VisualSettingsPanel
        style={state.style}
        onStyleChange={h.onStyleChange}
        locale={state.locale}
        song={state.song}
        onSongChange={h.onSongChange}
        t={t}
      />
    )
  }), [h, state.locale, state.song, state.style, t]);

  const exportStep = useMemo<SettingsStep>(() => ({
    id: "export",
    title: t("step.export"),
    presentation: "preview-workbench",
    isComplete: true,
    secondaryAction: {
      label: (
        <span className="inline-flex items-center justify-center gap-2">
          <ClipboardCopy className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("step.copyImage")}</span>
        </span>
      ),
      onClick: h.onCopyImage,
      testId: "copy-image-button",
      disabled: isExporting,
      readinessStore: exportReadinessStore
    },
    primaryAction: {
      label: t("step.complete"),
      onClick: h.onExport,
      disabled: isExporting,
      readinessStore: exportReadinessStore
    },
    content: (
      <DeferredExportPanel
        label={t("step.export")}
        locale={state.locale}
        t={t}
        accentColor={themeColor}
        exportFormat={exportFormat}
        onExportFormatChange={h.onExportFormatChange}
        exportQuality={exportQuality}
        onExportQualityChange={h.onExportQualityChange}
        isExporting={isExporting}
        isCopying={activeOutputAction === "copy"}
        outputFailure={outputFailure}
        onRetryOutput={h.onRetryOutput}
        readinessStore={exportReadinessStore}
      />
    )
  }), [
    activeOutputAction,
    exportFormat,
    exportQuality,
    exportReadinessStore,
    h,
    isExporting,
    outputFailure,
    state.locale,
    t,
    themeColor
  ]);

  return useMemo(
    () => [linkStep, lyricsStep, layoutStep, fontStep, visualStep, exportStep],
    [exportStep, fontStep, layoutStep, linkStep, lyricsStep, visualStep]
  );
}
