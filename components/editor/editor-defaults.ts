import { PRESET_CARD_SIZES } from "@/lib/card-size";
import { DEFAULT_FONT_SCHEME } from "@/lib/font-schemes";
import { DEFAULT_LYRIC_LINE_HEIGHT } from "@/lib/card-layout-engine";
import { createEmptyLyricDocument } from "@/lib/lyrics-document-v2";
import { DEFAULT_LANDSCAPE_LAYOUT_SETTINGS } from "@/lib/landscape-plan";
import { DEFAULT_PALETTE } from "@/lib/palette-background";
import { PROJECT_SIGNATURE_TEXT } from "@/lib/project-signature";
import type { AppState, Locale } from "@/lib/types";
import type { UserSettings } from "@/lib/settings/types";

export const DEFAULT_LYRICS = [
  "And I know now",
  "Even if I tried to change",
  "That somehow",
  "You'd end up with her anyway"
].join("\n");

export const DEFAULT_TRANSLATION = [
  "我如今才明白",
  "纵使我拼尽全力改写结局",
  "命运兜兜转转",
  "你终究还是会走向她"
].join("\n");

export const DEFAULT_INSTRUMENTAL_TEXT: Record<Locale, string> = {
  zh: "纯音乐",
  "zh-TW": "純音樂",
  en: "Instrumental Track",
  fr: "Morceau instrumental",
  ja: "インストゥルメンタル",
  es: "Pista instrumental"
};

export const defaultState: AppState = {
  locale: "zh",
  url: "",
  song: {
    source: "unknown",
    title: "",
    artist: "",
    album: "",
    explicit: false,
    originalCoverUrl: "",
    coverUrl: "",
    proxiedCoverUrl: "",
    originalUrl: ""
  },
  lyricDocument: createEmptyLyricDocument(),
  lyrics: "",
  translationText: "",
  translationEnabled: false,
  style: {
    backgroundMode: "palette",
    gradientLayoutSeed: 0,
    solidColor: "#202124",
    solidColorSource: "auto",
    extractedPalette: DEFAULT_PALETTE,
    layoutMode: "portrait",
    ratio: "custom",
    width: 1040,
    height: 1080,
    autoWidth: true,
    autoHeight: true,
    font: "sans-heavy",
    fontScheme: { ...DEFAULT_FONT_SCHEME },
    customFontEnabled: false,
    customFontFamily: "",
    customFontLabel: "",
    customFontWeight: 400,
    customFontStyle: "normal",
    lyricFontSize: 60,
    lineHeight: DEFAULT_LYRIC_LINE_HEIGHT,
    align: "left",
    textColorMode: "auto",
    textColorPreset: "white",
    customTextColor: "#FFFFFF",
    resolvedTextColor: "#FFFFFF",
    translationEnabled: false,
    translationText: "",
    translationScale: 0.75,
    allowMultiLineTitle: false,
    contentMode: "lyrics",
    instrumentalText: DEFAULT_INSTRUMENTAL_TEXT.zh,
    showCover: true,
    showSongInfo: true,
    showAlbumName: true,
    showGeneratedWatermark: false,
    showSharedBy: false,
    sharedByText: "",
    showWatermark: false,
    showFineGrid: false,
    fineGridDensity: "medium",
    separatorStyle: "dot",
    coverCropScale: 1,
    watermark: PROJECT_SIGNATURE_TEXT,
    landscapeLayout: { ...DEFAULT_LANDSCAPE_LAYOUT_SETTINGS }
  },
  lastPortraitSize: {
    ratio: "custom",
    width: 1040,
    height: 1080,
    autoWidth: true,
    autoHeight: true
  },
  lastPortraitCustomSize: {
    ratio: "custom",
    width: 1040,
    height: 1080,
    autoWidth: true,
    autoHeight: true
  },
  lastLandscapeSize: {
    ratio: "custom",
    width: PRESET_CARD_SIZES["16:9"].width,
    height: PRESET_CARD_SIZES["16:9"].height,
    autoWidth: false,
    autoHeight: true
  },
  palette: DEFAULT_PALETTE,
  paletteWarning: ""
};

export function applyNewCardFooterDefaults(state: AppState, settings: UserSettings): AppState {
  return {
    ...state,
    style: {
      ...state.style,
      showGeneratedWatermark: settings.defaultShowGeneratedWatermark,
      showWatermark: settings.defaultShowGeneratedWatermark,
      showSharedBy: settings.defaultShowSharedBy,
      sharedByText: settings.defaultSharedByText
    }
  };
}
