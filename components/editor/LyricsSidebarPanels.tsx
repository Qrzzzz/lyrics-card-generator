"use client";

import {
  type CSSProperties,
  type Ref,
  type ReactNode,
  useEffect,
  useMemo,
  useState
} from "react";
import { ChevronDown } from "lucide-react";
import { AiTranslateButton } from "@/components/lyrics/AiTranslateButton";
import {
  formatLyricsWorkspaceCopy,
  type LyricsWorkspaceCopy
} from "@/components/editor/lyrics-workspace-copy";
import { Section, ToggleRow } from "@/components/ui/controls";
import { getAIUiCopy } from "@/lib/ai/ui-copy";
import type { createT } from "@/lib/i18n";
import {
  cleanSynchronizedBlankRows,
  formatChineseTranslation,
  previewParagraphTags,
  removeAllBlankLines,
  resolveLyricsTextScope,
  splitAlternatingLyrics,
  stripLrcTimeline,
  type LyricsBlankMode,
  type LyricsTextSelection,
  type LyricsWorkbenchEditor
} from "@/lib/lyrics-document";
import { getLyricsToolsCopy } from "@/lib/lyrics-tools-copy";
import type { Locale } from "@/lib/types";
import { cn } from "@/lib/utils";

export type LyricsSidebarPanelProps = {
  copy: LyricsWorkspaceCopy;
  activeEditor: LyricsWorkbenchEditor;
  activeText: string;
  selection: LyricsTextSelection;
  lyrics: string;
  translationText: string;
  translationEnabled: boolean;
  locale: Locale;
  themeColor: string;
  t: ReturnType<typeof createT>;
  isAITranslating: boolean;
  showAiTranslate: boolean;
  onBlankCleanup: (mode: LyricsBlankMode, synchronized: boolean) => void;
  onKeepSelection: () => void;
  onInsertSeparator: () => void;
  onCleanPaste: () => void;
  onStripLrc: () => void;
  onMergeSelectedLines: () => void;
  onRemoveParagraphTags: () => void;
  onTranslationEnabledChange: (enabled: boolean) => void;
  onAITranslate: () => void;
  onSplitAlternatingLyrics: (lyrics: string, translationText: string) => void;
  onFormatTranslation: (translationText: string) => void;
  onSwapColumns: () => void;
  forceExpandMoreCleanup?: boolean;
};

