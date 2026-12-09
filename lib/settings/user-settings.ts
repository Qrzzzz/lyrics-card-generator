import { z } from "zod";
import methods from "@/shared/support-addresses.json";
import { useSyncExternalStore } from "react";
import { DEFAULT_PALETTE } from "@/lib/palette-background";
import type { AppState } from "@/lib/types";
import { DEFAULT_USER_SETTINGS, getExportPixelRatio, type ExportQualityId, type EffectiveUiThemeId, type UiAccentMode, type UiThemeMode, type UserSettings } from "@/lib/settings/types";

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

const ThemeModeSchema = z.enum(["album-dynamic", "dark", "light", "system"]);
const AccentModeSchema = z.enum(["album-dynamic", "preset", "custom"]);
const AccentPresetSchema = z.enum(["red", "orange", "yellow", "green", "blue", "purple"]);
const ExportQualitySchema = z.enum(["low", "medium", "high"]);
const ExportFormatSchema = z.enum(["png", "webp", "jpg"]);
const UiTextSizeSchema = z.enum(["standard", "large", "extra-large"]);
const ImportHistoryLimitSchema = z.union([z.literal("none"), z.literal(5), z.literal(10), z.literal("unlimited")]);

const LEGACY_DARK_THEMES = new Set<unknown>(["dark", "dark-acrylic", "dark-pink"]);
const LEGACY_LIGHT_THEMES = new Set<unknown>(["light", "light-acrylic", "light-blue"]);

type UserSettingsInput = Partial<UserSettings> & Record<string, unknown>;

function parseOr<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fallback;
}

export function normalizeUserSettings(input: unknown): UserSettings {
  // Persisted settings may come from older schemas or manual edits. Derive
  // dependent values here so callers always receive one canonical shape.
  const source = input && typeof input === "object" ? input as UserSettingsInput : {};
  const uiThemeMode: UiThemeMode = parseOr(
    ThemeModeSchema,
    source.uiThemeMode,
    LEGACY_DARK_THEMES.has(source.uiTheme)
      ? "dark"
      : LEGACY_LIGHT_THEMES.has(source.uiTheme)
        ? "light"
        : DEFAULT_USER_SETTINGS.uiThemeMode
  );
  const customAccentColor = normalizeHexColor(
    source.uiCustomAccentColor ?? source.uiAccentColor,
    DEFAULT_USER_SETTINGS.uiCustomAccentColor
  );
  const legacyAccentColor = normalizeHexColor(source.uiAccentColor, UI_ACCENT_PRESETS.purple);
  const uiAccentMode: UiAccentMode = parseOr(
    AccentModeSchema,
    source.uiAccentMode,
    legacyAccentColor !== UI_ACCENT_PRESETS.purple && customAccentColor === legacyAccentColor
      ? "custom"
      : DEFAULT_USER_SETTINGS.uiAccentMode
  );
  const quality: ExportQualityId = (source.defaultExportQuality as unknown) === "ultra"
    ? "high"
    : parseOr(ExportQualitySchema, source.defaultExportQuality, DEFAULT_USER_SETTINGS.defaultExportQuality);

  return {
    version: 1,
    sparkCursorEnabled: typeof source.sparkCursorEnabled === "boolean" ? source.sparkCursorEnabled : true,
    previewMotionEnabled: source.previewMotionEnabled !== false,
    reduceMotionEnabled: source.reduceMotionEnabled === true,
    uiThemeMode,
    uiTitlebarStyle: source.uiTitlebarStyle === "windows" ? "windows" : DEFAULT_USER_SETTINGS.uiTitlebarStyle,
    uiAcrylicEnabled: uiThemeMode === "album-dynamic"
      ? false
      : typeof source.uiAcrylicEnabled === "boolean"
        ? source.uiAcrylicEnabled
        : source.uiTheme === "dark-acrylic" || source.uiTheme === "light-acrylic",
    uiFontFamily: normalizeUiFontFamily(source.uiFontFamily),
    uiTextSize: parseOr(UiTextSizeSchema, source.uiTextSize, "standard"),
    uiAccentMode,
    uiAccentPreset: parseOr(AccentPresetSchema, source.uiAccentPreset, DEFAULT_USER_SETTINGS.uiAccentPreset),
    uiCustomAccentColor: customAccentColor,
    defaultShowGeneratedWatermark: source.defaultShowGeneratedWatermark === true,
    defaultShowSharedBy: source.defaultShowSharedBy === true,
    defaultSharedByText: typeof source.defaultSharedByText === "string"
      ? source.defaultSharedByText.slice(0, 120)
      : DEFAULT_USER_SETTINGS.defaultSharedByText,
    defaultExportFormat: parseOr(ExportFormatSchema, source.defaultExportFormat, DEFAULT_USER_SETTINGS.defaultExportFormat),
    defaultExportQuality: quality,
    // Pixel ratio is derived from the quality id and never trusted independently.
    defaultExportPixelRatio: getExportPixelRatio(quality),
    importHistoryLimit: parseOr(ImportHistoryLimitSchema, source.importHistoryLimit, DEFAULT_USER_SETTINGS.importHistoryLimit),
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
    ...DEFAULT_USER_SETTINGS,
    importHistoryLimit: current.importHistoryLimit,
    firstLaunchLanguageSelected: current.firstLaunchLanguageSelected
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
