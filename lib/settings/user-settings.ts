import methods from "@/shared/support-addresses.json";
import { useSyncExternalStore } from "react";
import { DEFAULT_PALETTE } from "@/lib/palette-background";
import type { AppState } from "@/lib/types";
import { DEFAULT_USER_SETTINGS, getExportPixelRatio, type ExportFormatId, type ExportQualityId, type EffectiveUiThemeId, type UiAccentMode, type UiAccentPresetId, type UiThemeMode, type UserSettings } from "@/lib/settings/types";
import type { ImportHistoryLimit } from "@/lib/import-history";

// Shared with the desktop copy boundary. Public addresses only, never secrets.
export const SUPPORT_METHODS = methods;

export type SettingsPersistenceSource = "preferences" | "ai";

export type SettingsPersistenceIssue = {
  message: string;
  retryLabel: string;
  retry: () => Promise<void>;
};

export type SettingsPersistenceIssueChange = (
  source: SettingsPersistenceSource,
  issue: SettingsPersistenceIssue | null
) => void;

const query = "(prefers-color-scheme: dark)";
export function getSystemDarkAppearance(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(query).matches : false;
}
function subscribe(listener: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const serverSnapshot = () => false;
export function useSystemDarkAppearance() {
  return useSyncExternalStore(subscribe, getSystemDarkAppearance, serverSnapshot);
}

type FireAndForgetSaveCallbacks = {
  onSuccess: () => void;
  onError: (error: unknown) => void;
};

/**
 * Starts a UI persistence action without making the event handler async while
 * still consuming both synchronous throws and asynchronous rejections.
 */
export function runFireAndForgetSave(
  operation: () => void | Promise<void>,
  { onSuccess, onError }: FireAndForgetSaveCallbacks
) {
  try {
    void Promise.resolve(operation())
      .then(onSuccess)
      .catch(onError);
  } catch (error) {
    onError(error);
  }
}

export const UI_ACCENT_PRESETS = {
  red: "#EF4444",
  orange: "#F97316",
  yellow: "#EAB308",
  green: "#22C55E",
  blue: "#3B82F6",
  purple: "#7C3AED"
} as const;

export function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  const match = trimmed.match(/^#?([0-9a-f]{6})$/i);
  return match ? `#${match[1].toUpperCase()}` : fallback;
}

export function resolveUiAccentColor(input: {
  settings: UserSettings;
  palette?: AppState["palette"];
}): string {
  if (input.settings.uiAccentMode === "preset") {
    return UI_ACCENT_PRESETS[input.settings.uiAccentPreset];
  }

  if (input.settings.uiAccentMode === "custom") {
    return normalizeHexColor(input.settings.uiCustomAccentColor, UI_ACCENT_PRESETS.purple);
  }

  return input.palette?.primary ?? DEFAULT_PALETTE.primary;
}

export const UI_FONT_FAMILY_MAX_LENGTH = 160;

export type UiFontFamilyValidation =
  | { valid: true; value: string }
  | { valid: false; value: "" };

/**
 * Accepts a conservative CSS font-family list without accepting arbitrary CSS.
 * The result is safe to assign as a style value and remains human-editable.
 */
export function validateUiFontFamily(input: unknown): UiFontFamilyValidation {
  if (typeof input !== "string") return { valid: false, value: "" };
  const trimmed = input.trim();
  if (!trimmed) return { valid: true, value: "" };
  if (trimmed.length > UI_FONT_FAMILY_MAX_LENGTH) return { valid: false, value: "" };
  if (/[\u0000-\u001F\u007F;{}<>\\]/u.test(trimmed)) return { valid: false, value: "" };
  if (/\b(?:url|var|expression)\s*\(/iu.test(trimmed) || /[()]/u.test(trimmed)) {
    return { valid: false, value: "" };
  }

  const families = trimmed.split(",");
  if (families.some((family) => !family.trim())) return { valid: false, value: "" };
  const normalized: string[] = [];
  for (const family of families) {
    const value = family.trim();
    const quote = value[0] === "\"" || value[0] === "'" ? value[0] : "";
    const content = quote ? value.slice(1, -1) : value;
    if (quote && value.at(-1) !== quote) return { valid: false, value: "" };
    if (!content || !/^[\p{L}\p{M}\p{N}\s_-]+$/u.test(content)) {
      return { valid: false, value: "" };
    }
    const compact = content.replace(/\s+/gu, " ").trim();
    normalized.push(quote ? `${quote}${compact}${quote}` : compact);
  }
  return { valid: true, value: normalized.join(", ") };
}

export function normalizeUiFontFamily(input: unknown) {
  const result = validateUiFontFamily(input);
  return result.valid ? result.value : "";
}

export const USER_SETTINGS_STORAGE_KEY = "lyric-card-generator-user-settings";

const THEME_MODES = new Set<UiThemeMode>(["album-dynamic", "dark", "light", "system"]);
const ACCENT_MODES = new Set<UiAccentMode>(["album-dynamic", "preset", "custom"]);
const ACCENT_PRESETS = new Set<UiAccentPresetId>(["red", "orange", "yellow", "green", "blue", "purple"]);
const QUALITIES = new Set<ExportQualityId>(["low", "medium", "high"]);
const EXPORT_FORMATS = new Set<ExportFormatId>(["png", "webp", "jpg"]);
const IMPORT_HISTORY_LIMITS = new Set<ImportHistoryLimit>(["none", 5, 10, "unlimited"]);

type UserSettingsInput = Partial<UserSettings> & Record<string, unknown>;

function normalizeThemeMode(source: UserSettingsInput): UiThemeMode {
  if (THEME_MODES.has(source.uiThemeMode as UiThemeMode)) {
    return source.uiThemeMode as UiThemeMode;
  }

  if (source.uiTheme === "dark" || source.uiTheme === "dark-acrylic" || source.uiTheme === "dark-pink") {
    return "dark";
  }

  if (source.uiTheme === "light" || source.uiTheme === "light-acrylic" || source.uiTheme === "light-blue") {
    return "light";
  }

  return DEFAULT_USER_SETTINGS.uiThemeMode;
}

function normalizeAcrylicEnabled(source: UserSettingsInput, uiThemeMode: UiThemeMode): boolean {
  if (uiThemeMode === "album-dynamic") {
    return false;
  }

  if (typeof source.uiAcrylicEnabled === "boolean") {
    return source.uiAcrylicEnabled;
  }

  return source.uiTheme === "dark-acrylic" || source.uiTheme === "light-acrylic";
}

function normalizeAccentMode(source: UserSettingsInput, customAccentColor: string): UiAccentMode {
  if (ACCENT_MODES.has(source.uiAccentMode as UiAccentMode)) {
    return source.uiAccentMode as UiAccentMode;
  }

  const legacyAccentColor = normalizeHexColor(source.uiAccentColor, UI_ACCENT_PRESETS.purple);
  if (legacyAccentColor !== UI_ACCENT_PRESETS.purple && customAccentColor === legacyAccentColor) {
    return "custom";
  }

  return DEFAULT_USER_SETTINGS.uiAccentMode;
}

function normalizeAccentPreset(value: unknown): UiAccentPresetId {
  return ACCENT_PRESETS.has(value as UiAccentPresetId)
    ? value as UiAccentPresetId
    : DEFAULT_USER_SETTINGS.uiAccentPreset;
}

function normalizeExportQuality(value: unknown): ExportQualityId {
  if (value === "ultra") {
    return "high";
  }

  return QUALITIES.has(value as ExportQualityId)
    ? value as ExportQualityId
    : DEFAULT_USER_SETTINGS.defaultExportQuality;
}

function normalizeExportFormat(value: unknown): ExportFormatId {
  return EXPORT_FORMATS.has(value as ExportFormatId)
    ? value as ExportFormatId
    : DEFAULT_USER_SETTINGS.defaultExportFormat;
}

function normalizeImportHistoryLimit(value: unknown): ImportHistoryLimit {
  return IMPORT_HISTORY_LIMITS.has(value as ImportHistoryLimit)
    ? value as ImportHistoryLimit
    : DEFAULT_USER_SETTINGS.importHistoryLimit;
}

export function normalizeUserSettings(input: unknown): UserSettings {
  // Persisted settings may come from older schemas or manual edits. Derive
  // dependent values here so callers always receive one canonical shape.
  const source = input && typeof input === "object" ? input as UserSettingsInput : {};
  const uiThemeMode = normalizeThemeMode(source);
  const customAccentColor = normalizeHexColor(
    source.uiCustomAccentColor ?? source.uiAccentColor,
    DEFAULT_USER_SETTINGS.uiCustomAccentColor
  );
  const quality = normalizeExportQuality(source.defaultExportQuality);

  return {
    version: 1,
    sparkCursorEnabled: typeof source.sparkCursorEnabled === "boolean" ? source.sparkCursorEnabled : true,
    previewMotionEnabled: source.previewMotionEnabled !== false,
    reduceMotionEnabled: source.reduceMotionEnabled === true,
    uiThemeMode,
    uiTitlebarStyle: source.uiTitlebarStyle === "windows" ? "windows" : DEFAULT_USER_SETTINGS.uiTitlebarStyle,
    uiAcrylicEnabled: normalizeAcrylicEnabled(source, uiThemeMode),
    uiFontFamily: normalizeUiFontFamily(source.uiFontFamily),
    uiTextSize: source.uiTextSize === "large" || source.uiTextSize === "extra-large" ? source.uiTextSize : "standard",
    uiAccentMode: normalizeAccentMode(source, customAccentColor),
    uiAccentPreset: normalizeAccentPreset(source.uiAccentPreset),
    uiCustomAccentColor: customAccentColor,
    defaultShowGeneratedWatermark: source.defaultShowGeneratedWatermark === true,
    defaultShowSharedBy: source.defaultShowSharedBy === true,
    defaultSharedByText: typeof source.defaultSharedByText === "string"
      ? source.defaultSharedByText.slice(0, 120)
      : DEFAULT_USER_SETTINGS.defaultSharedByText,
    defaultExportFormat: normalizeExportFormat(source.defaultExportFormat),
    defaultExportQuality: quality,
    // Pixel ratio is derived from the quality id and never trusted independently.
    defaultExportPixelRatio: getExportPixelRatio(quality),
    importHistoryLimit: normalizeImportHistoryLimit(source.importHistoryLimit),
    firstLaunchLanguageSelected: source.firstLaunchLanguageSelected === true
  };
}

export function loadUserSettings(): UserSettings {
  if (typeof window === "undefined") return structuredClone(DEFAULT_USER_SETTINGS);
  try {
    return normalizeUserSettings(JSON.parse(window.localStorage.getItem(USER_SETTINGS_STORAGE_KEY) || "null"));
  } catch {
    return structuredClone(DEFAULT_USER_SETTINGS);
  }
}

export function saveUserSettings(settings: UserSettings): UserSettings {
  const normalized = normalizeUserSettings(settings);
  if (typeof window !== "undefined") {
    window.localStorage.setItem(USER_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

export function resetUserSettings(
  current = loadUserSettings(),
  options: { persist?: boolean } = {}
): UserSettings {
  const reset = normalizeUserSettings({
    ...current,
    sparkCursorEnabled: DEFAULT_USER_SETTINGS.sparkCursorEnabled,
    previewMotionEnabled: DEFAULT_USER_SETTINGS.previewMotionEnabled,
    reduceMotionEnabled: DEFAULT_USER_SETTINGS.reduceMotionEnabled,
    uiThemeMode: DEFAULT_USER_SETTINGS.uiThemeMode,
    uiTitlebarStyle: DEFAULT_USER_SETTINGS.uiTitlebarStyle,
    uiAcrylicEnabled: DEFAULT_USER_SETTINGS.uiAcrylicEnabled,
    uiFontFamily: DEFAULT_USER_SETTINGS.uiFontFamily,
    uiTextSize: DEFAULT_USER_SETTINGS.uiTextSize,
    uiAccentMode: DEFAULT_USER_SETTINGS.uiAccentMode,
    uiAccentPreset: DEFAULT_USER_SETTINGS.uiAccentPreset,
    uiCustomAccentColor: DEFAULT_USER_SETTINGS.uiCustomAccentColor,
    defaultShowGeneratedWatermark: DEFAULT_USER_SETTINGS.defaultShowGeneratedWatermark,
    defaultShowSharedBy: DEFAULT_USER_SETTINGS.defaultShowSharedBy,
    defaultSharedByText: DEFAULT_USER_SETTINGS.defaultSharedByText,
    defaultExportFormat: DEFAULT_USER_SETTINGS.defaultExportFormat,
    defaultExportQuality: DEFAULT_USER_SETTINGS.defaultExportQuality
  });
  return options.persist === false ? reset : saveUserSettings(reset);
}

export function resolveEffectiveUiThemeId(settings: UserSettings, systemDark = false): EffectiveUiThemeId {
  const mode = settings.uiThemeMode === "system" ? systemDark ? "dark" : "light" : settings.uiThemeMode;
  if (mode === "dark" && settings.uiAcrylicEnabled) return "dark-acrylic";
  if (mode === "light" && settings.uiAcrylicEnabled) return "light-acrylic";
  return mode;
}

export function resolveEffectiveAppBackgroundColor(settings: UserSettings, albumColor: string, systemDark = false) {
  const effectiveTheme = resolveEffectiveUiThemeId(settings, systemDark);
  if (effectiveTheme === "dark") return "#08090C";
  if (effectiveTheme === "light") return "#FFFFFF";
  if (effectiveTheme === "dark-acrylic") return "#141821";
  if (effectiveTheme === "light-acrylic") return "#F3F6FA";

  return albumColor;
}
