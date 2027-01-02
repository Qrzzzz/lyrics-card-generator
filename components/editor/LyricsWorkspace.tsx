"use client";

import {
  type ChangeEvent,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LyricsCommandBar,
  type LyricsCommandIntent
} from "@/components/editor/LyricsCommandBar";
import { LyricsReviewPanel } from "@/components/editor/LyricsReviewMenu";
import { LyricsToolPalette } from "@/components/editor/LyricsToolPalette";
import { getLyricsToolsCopy } from "@/lib/lyrics-tools-copy";
import { LYRICS_TOOLS, type LyricsTool } from "@/lib/lyrics-tool-registry";
import { LyricsSidebar } from "@/components/editor/LyricsSidebar";
import {
  LandscapeLineLimitAlert,
  type LandscapeLineLimitNotice
} from "@/components/editor/LandscapeLineLimitAlert";
import { createPortal } from "react-dom";
import { AudioLines, Combine, Scissors, TimerOff, Plus, X } from "lucide-react";
import { formatLyricsWorkspaceCopy, getLyricsWorkspaceCopy } from "@/components/editor/lyrics-workspace-copy";
import { useLyricsWorkspaceDocumentController } from "@/components/editor/hooks/useLyricsWorkspaceDocumentController";
import { type LyricsEditorKey, useLyricsViewportSession } from "@/components/editor/hooks/useLyricsViewportSession";
import { useLyricsWorkspaceSplit } from "@/components/editor/hooks/useResizableSplit";

import { ActionButton, SegmentedControl } from "@/components/ui/controls";
import { productivityCopy } from "@/lib/editor-productivity-copy";
import type { createT } from "@/lib/i18n";
import {
  analyzeLyricsDocument,
  type ExportLyricLineStatus,
  type LyricDocumentV2,
  type LyricsDocumentSnapshot,
  type LyricsSidebarTab,
  type LyricsWorkbenchEditor
} from "@/lib/lyrics-document";


import type { ContentMode, Locale } from "@/lib/types";
import { cn } from "@/lib/utils";

const EDITOR_FIELD_BASE_CLASS =
  "field-shell lyrics-document-editor block min-h-[280px] min-w-0 w-full resize-none overflow-x-hidden overflow-y-hidden rounded-b-lg px-3 py-3 text-sm leading-[1.75]";

type LyricsWorkspaceProps = {
  lyricDocument: LyricDocumentV2;
  lyrics: string;
  lineStatus: ExportLyricLineStatus;
  landscapeLineLimitNotice: LandscapeLineLimitNotice | null;
  onDismissLandscapeLineLimitNotice: () => void;
  sidebarTab: LyricsSidebarTab;
  onSidebarTabChange: (tab: LyricsSidebarTab) => void;
  onLyricsChange: (lyrics: string) => void;
  translationEnabled: boolean;
  translationText: string;
  onTranslationEnabledChange: (enabled: boolean) => void;
  onTranslationTextChange: (translation: string) => void;
  onLyricsDocumentChange: (snapshot: LyricsDocumentSnapshot) => void;
  onAITranslate: () => void;
  onCloseAITranslate: () => void;
  onCancelAITranslate: () => void;
  isAITranslating: boolean;
  aiPanel?: ReactNode;
  lyricsFetchPanel?: ReactNode;
  themeColor: string;
  contentMode: ContentMode;
  locale: Locale;
  t: ReturnType<typeof createT>;
  showAiTranslate?: boolean;
  canFetchLyrics?: boolean;
  onSwitchToLyricsMode?: () => void;
  onContentModeChange?: (mode: ContentMode) => void;
};