export function LyricsCleanupPanel({
  copy,
  activeEditor,
  activeText,
  selection,
  lyrics,
  translationText,
  translationEnabled,
  locale,
  onBlankCleanup,
  onCleanPaste,
  onKeepSelection,
  onInsertSeparator,
  onStripLrc,
  onMergeSelectedLines,
  onRemoveParagraphTags,
  forceExpandMoreCleanup = false
}: LyricsSidebarPanelProps) {
  const nav = getLyricsToolsCopy(locale);
  const [synchronized, setSynchronized] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const synchronizedActive = synchronized && translationEnabled;

  useEffect(() => {
    if (!translationEnabled) setSynchronized(false);
  }, [translationEnabled]);

  const scope = resolveLyricsTextScope(activeText, selection);
  const selectedLineCount = scope.hasSelection ? scope.endLine - scope.startLine + 1 : 0;
  const lrcPreview = useMemo(() => stripLrcTimeline(activeText, selection), [activeText, selection]);
  const tags = useMemo(() => previewParagraphTags(activeText, selection), [activeText, selection]);
  const cleanupCount = (lrcPreview.stats.timestamps ?? 0) + (lrcPreview.stats.metadata ?? 0);
  const specializedIssueCount = cleanupCount + tags.length;
  const isMoreOpen = moreExpanded || specializedIssueCount > 0 || selectedLineCount >= 2 || forceExpandMoreCleanup;
  const activeLabel = activeEditor === "translation" ? copy.translation : copy.original;
  const scopeSummary = formatLyricsWorkspaceCopy(
    scope.hasSelection ? copy.selectedLinesScope : copy.activeColumnScope,
    { label: activeLabel, start: scope.startLine, end: scope.endLine }
  );
  const synchronizedScopeSummary = scope.hasSelection
    ? formatLyricsWorkspaceCopy(copy.synchronizedScope, { start: scope.startLine, end: scope.endLine })
    : formatLyricsWorkspaceCopy(copy.activeColumnScope, { label: `${copy.original}/${copy.translation}` });
  const removeAllCount = synchronizedActive
    ? cleanSynchronizedBlankRows({
        lyrics,
        translationText,
        mode: "all",
        lineRange: scope.hasSelection ? { startLine: scope.startLine, endLine: scope.endLine } : undefined
      }).removedRows
    : removeAllBlankLines(activeText, selection).stats.removedLines ?? 0;
  const removeAllScope = synchronizedActive ? synchronizedScopeSummary : scopeSummary;
  const displayedScope = synchronizedActive ? synchronizedScopeSummary : scopeSummary;

  const blankCleanupActions: Array<{ label: string; mode: LyricsBlankMode; testId: string }> = [
    { label: copy.trimBlankLines, mode: "trim", testId: "lyrics-cleanup-blank-trim" },
    { label: copy.collapseBlankLines, mode: "collapse", testId: "lyrics-cleanup-blank-collapse" }
  ];

  return (
    <div className="grid gap-3">
      <div className="lyrics-sidebar-context" data-testid="lyrics-cleanup-context">
        <div className="flex min-w-0 items-center gap-2 px-0.5">
          <span className="app-text-subtle shrink-0 text-xs font-semibold uppercase tracking-[0.08em]">
            {copy.scopeHeading}
          </span>
          <strong
            className="app-text-primary min-w-0 flex-1 break-words text-right text-xs font-semibold"
            data-testid="lyrics-cleanup-scope-summary"
            title={displayedScope}
          >
            {displayedScope}
          </strong>
        </div>
        {translationEnabled ? (
          <div
            role="group"
            aria-label={copy.scopeHeading}
            className="segmented-control lyrics-sidebar-choice-grid grid grid-cols-2"
            style={{
              "--segmented-count": 2,
              "--segmented-active-translate": synchronizedActive ? "100%" : "0%"
            } as CSSProperties}
          >
            <span className="segmented-control__active-indicator" aria-hidden="true" />
            <ChoiceButton selected={!synchronizedActive} onClick={() => setSynchronized(false)} label={copy.activeColumn} testId="lyrics-cleanup-scope-active" />
            <ChoiceButton selected={synchronizedActive} onClick={() => setSynchronized(true)} label={copy.alignedColumns} testId="lyrics-cleanup-scope-synchronized" />
          </div>
        ) : null}
        {synchronizedActive ? (
          <p className="app-text-subtle px-0.5 text-xs leading-5">{copy.alignedColumnsHint}</p>
        ) : null}
      </div>

      <div className="grid gap-2">
        <PreviewToolAction
          label={copy.keepSelection}
          testId="lyrics-command-keep-selection"
          previewTestId="lyrics-keep-selection-preview"
          disabled={!scope.hasSelection}
          showPreview={scope.hasSelection}
          danger
          applyLabel={nav.keepConfirm}
          applyTestId="lyrics-keep-selection-apply"
          applyDanger
          closeOnApply
          onApply={onKeepSelection}
          previewBody={(
            <>
              <p>{nav.keepPreview}</p>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">
                {activeText.slice(selection.start, selection.end)}
              </pre>
            </>
          )}
        />
        <ToolButton label={copy.separatorTool} testId="lyrics-tool-insert-separator" onClick={onInsertSeparator} />
      </div>

      <PanelSection title={copy.commonCleanupHeading} testId="lyrics-cleanup-section-common">
        <OperationGroup title={copy.blankLinesHeading}>
          {blankCleanupActions.map((item) => (
            <OperationItem key={item.testId}>
              <ToolButton label={item.label} onClick={() => onBlankCleanup(item.mode, synchronizedActive)} testId={item.testId} />
            </OperationItem>
          ))}
          <OperationItem>
            <PreviewToolAction
              label={copy.removeBlankLines}
              testId="lyrics-cleanup-blank-all-preview"
              previewTestId="lyrics-cleanup-blank-all-preview-result"
              danger
              applyLabel={copy.confirmRemoveBlankLines}
              applyTestId="lyrics-cleanup-blank-all"
              applyDisabled={removeAllCount === 0}
              applyDanger
              closeOnApply
              onApply={() => onBlankCleanup("all", synchronizedActive)}
              previewBody={(
                <p>{formatLyricsWorkspaceCopy(copy.removeBlankLinesPreview, { count: removeAllCount, scope: removeAllScope })}</p>
              )}
            />
          </OperationItem>
        </OperationGroup>

        <OperationGroup testId="lyrics-cleanup-section-paste">
          <OperationItem>
            <ToolButton label={copy.cleanPaste} description={copy.cleanPasteHint} onClick={onCleanPaste} testId="lyrics-cleanup-paste" />
          </OperationItem>
        </OperationGroup>
      </PanelSection>

      <details
        className="lyrics-sidebar-more"
        data-testid="lyrics-cleanup-more"
        open={isMoreOpen}
        onToggle={(event) => setMoreExpanded(event.currentTarget.open)}
      >
        <summary className="lyrics-sidebar-more__summary control-focus">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{copy.moreCleanupHeading}</span>
            {specializedIssueCount > 0 ? (
              <span className="status-info rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                {Math.min(99, specializedIssueCount)}
              </span>
            ) : null}
          </span>
          <ChevronDown className="lyrics-sidebar-more__chevron size-4" aria-hidden="true" />
        </summary>
        <div className="lyrics-sidebar-more__content">
          <OperationGroup title={copy.lrcHeading} testId="lyrics-cleanup-section-lrc">
            <OperationItem>
              <PreviewToolAction
                label={copy.previewLrc}
                testId="lyrics-cleanup-lrc-preview"
                previewTestId="lyrics-cleanup-lrc-preview-result"
                applyLabel={copy.applyLrc}
                applyTestId="lyrics-cleanup-lrc-apply"
                applyDisabled={cleanupCount === 0}
                onApply={onStripLrc}
                previewBody={(
                  <p>{formatLyricsWorkspaceCopy(copy.lrcPreview, {
                    timestamps: lrcPreview.stats.timestamps ?? 0,
                    metadata: lrcPreview.stats.metadata ?? 0
                  })}</p>
                )}
              />
            </OperationItem>
          </OperationGroup>

          <OperationGroup title={copy.mergeHeading} testId="lyrics-cleanup-section-merge">
            <OperationItem>
              <ToolButton
                label={selectedLineCount >= 2 ? formatLyricsWorkspaceCopy(copy.mergeSelectedLines, { count: selectedLineCount }) : copy.mergeHeading}
                description={selectedLineCount < 2 ? copy.mergeSelectionHint : undefined}
                onClick={onMergeSelectedLines}
                disabled={selectedLineCount < 2}
                testId="lyrics-merge-selected"
              />
            </OperationItem>
          </OperationGroup>

          <OperationGroup title={copy.tagsHeading} testId="lyrics-cleanup-section-tags">
            <OperationItem>
              <PreviewToolAction
                label={copy.previewTags}
                testId="lyrics-tags-preview"
                previewTestId="lyrics-tags-preview-result"
                applyLabel={tags.length > 0 ? formatLyricsWorkspaceCopy(copy.removeTags, { count: tags.length }) : undefined}
                applyTestId="lyrics-tags-apply"
                applyDanger
                onApply={onRemoveParagraphTags}
                previewBody={tags.length > 0 ? (
                  <ul className="grid gap-1 font-mono text-xs">
                    {tags.slice(0, 8).map((tag) => <li key={`${tag.line}-${tag.text}`}>{tag.line}: {tag.text}</li>)}
                  </ul>
                ) : <p>{copy.noTags}</p>}
              />
            </OperationItem>
          </OperationGroup>
        </div>
      </details>
    </div>
  );
}

