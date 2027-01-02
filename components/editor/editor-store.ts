"use client";

import {
  createContext,
  useContext,
  useRef,
  useSyncExternalStore,
  type SetStateAction
} from "react";
import { defaultState } from "@/components/editor/editor-defaults";
import type { SongLinkAutoParseVisitIntent } from "@/components/editor/hooks/useEditorDocumentCommands";
import type { SettingsTabId } from "@/components/settings/settings-model";
import { cloneLyricDocument } from "@/lib/lyrics-document";
import {
  DEFAULT_USER_SETTINGS,
  type ExportFormatId,
  type ExportQualityId
} from "@/lib/settings/types";
import type {
  SettingsPersistenceIssue,
  SettingsPersistenceSource
} from "@/lib/settings/user-settings";
import type { AppState, FontScheme, SongInfo } from "@/lib/types";

export type ActiveSurface = "editor" | "examples" | "history" | "settings";
export type DeferredSurface = Exclude<ActiveSurface, "editor">;

export type EditorStoreState = {
  doc: AppState;
  currentStep: number;
  activeSurface: ActiveSurface;
  mountedSurfaces: Record<DeferredSurface, boolean>;
  requestedSettingsTab?: SettingsTabId;
  fontSchemePreview: FontScheme | null;
  isPreviewVisible: boolean;
  landscapeLineLimitNoticeRevision: number | null;
  songLinkAutoParseVisitIntent: SongLinkAutoParseVisitIntent;
  previewMeasurementKey: number;
  exportFormat: ExportFormatId;
  exportQuality: ExportQualityId;
  songInfoDraft?: SongInfo;
  restoredSongInfoDraft: { song: SongInfo; generation: number } | null;
  settingsPersistenceIssues: Partial<Record<SettingsPersistenceSource, SettingsPersistenceIssue>>;
  historyRecoveryMessage: string;
};

export type EditorStoreAction =
  | { type: "SET_DOC"; updater: SetStateAction<AppState> }
  | { type: "CHANGE_STEP"; step: number; autoParseVisitIntent?: SongLinkAutoParseVisitIntent }
  | { type: "OPEN_SURFACE"; surface: DeferredSurface; settingsTab?: SettingsTabId }
  | { type: "CLOSE_SURFACE" }
  | { type: "SET_PREVIEW_VISIBLE"; updater: SetStateAction<boolean> }
  | { type: "SET_FONT_SCHEME_PREVIEW"; preview: FontScheme | null }
  | { type: "SET_EXPORT_FORMAT"; format: ExportFormatId }
  | { type: "SET_EXPORT_QUALITY"; quality: ExportQualityId }
  | { type: "SET_SONG_INFO_DRAFT"; draft: SongInfo | undefined }
  | { type: "BUMP_PREVIEW_MEASUREMENT" }
  | { type: "BUMP_LANDSCAPE_NOTICE" }
  | { type: "DISMISS_LANDSCAPE_NOTICE" }
  | { type: "SET_PERSISTENCE_ISSUE"; source: SettingsPersistenceSource; issue: SettingsPersistenceIssue | null }
  | { type: "SET_HISTORY_RECOVERY_MESSAGE"; message: string }
  | { type: "CLEAR_TRANSIENT" }
  | { type: "RESET_REQUESTED_SETTINGS_TAB" }
  | {
      type: "RESTORE_AUTOSAVE";
      doc: AppState;
      step: number;
      exportFormat: ExportFormatId;
      exportQuality: ExportQualityId;
      songInfoDraft?: SongInfo;
    };

export function createInitialEditorStoreState(): EditorStoreState {
  return {
    doc: {
      ...defaultState,
      locale: "en",
      lyricDocument: cloneLyricDocument(defaultState.lyricDocument)
    },
    currentStep: 0,
    activeSurface: "editor",
    mountedSurfaces: { examples: false, history: false, settings: false },
    requestedSettingsTab: undefined,
    fontSchemePreview: null,
    isPreviewVisible: true,
    landscapeLineLimitNoticeRevision: null,
    songLinkAutoParseVisitIntent: { id: 0, allowAutoParse: true },
    previewMeasurementKey: 0,
    exportFormat: DEFAULT_USER_SETTINGS.defaultExportFormat,
    exportQuality: DEFAULT_USER_SETTINGS.defaultExportQuality,
    songInfoDraft: undefined,
    restoredSongInfoDraft: null,
    settingsPersistenceIssues: {},
    historyRecoveryMessage: ""
  };
}

function resolveUpdater<T>(updater: SetStateAction<T>, current: T): T {
  return typeof updater === "function" ? (updater as (prev: T) => T)(current) : updater;
}