export function LyricsWorkspace({
  lyricDocument,
  lyrics,
  lineStatus,
  landscapeLineLimitNotice,
  onDismissLandscapeLineLimitNotice,
  sidebarTab,
  onSidebarTabChange,
  translationEnabled,
  translationText,
  onTranslationEnabledChange,
  onLyricsDocumentChange,
  onAITranslate,
  onCloseAITranslate,
  onCancelAITranslate,
  isAITranslating,
  aiPanel,
  lyricsFetchPanel,
  themeColor,
  contentMode,
  locale,
  t,
  showAiTranslate = true,
  canFetchLyrics = true,
  onSwitchToLyricsMode,
  onContentModeChange
}: LyricsWorkspaceProps) {
  const copy = getLyricsWorkspaceCopy(locale);
  const nav = getLyricsToolsCopy(locale);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lyricsRef = useRef<HTMLTextAreaElement>(null);
  const translationRef = useRef<HTMLTextAreaElement>(null);
  const lyricsMeasureRef = useRef<HTMLTextAreaElement>(null);
  const translationMeasureRef = useRef<HTMLTextAreaElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const activeEditorRef = useRef<LyricsWorkbenchEditor>("lyrics");
  const aiLifecycleRef = useRef({
    open: Boolean(aiPanel),
    translating: isAITranslating,
    close: onCloseAITranslate,
    cancel: onCancelAITranslate
  });
  aiLifecycleRef.current = {
    open: Boolean(aiPanel),
    translating: isAITranslating,
    close: onCloseAITranslate,
    cancel: onCancelAITranslate
  };

  const lyricsId = useId();
  const translationId = useId();
  const showTranslation = contentMode === "lyrics" && translationEnabled;
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const [keepPreview, setKeepPreview] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toolRequest, setToolRequest] = useState<{ tool: LyricsTool } | null>(null);
  const [translationHome, setTranslationHome] = useState(false);
  const [focusIntent, setFocusIntent] = useState<LyricsCommandIntent | null>(null);

  const getActiveEditorKey = useCallback(() => activeEditorRef.current, []);
  const getEditor = useCallback((editor: LyricsEditorKey) => (
    editor === "translation" ? translationRef.current : lyricsRef.current
  ), []);
  const viewport = useLyricsViewportSession({
    workspaceRef,
    scrollRef,
    getActiveEditorKey,
    getEditor
  });
  useLayoutEffect(() => {
    const shell = workspaceRef.current?.closest(".lyrics-stepper-shell");
    setFooter(shell?.querySelector<HTMLElement>(".lyrics-stepper-actions") ?? null);
  }, [contentMode]);

  const split = useLyricsWorkspaceSplit(showTranslation);
  const sideBySide = split.isDesktop;
  const analysis = useMemo(
    () => analyzeLyricsDocument({ lyrics, translationText, translationEnabled: showTranslation }),
    [lyrics, showTranslation, translationText]
  );

  useEffect(() => () => {
    const ai = aiLifecycleRef.current;
    if (!ai.open) return;
    if (ai.translating) ai.cancel();
    ai.close();
  }, []);

  const resizeEditors = useCallback(() => {
    const entries = [
      { editor: lyricsRef.current, measure: lyricsMeasureRef.current },
      showTranslation ? { editor: translationRef.current, measure: translationMeasureRef.current } : null
    ].filter((entry): entry is { editor: HTMLTextAreaElement; measure: HTMLTextAreaElement } => (
      Boolean(entry?.editor && entry.measure)
    ));
    if (entries.length === 0) return false;
    const viewportFloor = Math.max(280, (scrollRef.current?.clientHeight ?? 0) - 52);
    // Equal heights make both lyric columns share one scroll coordinate system.
    const nextHeight = `${Math.max(viewportFloor, ...entries.map(({ measure }) => measure.scrollHeight))}px`;
    let changed = false;
    for (const { editor } of entries) {
      if (editor.style.height !== nextHeight) {
        editor.style.height = nextHeight;
        changed = true;
      }
    }
    return changed;
  }, [showTranslation]);

  const previousViewportHeightRef = useRef(viewport.viewportHeight);
  const previousShowTranslationRef = useRef(showTranslation);
  useLayoutEffect(() => {
    const viewportChanged = previousViewportHeightRef.current !== viewport.viewportHeight;
    const translationLayoutChanged = previousShowTranslationRef.current !== showTranslation;
    previousViewportHeightRef.current = viewport.viewportHeight;
    previousShowTranslationRef.current = showTranslation;
    if (resizeEditors() || viewportChanged || translationLayoutChanged) {
      viewport.restoreAnchor();
    }
  }, [lyrics, resizeEditors, translationText, viewport.restoreAnchor, viewport.viewportHeight]);

  const documentController = useLyricsWorkspaceDocumentController({
    copy,
    lyricDocument,
    lyrics,
    translationText,
    translationEnabled,
    showTranslation,
    scrollRef,
    activeEditorRef,
    getEditor,
    captureViewportAnchor: viewport.captureAnchor,
    restoreViewportAnchor: viewport.restoreAnchor,
    onTranslationEnabledChange,
    onLyricsDocumentChange
  });

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      resizeEditors();
      viewport.restoreAnchor();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [resizeEditors, viewport.restoreAnchor]);

  function openTab(tab: LyricsSidebarTab, intent?: LyricsCommandIntent) {
    viewport.captureAnchor();
    onSidebarTabChange(tab);
    setSidebarCollapsed(false);
    if (!sideBySide) setMobileSidebarOpen(true);
    if (intent) setFocusIntent(intent);
    if (intent === "ai" && showAiTranslate) {
      setTranslationHome(false);
      onAITranslate();
    }
  }

  function toggleSidebar() {
    viewport.captureAnchor();
    if (sideBySide) setSidebarCollapsed((value) => !value);
    else setMobileSidebarOpen((value) => !value);
  }

  function closeMobileSidebar() {
    if (aiPanel) {
      if (isAITranslating) onCancelAITranslate();
      onCloseAITranslate();
    }
    setMobileSidebarOpen(false);
    setFocusIntent(null);
    window.requestAnimationFrame(() => sidebarToggleRef.current?.focus({ preventScroll: true }));
  }

  function activateToolById(id: string) {
    const tool = LYRICS_TOOLS.find((item) => item.id === id);
    if (tool) activateTool(tool);
  }

  useEffect(() => {
    function onSearchKey(event: KeyboardEvent) {
      if (paletteOpen && event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setPaletteOpen(false);
        return;
      }
      if (event.defaultPrevented || event.repeat) return;
      if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      if (!workspaceRef.current?.getClientRects().length || contentMode !== "lyrics") return;
      if (!paletteOpen && workspaceRef.current.closest("[inert], [hidden], [aria-hidden=true]")) return;
      if (!paletteOpen && [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')]
        .some(dialog => !dialog.closest('[data-testid="lyrics-sidebar"]'))) return;
      event.preventDefault();
      if (!paletteOpen) viewport.captureAnchor();
      setPaletteOpen((value) => !value);
    }
    document.addEventListener("keydown", onSearchKey, true);
    return () => document.removeEventListener("keydown", onSearchKey, true);
  }, [contentMode, paletteOpen, viewport.captureAnchor]);

  useEffect(() => {
    if (!toolRequest) return;
    const frame = requestAnimationFrame(() => {
      const target = workspaceRef.current?.querySelector<HTMLElement>(`[data-testid="${toolRequest.tool.target}"]`);
      if (target && !target.closest("[inert], [hidden]")) {
        target.scrollIntoView({ block: "nearest" });
        const disabled = target.matches(":disabled");
        const focusTarget = disabled
          ? target.closest<HTMLElement>('[role="tabpanel"]') ?? getEditor(activeEditorRef.current)
          : target;
        focusTarget?.focus({ preventScroll: true });
        if (toolRequest.tool.id !== "keep" && toolRequest.tool.mode !== "locate" && !disabled) {
          // Release drawer inertness before the document controller restores the selection.
          if (!sideBySide && toolRequest.tool.mode === "run") setMobileSidebarOpen(false);
          target.click();
        }
      }
      setToolRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [toolRequest, sidebarTab, sidebarCollapsed, mobileSidebarOpen, sideBySide, getEditor]);

  function activateTool(tool: LyricsTool) {
    if (tool.id === "keep") {
      if (!documentController.activeScope.hasSelection) {
        getEditor(activeEditorRef.current)?.focus({ preventScroll: true });
        return;
      }
      setKeepPreview(true);
    }
    if (tool.id === "ai") { openTab("translation", "ai"); return; }
    if (["undo", "redo", "fetch"].includes(tool.id)) {
      if (!sideBySide) setMobileSidebarOpen(false);
      setToolRequest({ tool });
      return;
    }
    openTab(tool.category);
    if (tool.category === "translation") setTranslationHome(true);
    setToolRequest({ tool });
  }

  function locateIssue(editor: LyricsWorkbenchEditor, line: number) {
    if (!sideBySide) setMobileSidebarOpen(false);
    requestAnimationFrame(() => documentController.locateIssue(editor, line));
  }

  const { activeScope, feedback } = documentController;
  useEffect(() => {
    if (!activeScope.hasSelection) setKeepPreview(false);
  }, [activeScope.hasSelection]);

  const hasLrcInScope = /^\s*\[(?:\d{1,3}:\d{2}|(?:ar|ti|al|by|offset):)/imu.test(documentController.activeScope.text);

  const contentModeControl = onContentModeChange ? (
    <div className="mb-2 flex shrink-0 items-center justify-between gap-3 px-1" data-testid="lyrics-content-mode-switch">
      <span className="app-text-subtle text-xs font-medium">{t("contentType")}</span>
      <SegmentedControl<ContentMode>
        orientation="horizontal"
        value={contentMode}
        onChange={onContentModeChange}
        options={[
          { value: "lyrics", label: t("lyricsMode") },
          { value: "instrumental", label: t("instrumentalMode") }
        ]}
        aria-label={t("contentType")}
      />
    </div>
  ) : null;

  if (contentMode !== "lyrics") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {contentModeControl}
        <section className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto text-center [justify-content:safe_center]">
          <AudioLines className="app-text-subtle size-9 shrink-0" aria-hidden="true" />
          <h2 className="app-text-primary text-lg font-semibold">{t("instrumentalMode")}</h2>
          <p className="app-text-subtle max-w-sm text-sm leading-relaxed">{copy.instrumentalEmptyHint}</p>
          {onSwitchToLyricsMode ? (
            <div>
              <ActionButton variant="primary" size="sm" data-testid="lyrics-switch-to-lyrics-mode" onClick={onSwitchToLyricsMode}>
                {copy.switchToLyricsMode}
              </ActionButton>
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  const splitStyle = sideBySide ? {
    "--tools-width": `${split.geometry.toolsWidth}px`,
    "--tools-gap": `${split.geometry.gap}px`
  } as React.CSSProperties : undefined;

  const columns: ManuscriptColumnConfig[] = [
    {
      key: "lyrics",
      id: lyricsId,
      label: copy.original,
      meta: formatLyricsWorkspaceCopy(copy.columnLines, { count: lineStatus.originalLineCount }),
      value: lyrics,
      placeholder: t("lyricPlaceholder"),
      testId: "lyrics-editor-original",
      textareaRef: lyricsRef,
      measureRef: lyricsMeasureRef,
      onChange: documentController.onLyricsEditorChange,
      action: !showTranslation ? (
        <button
          type="button"
          data-testid="lyrics-add-translation"
          onClick={() => {
            documentController.handleTranslationEnabledChange(true);
            window.requestAnimationFrame(() => translationRef.current?.focus({ preventScroll: true }));
          }}
          className="app-button control-focus inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-semibold"
        >
          <Plus className="size-3" aria-hidden="true" />
          <span>{copy.addTranslation}</span>
        </button>
      ) : undefined
    },
    ...(showTranslation ? [{
      key: "translation" as const,
      id: translationId,
      label: copy.translation,
      meta: formatLyricsWorkspaceCopy(copy.columnLines, { count: lineStatus.translationLineCount }),
      value: translationText,
      placeholder: t("translationPlaceholder"),
      testId: "lyrics-editor-translation",
      textareaRef: translationRef,
      measureRef: translationMeasureRef,
      onChange: documentController.onTranslationEditorChange,
      action: analysis.lineDifference !== 0 ? (
        <button
          type="button"
          data-testid="lyrics-alignment-badge"
          onClick={() => locateIssue(analysis.lineDifference > 0 ? "lyrics" : "translation", analysis.firstUnpairedLine ?? 1)}
          className="status-warning control-focus inline-flex h-6 items-center rounded border px-2 text-[11px] font-semibold"
        >
          {formatLyricsWorkspaceCopy(copy.lineDiffBadge, { count: Math.abs(analysis.lineDifference) })}
        </button>
      ) : undefined
    }] : [])
  ];

  return (
    <div
      ref={workspaceRef}
      className="lyrics-workspace-surface relative flex min-h-0 flex-col overflow-hidden"
      style={{ height: viewport.viewportHeight, maxHeight: "100%" }}
      data-lyrics-viewport-mode="immersive"
      data-testid="lyrics-workspace"
    >
      {contentModeControl}
      <LyricsCommandBar
        copy={copy}
        activeTab={sidebarTab}
        canUndo={documentController.canUndo}
        canRedo={documentController.canRedo}
        isAITranslating={isAITranslating}
        showAITranslate={showAiTranslate}
        lyricsFetchAction={lyricsFetchPanel}
        onSearch={() => { viewport.captureAnchor(); setPaletteOpen(true); }}
        searchLabel={nav.search}
        sidebarLabel={sideBySide ? (sidebarCollapsed ? nav.expand : nav.collapse) : (mobileSidebarOpen ? copy.closeDrawer : copy.openDrawer)}
        currentPosition={documentController.activeText ? documentController.currentPosition : ""}
        contextActions={activeScope.hasSelection || hasLrcInScope ? (
          <div className="lyrics-context-actions" data-testid="lyrics-context-actions">
            {activeScope.hasSelection ? (
              <>
                <span className="app-text-muted truncate" title={documentController.scopeLabel}>{documentController.scopeLabel}</span>
                <button type="button" data-testid="lyrics-command-keep-selection" title={copy.keepSelection}
                  aria-label={copy.keepSelection} aria-expanded={keepPreview}
                  onClick={() => {
                    if (keepPreview && sidebarTab === "cleanup" && (sideBySide ? !sidebarCollapsed : mobileSidebarOpen)) {
                      setKeepPreview(false);
                    } else {
                      activateTool(LYRICS_TOOLS.find(tool => tool.id === "keep")!);
                    }
                  }}>
                  <Scissors aria-hidden="true" /><span>{copy.keepSelection}</span>
                </button>
              </>
            ) : null}
            {activeScope.hasSelection && activeScope.endLine > activeScope.startLine ? (
              <button type="button" title={copy.mergeHeading} aria-label={copy.mergeHeading} onClick={documentController.mergeLines}>
                <Combine aria-hidden="true" /><span>{copy.mergeHeading}</span>
              </button>
            ) : null}
            {hasLrcInScope ? (
              <button type="button" title={copy.previewLrc} aria-label={copy.previewLrc}
                onClick={() => activateTool(LYRICS_TOOLS.find(tool => tool.id === "lrc")!)}>
                <TimerOff aria-hidden="true" /><span>{copy.previewLrc}</span>
              </button>
            ) : null}
          </div>
        ) : null}
        lineStatus={lineStatus}
        onOpenLineBudget={() => activateToolById("budget")}
        sidebarExpanded={sideBySide ? !sidebarCollapsed : mobileSidebarOpen}
        showSidebarToggle
        sidebarToggleRef={sidebarToggleRef}
        onUndo={documentController.undoOperation}
        onRedo={documentController.redoOperation}
        onAITranslate={() => openTab("translation", "ai")}
        onToggleSidebar={toggleSidebar}
      />

      <LyricsToolPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onActivate={activateTool}
        copy={copy} locale={locale} showAiTranslate={showAiTranslate} hasFetch={Boolean(lyricsFetchPanel)}
        fetchDisabledReason={!canFetchLyrics ? productivityCopy[locale].fetchRequiresSongLink : undefined} />
      {feedback && footer ? createPortal(
        <div
          className="lyrics-feedback status-info flex min-w-0 items-center gap-2 rounded-md border px-2 py-1 text-xs"
          role="status"
          aria-live="polite"
          data-testid="lyrics-operation-feedback"
        >
          <span className="truncate" title={feedback.message}>{feedback.message}</span>
          {feedback.canUndo ? (
            <button
              type="button"
              className="control-focus shrink-0 rounded px-1 font-semibold underline underline-offset-2"
              onClick={documentController.undoOperation}
            >
              {copy.undoNow}
            </button>
          ) : null}
          <button
            type="button"
            className="control-focus flex size-6 shrink-0 items-center justify-center rounded hover:bg-black/10"
            onClick={documentController.dismissFeedback}
            aria-label={copy.dismissFeedback}
            title={copy.dismissFeedback}
            data-testid="lyrics-operation-feedback-dismiss"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>, footer
      ) : null}

      <LandscapeLineLimitAlert notice={landscapeLineLimitNotice} onDismiss={onDismissLandscapeLineLimitNotice} t={t} />

      <div
        ref={split.viewportRef}
        className="lyrics-workspace-split relative grid min-h-0 flex-1 min-w-0 overflow-hidden"
        style={splitStyle}
        data-side-by-side={sideBySide ? "true" : "false"}
        data-mobile-sidebar-open={mobileSidebarOpen ? "true" : "false"}
        data-sidebar-collapsed={sidebarCollapsed ? "true" : "false"}
        data-editor-ratio={split.geometry.ratio.toFixed(4)}
        data-testid="lyrics-workspace-split"
      >
        {/* The covered editor must leave the mobile drawer's focus and accessibility tree. */}
        <section
          id="lyrics-workspace-editor"
          className="lyrics-document-column flex min-h-0 min-w-0 flex-col overflow-hidden"
          aria-label={copy.manuscript}
          inert={!sideBySide && mobileSidebarOpen ? true : undefined}
        >
          <span className="sr-only">{copy.sharedScrollHint}</span>
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
            data-testid="lyrics-shared-scroll"
          >
            <div
              className={cn(
                "lyrics-editor-grid grid min-h-full min-w-0 items-start gap-3 px-1 pb-1 pt-0.5",
                showTranslation
                  ? "mx-auto w-full max-w-[88rem] grid-cols-2 max-[620px]:grid-cols-1"
                  : "mx-auto w-full max-w-[52rem] grid-cols-1"
              )}
              data-testid="lyrics-editor-columns"
              data-bilingual={showTranslation ? "true" : "false"}
            >
              {columns.map((column) => (
                <ManuscriptColumn
                  key={column.key}
                  column={column}
                  active={documentController.activeEditor === column.key}
                  activeLabel={copy.activeColumn}
                  canUndo={documentController.canUndo}
                  canRedo={documentController.canRedo}
                  onUndo={documentController.undoOperation}
                  onRedo={documentController.redoOperation}
                  onFocus={(event) => documentController.onEditorFocus(event, column.key)}
                  onCursor={(event) => documentController.updateCursor(event, column.key)}
                />
              ))}
            </div>
          </div>
        </section>

        {sideBySide && !sidebarCollapsed && split.geometry.viewportWidth > 0 ? (
          <div
            {...split.separatorProps}
            role="separator"
            aria-label={copy.resizeWorkspace}
            aria-controls="lyrics-workspace-editor lyrics-workspace-sidebar"
            aria-orientation="vertical"
            aria-valuemin={Math.round(split.geometry.minRatio * 100)}
            aria-valuemax={Math.round(split.geometry.maxRatio * 100)}
            aria-valuenow={Math.round(split.geometry.ratio * 100)}
            aria-valuetext={`${Math.round(split.geometry.ratio * 100)}%`}
            tabIndex={0}
            title={copy.resizeWorkspace}
            className="preview-workbench-resizer"
            data-testid="lyrics-workspace-resizer"
            data-dragging={split.isDragging ? "true" : "false"}
            style={{
              gridColumn: 2,
              right: "100%",
              width: split.geometry.gap
            }}
          />
        ) : null}

        {!sideBySide && mobileSidebarOpen ? (
          <button
            type="button"
            className="lyrics-sidebar-backdrop absolute inset-0 z-30 bg-black/35"
            onClick={closeMobileSidebar}
            tabIndex={-1}
            aria-label={copy.closeDrawer}
            data-testid="lyrics-sidebar-backdrop"
          />
        ) : null}

        <LyricsSidebar
          copy={copy}
          activeTab={sidebarTab}
          activeEditor={documentController.activeEditor}
          activeText={documentController.activeText}
          selection={documentController.activeSelection}
          lyrics={lyrics}
          translationText={translationText}
          translationEnabled={translationEnabled}
          locale={locale}
          themeColor={themeColor}
          t={t}
          open={sideBySide ? !sidebarCollapsed : mobileSidebarOpen}
          reviewCount={analysis.issues.length + (analysis.lineDifference ? 1 : 0) + (lineStatus.isOverLimit ? 1 : 0)}
          reviewPanel={<LyricsReviewPanel copy={copy} lineStatus={lineStatus} analysis={analysis} translationEnabled={showTranslation} onLocate={locateIssue} />}
          mobileDrawer={!sideBySide}
          focusIntent={focusIntent}
          isAITranslating={isAITranslating}
          showAiTranslate={showAiTranslate}
          aiPanel={aiPanel}
          translationHome={translationHome}
          toolNavigation={Boolean(toolRequest)}
          forceExpandMoreCleanup={toolRequest?.tool.id === "lrc" || toolRequest?.tool.id === "merge" || toolRequest?.tool.id === "tags"}
          onTabChange={(tab) => { setTranslationHome(false); onSidebarTabChange(tab); }}
          onCloseDrawer={closeMobileSidebar}
          onIntentHandled={() => setFocusIntent(null)}
          onBlankCleanup={documentController.blankCleanup}
          showKeepPreview={keepPreview}
          onKeepSelection={() => { setKeepPreview(false); documentController.keepSelection(); }}
          onCleanPaste={documentController.cleanPaste}
          onStripLrc={documentController.cleanLrc}
          onMergeSelectedLines={documentController.mergeLines}
          onRemoveParagraphTags={documentController.cleanParagraphTags}
          onTranslationEnabledChange={documentController.handleTranslationEnabledChange}
          onAITranslate={() => { setTranslationHome(false); onAITranslate(); }}
          onCloseAITranslate={onCloseAITranslate}
          onCancelAITranslate={onCancelAITranslate}
          onSplitAlternatingLyrics={documentController.splitAlternating}
          onFormatTranslation={documentController.formatTranslation}
          onSwapColumns={documentController.swapColumns}
        />
      </div>
    </div>
  );
}

type ManuscriptColumnConfig = {
  key: LyricsWorkbenchEditor;
  id: string;
  label: string;
  meta: string;
  value: string;
  placeholder: string;
  testId: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  measureRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  action?: ReactNode;
};

function ManuscriptColumn({
  column,
  active,
  activeLabel,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onFocus,
  onCursor
}: {
  column: ManuscriptColumnConfig;
  active: boolean;
  activeLabel: string;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onFocus: (event: FocusEvent<HTMLTextAreaElement>) => void;
  onCursor: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
}) {
  return (
    <div className="lyrics-editor-column min-w-0 rounded-lg border" data-editor-column-active={active ? "true" : "false"}>
      <div className="lyrics-editor-column-heading sticky top-0 z-10 flex h-11 items-center justify-between gap-2 rounded-t-lg border-b px-3 py-2 text-sm font-semibold">
        <label htmlFor={column.id} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
          <span className="shrink-0">{column.label}</span>
          {column.meta ? <span aria-hidden="true" className="app-text-subtle truncate text-xs font-normal">{column.meta}</span> : null}
          {active ? <span aria-hidden="true" className="sr-only">{activeLabel}</span> : null}
        </label>
        {column.action ? <div className="shrink-0">{column.action}</div> : null}
      </div>
      <div className="relative min-w-0">
        <textarea
          ref={column.textareaRef}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const node = event.currentTarget;
            if (event.key === "Escape") node.setSelectionRange(node.selectionEnd, node.selectionEnd);
            if ((!event.ctrlKey && !event.metaKey) || event.altKey) return;
            const key = event.key.toLowerCase();
            if (key !== "z" && key !== "y") return;
            const redo = key === "y" || event.shiftKey;
            if (redo ? canRedo : canUndo) {
              event.preventDefault();
              (redo ? onRedo : onUndo)();
            }
          }}
          id={column.id}
          value={column.value}
          onChange={column.onChange}
          onFocus={onFocus}
          onSelect={onCursor}
          onKeyUp={onCursor}
          onClick={onCursor}
          wrap="soft"
          placeholder={column.placeholder}
          className={`${EDITOR_FIELD_BASE_CLASS} control-focus`}
          data-testid={column.testId}
        />
        <textarea
          ref={column.measureRef}
          value={column.value}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          wrap="soft"
          className={EDITOR_FIELD_BASE_CLASS}
          data-lyrics-editor-measure="true"
          style={{
            position: "absolute",
            inset: "0 auto auto 0",
            width: "100%",
            height: "0px",
            minHeight: "0px",
            maxHeight: "none",
            visibility: "hidden",
            pointerEvents: "none",
            contain: "layout paint"
          }}
        />
      </div>
    </div>
  );
}