export function LyricsTranslationPanel({
  copy,
  locale,
  lyrics,
  translationText,
  translationEnabled,
  themeColor,
  t,
  isAITranslating,
  showAiTranslate,
  onTranslationEnabledChange,
  onAITranslate,
  onSplitAlternatingLyrics,
  onFormatTranslation,
  onSwapColumns,
  aiButtonRef
}: LyricsSidebarPanelProps & { aiButtonRef: Ref<HTMLButtonElement> }) {
  const split = useMemo(() => splitAlternatingLyrics(lyrics, locale), [locale, lyrics]);
  const aiCopy = getAIUiCopy(locale);

  return (
    <div className="grid gap-3">
      <section className="lyrics-sidebar-primary" data-testid="lyrics-translation-primary">
        <p className="app-text-subtle px-0.5 text-xs font-semibold uppercase tracking-[0.08em]">
          {copy.translationHeading}
        </p>
        <ToggleRow
          label={t("enableTranslation")}
          checked={translationEnabled}
          onChange={onTranslationEnabledChange}
          size="sm"
          testId="translation-toggle"
          className="lyrics-sidebar-primary__toggle"
        />
        {showAiTranslate ? (
          <div className="rounded-md" data-testid="lyrics-ai-entry">
            <AiTranslateButton
              buttonRef={aiButtonRef}
              label={isAITranslating ? aiCopy.translating : aiCopy.aiTranslate}
              loading={isAITranslating}
              themeColor={themeColor}
              onClick={onAITranslate}
            />
          </div>
        ) : null}
      </section>

      <PanelSection title={copy.columnToolsHeading} testId="lyrics-translation-column-tools">
        <OperationGroup testId="lyrics-translation-section-split">
          <OperationItem>
            <PreviewToolAction
              label={copy.splitPreview}
              testId="lyrics-split-preview"
              previewTestId="lyrics-split-preview-result"
              applyLabel={copy.splitApply}
              applyTestId="lyrics-split-apply"
              applyDisabled={!split.lyrics && !split.translationText}
              onApply={() => onSplitAlternatingLyrics(split.lyrics, split.translationText)}
              previewBody={(
                <p>{formatLyricsWorkspaceCopy(copy.splitSummary, {
                  original: countRows(split.lyrics),
                  translation: countRows(split.translationText)
                })}</p>
              )}
            />
          </OperationItem>
        </OperationGroup>

        <OperationGroup testId="lyrics-translation-section-format">
          <OperationItem>
            <ToolButton
              label={copy.formatTranslation}
              onClick={() => onFormatTranslation(formatChineseTranslation(translationText))}
              disabled={!translationText}
              testId="lyrics-format-translation"
            />
          </OperationItem>
        </OperationGroup>

        <OperationGroup testId="lyrics-translation-section-swap">
          <OperationItem>
            <PreviewToolAction
              label={copy.swapPreview}
              testId="lyrics-swap-preview"
              previewTestId="lyrics-swap-preview-result"
              disabled={!translationText}
              danger
              applyLabel={copy.swapApply}
              applyTestId="lyrics-swap-apply"
              applyDanger
              onApply={onSwapColumns}
              previewBody={<p>{copy.swapSummary}</p>}
            />
          </OperationItem>
        </OperationGroup>
      </PanelSection>
    </div>
  );
}

