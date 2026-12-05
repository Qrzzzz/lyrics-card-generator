import type { Locale } from "../../lib/types";
import enWorkspaceCopy from "../../lib/locales/lyrics-workspace/en";

export type LyricsWorkspaceCopy = {
  separatorTool: string;
  invisibleTool: string;
  duplicateTool: string;
  longLineTool: string;
  fetchTool: string;
  manuscript: string;
  original: string;
  translation: string;
  currentPosition: string;
  sharedScrollHint: string;
  commandBar: string;
  sidebar: string;
  openDrawer: string;
  closeDrawer: string;
  cleanupTab: string;
  translationTab: string;
  reviewTab: string;
  activeColumnScope: string;
  selectedLinesScope: string;
  synchronizedScope: string;
  undo: string;
  redo: string;
  undoNow: string;
  keepSelection: string;
  keptSelectionResult: string;
  aiShortcut: string;
  stripLrcShortcut: string;
  cleanupHeading: string;
  commonCleanupHeading: string;
  moreCleanupHeading: string;
  scopeHeading: string;
  activeColumn: string;
  alignedColumns: string;
  alignedColumnsHint: string;
  blankLinesHeading: string;
  trimBlankLines: string;
  collapseBlankLines: string;
  removeBlankLines: string;
  removeBlankLinesPreview: string;
  confirmRemoveBlankLines: string;
  cleanPaste: string;
  cleanPasteHint: string;
  lrcHeading: string;
  previewLrc: string;
  applyLrc: string;
  lrcPreview: string;
  mergeHeading: string;
  mergeSelectedLines: string;
  mergeSelectionHint: string;
  tagsHeading: string;
  previewTags: string;
  removeTags: string;
  noTags: string;
  translationHeading: string;
  columnToolsHeading: string;
  splitPreview: string;
  splitApply: string;
  splitSummary: string;
  formatTranslation: string;
  swapPreview: string;
  swapApply: string;
  swapSummary: string;
  alignmentHeading: string;
  alignmentOk: string;
  alignmentDisabled: string;
  alignmentMismatch: string;
  locateLine: string;
  reviewHeading: string;
  lineBudgetLabel: string;
  budgetRemaining: string;
  budgetExceeded: string;
  issueHeading: string;
  noIssues: string;
  previousIssues: string;
  nextIssues: string;
  longLineIssue: string;
  duplicateLineIssue: string;
  invisibleIssue: string;
  noChanges: string;
  removedLinesResult: string;
  cleanedPasteResult: string;
  cleanedLrcResult: string;
  mergedResult: string;
  tagsRemovedResult: string;
  synchronizedResult: string;
  formattedResult: string;
  splitResult: string;
  swappedResult: string;
  undoneResult: string;
  redoneResult: string;
};

const loadedWorkspaceCopy: Partial<Record<Locale, LyricsWorkspaceCopy>> = {
  en: enWorkspaceCopy
};
const pendingLoads: Partial<Record<Locale, Promise<LyricsWorkspaceCopy>>> = {};

export async function loadLyricsWorkspaceCopy(locale: Locale): Promise<LyricsWorkspaceCopy> {
  const cached = loadedWorkspaceCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: LyricsWorkspaceCopy;
    switch (locale) {
      case "zh":
        loaded = (await import("../../lib/locales/lyrics-workspace/zh")).default;
        break;
      case "zh-TW":
        loaded = (await import("../../lib/locales/lyrics-workspace/zh-TW")).default;
        break;
      case "fr":
        loaded = (await import("../../lib/locales/lyrics-workspace/fr")).default;
        break;
      case "ja":
        loaded = (await import("../../lib/locales/lyrics-workspace/ja")).default;
        break;
      case "es":
        loaded = (await import("../../lib/locales/lyrics-workspace/es")).default;
        break;
      default:
        loaded = enWorkspaceCopy;
        break;
    }
    loadedWorkspaceCopy[locale] = loaded;
    delete pendingLoads[locale];
    return loaded;
  })();

  pendingLoads[locale] = loader;
  return loader;
}

export function getLyricsWorkspaceCopy(locale: Locale) {
  return loadedWorkspaceCopy[locale] ?? enWorkspaceCopy;
}

export function formatLyricsWorkspaceCopy(
  template: string,
  values: Record<string, string | number>
) {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => (
    values[key] === undefined ? match : String(values[key])
  ));
}