export function editorReducer(state: EditorStoreState, action: EditorStoreAction): EditorStoreState {
  switch (action.type) {
    case "SET_DOC": {
      const nextDoc = resolveUpdater(action.updater, state.doc);
      return nextDoc === state.doc ? state : { ...state, doc: nextDoc };
    }
    case "CHANGE_STEP":
      return {
        ...state,
        currentStep: action.step,
        ...(action.autoParseVisitIntent ? { songLinkAutoParseVisitIntent: action.autoParseVisitIntent } : {})
      };
    case "OPEN_SURFACE": {
      const mountedSurfaces = state.mountedSurfaces[action.surface]
        ? state.mountedSurfaces
        : { ...state.mountedSurfaces, [action.surface]: true };
      const requestedSettingsTab = action.surface === "settings" ? action.settingsTab : state.requestedSettingsTab;
      return { ...state, activeSurface: action.surface, mountedSurfaces, requestedSettingsTab };
    }
    case "CLOSE_SURFACE":
      return state.activeSurface === "editor" ? state : { ...state, activeSurface: "editor" };
    case "SET_PREVIEW_VISIBLE": {
      const isPreviewVisible = resolveUpdater(action.updater, state.isPreviewVisible);
      return isPreviewVisible === state.isPreviewVisible ? state : { ...state, isPreviewVisible };
    }
    case "SET_FONT_SCHEME_PREVIEW":
      return state.fontSchemePreview === action.preview ? state : { ...state, fontSchemePreview: action.preview };
    case "SET_EXPORT_FORMAT":
      return state.exportFormat === action.format ? state : { ...state, exportFormat: action.format };
    case "SET_EXPORT_QUALITY":
      return state.exportQuality === action.quality ? state : { ...state, exportQuality: action.quality };
    case "SET_SONG_INFO_DRAFT":
      return state.songInfoDraft === action.draft ? state : { ...state, songInfoDraft: action.draft };
    case "BUMP_PREVIEW_MEASUREMENT":
      return { ...state, previewMeasurementKey: state.previewMeasurementKey + 1 };
    case "BUMP_LANDSCAPE_NOTICE":
      return { ...state, landscapeLineLimitNoticeRevision: (state.landscapeLineLimitNoticeRevision ?? 0) + 1 };
    case "DISMISS_LANDSCAPE_NOTICE":
      return state.landscapeLineLimitNoticeRevision === null ? state : { ...state, landscapeLineLimitNoticeRevision: null };
    case "SET_PERSISTENCE_ISSUE": {
      if (action.issue) {
        return {
          ...state,
          settingsPersistenceIssues: { ...state.settingsPersistenceIssues, [action.source]: action.issue }
        };
      }
      if (!(action.source in state.settingsPersistenceIssues)) return state;
      const next = { ...state.settingsPersistenceIssues };
      delete next[action.source];
      return { ...state, settingsPersistenceIssues: next };
    }
    case "SET_HISTORY_RECOVERY_MESSAGE":
      return state.historyRecoveryMessage === action.message ? state : { ...state, historyRecoveryMessage: action.message };
    case "CLEAR_TRANSIENT":
      return { ...state, fontSchemePreview: null, songInfoDraft: undefined };
    case "RESET_REQUESTED_SETTINGS_TAB":
      return state.requestedSettingsTab === undefined ? state : { ...state, requestedSettingsTab: undefined };
    case "RESTORE_AUTOSAVE":
      return {
        ...state,
        doc: action.doc,
        currentStep: action.step,
        exportFormat: action.exportFormat,
        exportQuality: action.exportQuality,
        songInfoDraft: action.songInfoDraft,
        restoredSongInfoDraft: action.songInfoDraft ? { song: action.songInfoDraft, generation: Date.now() } : null,
        songLinkAutoParseVisitIntent: { id: 0, allowAutoParse: false }
      };
  }
}

export type EditorStore = {
  getState: () => EditorStoreState;
  dispatch: (action: EditorStoreAction) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createEditorStore(): EditorStore {
  let state = createInitialEditorStoreState();
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = editorReducer(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

export const EditorStoreContext = createContext<EditorStore | null>(null);

export function useEditorStore(): EditorStore {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error("useEditorStore must be used inside EditorStoreContext.Provider");
  return store;
}

export function shallowEqual<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let index = 0; index < keysA.length; index += 1) {
    const key = keysA[index];
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

export function useEditorSelector<T>(
  store: EditorStore,
  selector: (state: EditorStoreState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  const cachedRef = useRef<{ hasValue: boolean; value: T }>({ hasValue: false, value: undefined as T });
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const next = selector(store.getState());
      if (cachedRef.current.hasValue && isEqual(cachedRef.current.value, next)) {
        return cachedRef.current.value;
      }
      cachedRef.current = { hasValue: true, value: next };
      return next;
    },
    () => selector(store.getState())
  );
}

export function useEditorStoreSelector<T>(
  selector: (state: EditorStoreState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  return useEditorSelector(useEditorStore(), selector, isEqual);
}