function PreviewToolAction({
  label,
  testId,
  previewTestId,
  disabled = false,
  showPreview = true,
  danger = false,
  previewBody,
  applyLabel,
  applyTestId,
  applyDisabled = false,
  applyDanger = false,
  closeOnApply = false,
  onApply
}: {
  label: string;
  testId: string;
  previewTestId: string;
  disabled?: boolean;
  showPreview?: boolean;
  danger?: boolean;
  previewBody: ReactNode;
  applyLabel?: string;
  applyTestId: string;
  applyDisabled?: boolean;
  applyDanger?: boolean;
  closeOnApply?: boolean;
  onApply: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ToolButton
        label={label}
        testId={testId}
        disabled={disabled}
        danger={danger}
        onClick={() => setOpen((value) => !value)}
      />
      {open && showPreview ? (
        <div className="status-info grid gap-2.5 rounded-lg border p-3 text-xs leading-relaxed" data-testid={previewTestId}>
          {previewBody}
          {applyLabel ? (
            <ToolButton
              label={applyLabel}
              testId={applyTestId}
              disabled={applyDisabled}
              danger={applyDanger}
              onClick={() => {
                onApply();
                if (closeOnApply) setOpen(false);
              }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function PanelSection({
  title,
  children,
  description,
  testId
}: {
  title: string;
  children: ReactNode;
  description?: ReactNode;
  testId?: string;
}) {
  return (
    <Section
      title={title}
      description={description}
      variant="plain"
      className="lyrics-sidebar-section"
      contentClassName="gap-2.5"
      testId={testId}
    >
      {children}
    </Section>
  );
}

function OperationGroup({ title, children, testId }: { title?: string; children: ReactNode; testId?: string }) {
  return (
    <div className="lyrics-sidebar-operation-group" data-testid={testId}>
      {title ? (
        <p className="app-text-subtle px-1 text-xs font-semibold uppercase tracking-[0.08em]">
          {title}
        </p>
      ) : null}
      <div className="lyrics-sidebar-operation-list">{children}</div>
    </div>
  );
}

function OperationItem({ children }: { children: ReactNode }) {
  return <div className="lyrics-sidebar-operation">{children}</div>;
}

function ChoiceButton({
  label,
  selected,
  onClick,
  testId,
  disabled = false
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "segmented-control__item control-focus control-disabled relative z-[2] min-h-11 min-w-0 rounded-lg px-2 text-sm font-semibold",
        selected && "app-text-primary"
      )}
      aria-pressed={selected}
      data-selected={selected ? "true" : "false"}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      {label}
    </button>
  );
}

function ToolButton({
  label,
  description,
  onClick,
  testId,
  disabled = false,
  danger = false
}: {
  label: string;
  description?: string;
  onClick: () => void;
  testId: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "control-surface lyrics-sidebar-action control-focus control-disabled flex min-h-11 w-full items-start rounded-lg px-2.5 py-2 text-left text-sm font-medium leading-5",
        danger && "lyrics-sidebar-action--danger"
      )}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      <span className="min-w-0 flex-1">
        <span className="app-text-primary block">{label}</span>
        {description ? (
          <span className="app-text-subtle mt-0.5 block text-xs font-normal leading-5">{description}</span>
        ) : null}
      </span>
    </button>
  );
}

function countRows(text: string) {
  return text ? text.split(/\r\n?|\n/u).length : 0;
}
