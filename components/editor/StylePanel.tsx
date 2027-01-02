"use client";

import { Album, BadgeAlert, CaseSensitive, Copyright, ImageIcon, Layers, LockKeyhole, PanelsTopLeft, PenLine, Scaling, Sparkles, Type, UserRound, WrapText } from "lucide-react";
import { PrecisionSlider } from "@/components/ui/PrecisionSlider";
import { FontSchemePanel } from "@/components/editor/font-scheme/FontSchemePanel";
import { ColorControls } from "@/components/editor/style-panel/ColorControls";
import {
  SegmentedControl,
  TextInput
} from "@/components/ui/controls";
import { SettingsLayout, SettingsGrid, SettingsGroup, SettingsField, SettingsToggle } from "@/components/editor/style-panel/SettingsLayout";
import { BackgroundControls } from "./style-panel/BackgroundControls";
import { PRESET_CARD_SIZES } from "@/lib/card-size";
import { normalizeInstrumentalLayout } from "@/lib/card-style-normalize";
import {
  LANDSCAPE_LYRICS_WIDTH_MAX,
  LANDSCAPE_LYRICS_WIDTH_MIN,
  LANDSCAPE_REQUESTED_HEIGHT_MAX,
  LANDSCAPE_REQUESTED_HEIGHT_MIN,
  normalizeLandscapeLayoutSettings
} from "@/lib/landscape-plan";
import type { createT } from "@/lib/i18n";
import {
  INSTRUMENTAL_CARD_SIZE,
  LYRIC_LINE_HEIGHT_MAX,
  LYRIC_LINE_HEIGHT_MIN,
  LYRIC_LINE_HEIGHT_STEP
} from "@/lib/card-layout-engine";
import type {
  CardAlign,
  CardLayoutMode,
  CardRatio,
  CardStyle,
  FontScheme,
  Locale,
  SongInfo
} from "@/lib/types";

type StylePanelProps = {
  style: CardStyle;
  onStyleChange: (style: CardStyle) => void;
  song?: SongInfo;
  onSongChange?: (song: SongInfo) => void;
  onFontSchemePreviewChange?: (scheme: FontScheme | null) => void;
  onFontSchemeEditingChange?: (editing: boolean) => void;
  locale: Locale;
  t: ReturnType<typeof createT>;
};

export function FontSchemeSettingsPanel({
  style,
  onStyleChange,
  onFontSchemePreviewChange,
  onFontSchemeEditingChange,
  locale,
  t
}: StylePanelProps) {
  return (
    <SettingsLayout className="design-settings">
      <SettingsGroup title={t("fontSchemeTitle")} icon={CaseSensitive}>
        <FontSchemePanel
          style={style}
          onStyleChange={onStyleChange}
          onPreviewSchemeChange={onFontSchemePreviewChange}
          onEditingChange={onFontSchemeEditingChange}
          showHeader={false}
          locale={locale}
          t={t}
        />
      </SettingsGroup>
      <TypographySettings style={style} onStyleChange={onStyleChange} locale={locale} t={t} />
      <CanvasSizingSettings style={style} onStyleChange={onStyleChange} locale={locale} t={t} />
    </SettingsLayout>
  );
}

export function LayoutSettingsPanel({ style, onStyleChange, locale, t }: StylePanelProps) {
  const isInstrumental = style.contentMode === "instrumental";
  const layoutMode = isInstrumental ? "portrait" : style.layoutMode ?? "portrait";

  function updateLayoutMode(nextLayoutMode: CardLayoutMode) {
    if (style.contentMode === "instrumental" && nextLayoutMode === "landscape") {
      return;
    }

    if (nextLayoutMode === (style.layoutMode ?? "portrait")) {
      return;
    }

    onStyleChange({
      ...style,
      layoutMode: nextLayoutMode
    });
  }

  return (
    <SettingsLayout className="design-settings">
      <SettingsGroup title={t("settings.canvas")} icon={PanelsTopLeft} summary={isInstrumental && (
        <span className="flex flex-wrap items-center gap-2 tabular-nums">
          <LockKeyhole aria-hidden="true" className="size-3.5" />
          {t("portraitLayout")} · {INSTRUMENTAL_CARD_SIZE.width} × {INSTRUMENTAL_CARD_SIZE.height}
        </span>
      )}>
        {!isInstrumental ? (
          <SettingsGrid data-testid="layout-settings-grid" className="settings-rows">
            <SettingsField label={t("layoutMode")}>
              <SegmentedControl
                orientation="horizontal"
                value={layoutMode}
                onValueChange={(value) => updateLayoutMode(value as CardLayoutMode)}
                options={[
                  { value: "portrait", label: t("portraitLayout") },
                  { value: "landscape", label: t("landscapeLayout") }
                ]}
                aria-label={t("layoutMode")}
              />
            </SettingsField>
          </SettingsGrid>
        ) : null}
      </SettingsGroup>

      <BackgroundControls style={style} onStyleChange={onStyleChange} locale={locale} t={t} />

      <SettingsGroup title={t("textColor")} icon={Sparkles}>
        <SettingsGrid className="settings-rows">
          <ColorControls style={style} onStyleChange={onStyleChange} locale={locale} t={t} />
        </SettingsGrid>
      </SettingsGroup>
    </SettingsLayout>
  );
}

function CanvasSizingSettings({ style, onStyleChange, locale, t }: StylePanelProps) {
  const isInstrumental = style.contentMode === "instrumental";
  if (isInstrumental) {
    return null;
  }

  const layoutMode = style.layoutMode ?? "portrait";
  const sizeModeOptions: { value: CardRatio; label: string }[] = [
    { value: "1:1", label: t("square") },
    { value: "custom", label: t("custom") }
  ];
  const landscapeSettings = normalizeLandscapeLayoutSettings(style.landscapeLayout);

  function update<K extends keyof CardStyle>(key: K, value: CardStyle[K]) {
    onStyleChange({ ...style, [key]: value });
  }

  function updateRatio(ratio: CardRatio) {
    if (style.contentMode === "instrumental") {
      onStyleChange(normalizeInstrumentalLayout(style));
      return;
    }

    if (ratio === "custom") {
      onStyleChange({ ...style, ratio, width: style.width || 1080, height: style.height || 1480, autoWidth: false, autoHeight: true });
      return;
    }

    // A preset atomically owns dimensions and disables both automatic sizing modes.
    const preset = PRESET_CARD_SIZES[ratio];
    onStyleChange({ ...style, ratio, width: preset.width, height: preset.height, autoWidth: false, autoHeight: false });
  }

  function updateAutoHeight(autoHeight: boolean) {
    onStyleChange({
      ...style,
      autoHeight,
      height: autoHeight ? style.height : Math.max(style.height, 720)
    });
  }

  function updateAutoWidth(autoWidth: boolean) {
    onStyleChange({
      ...style,
      autoWidth
    });
  }

  function updateLandscape<K extends keyof typeof landscapeSettings>(key: K, value: (typeof landscapeSettings)[K]) {
    onStyleChange({
      ...style,
      landscapeLayout: { ...landscapeSettings, [key]: value },
      landscapePlan: undefined
    });
  }

  if (layoutMode === "landscape") {
    return (
      <SettingsGroup
        title={t("landscapeLayoutSettings")}
        icon={Scaling}
        summary={style.landscapePlan ? `${style.landscapePlan.canvas.width} × ${style.landscapePlan.canvas.height}` : t("auto")}
      >
        <SettingsGrid className="sizing-grid">
          <SettingsToggle
            label={t("autoWidth")}
            checked={landscapeSettings.autoLyricsWidth}
            onChange={(checked) => updateLandscape("autoLyricsWidth", checked)}
          >
            {!landscapeSettings.autoLyricsWidth ? (
              <SettingsField label={t("landscapeLyricsWidth")}>
                <PrecisionSlider
                  locale={locale}
                  settingId="landscapeLyricsWidth"
                  resetValue={880}
                  unit="px"
                  aria-label={t("landscapeLyricsWidth")}
                  min={LANDSCAPE_LYRICS_WIDTH_MIN}
                  max={LANDSCAPE_LYRICS_WIDTH_MAX}
                  step={1}
                  value={landscapeSettings.lyricsWidth}
                  onValueChange={(value) => updateLandscape("lyricsWidth", value)}
                />
              </SettingsField>
            ) : null}
          </SettingsToggle>
          <SettingsToggle
            label={t("autoHeight")}
            checked={landscapeSettings.autoHeight}
            onChange={(checked) => updateLandscape("autoHeight", checked)}
          >
            {!landscapeSettings.autoHeight ? (
              <SettingsField label={t("landscapeRequestedHeight")}>
                <PrecisionSlider
                  locale={locale}
                  settingId="landscapeRequestedHeight"
                  resetValue={1080}
                  unit="px"
                  aria-label={t("landscapeRequestedHeight")}
                  min={LANDSCAPE_REQUESTED_HEIGHT_MIN}
                  max={LANDSCAPE_REQUESTED_HEIGHT_MAX}
                  step={1}
                  value={landscapeSettings.requestedHeight}
                  onValueChange={(value) => updateLandscape("requestedHeight", value)}
                />
              </SettingsField>
            ) : null}
          </SettingsToggle>
        </SettingsGrid>
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup title={t("customCanvas")} icon={Scaling} summary={`${style.width} × ${style.height}`}>
      <SettingsGrid className="settings-rows">
        <SettingsField label={t("sizeMode")}>
          <SegmentedControl<CardRatio>
            orientation="horizontal"
            aria-label={t("sizeMode")}
            value={style.ratio}
            onChange={updateRatio}
            options={sizeModeOptions}
          />
        </SettingsField>
      </SettingsGrid>
      {style.ratio === "custom" ? (
        <SettingsGrid className="sizing-grid">
          <SettingsToggle label={t("autoWidth")} checked={style.autoWidth === true} onChange={updateAutoWidth}>
            {!style.autoWidth && (
              <SettingsField label={t("width")}>
                <PrecisionSlider
                  locale={locale}
                  settingId="width"
                  resetValue={1040}
                  unit="px"
                  aria-label={t("width")}
                  min={720}
                  max={1440}
                  step={1}
                  value={style.width}
                  onValueChange={(value) => update("width", value)}
                />
              </SettingsField>
            )}
          </SettingsToggle>
          <SettingsToggle label={t("autoHeight")} checked={style.autoHeight} onChange={updateAutoHeight}>
            {!style.autoHeight && (
              <SettingsField label={t("height")}>
                <PrecisionSlider
                  locale={locale}
                  settingId="height"
                  resetValue={1080}
                  unit="px"
                  aria-label={t("height")}
                  min={720}
                  max={3200}
                  step={1}
                  value={style.height}
                  onValueChange={(value) => update("height", value)}
                />
              </SettingsField>
            )}
          </SettingsToggle>
        </SettingsGrid>
      ) : null}
    </SettingsGroup>
  );
}

function TypographySettings({ style, onStyleChange, locale, t }: StylePanelProps) {
  function update<K extends keyof CardStyle>(key: K, value: CardStyle[K]) {
    onStyleChange({ ...style, [key]: value });
  }
  const instrumental = style.contentMode === "instrumental";
  const titleSetting = instrumental ? "instrumentalMultiLineTitle" : "allowMultiLineTitle";

  return (
    <SettingsGroup title={t("settings.typography")} icon={Type}>
      <SettingsGrid className="settings-rows">
        {style.contentMode === "lyrics" && (
          <>
            <SettingsField label={t("fontSize")}>
              <PrecisionSlider locale={locale} settingId="fontSize" resetValue={60} unit="px" aria-label={t("fontSize")}
                min={36} max={72} value={style.lyricFontSize} onValueChange={(value) => update("lyricFontSize", value)} />
            </SettingsField>
            <SettingsField label={t("lineHeight")}>
              <PrecisionSlider locale={locale} settingId="lineHeight" resetValue={1.8} aria-label={t("lineHeight")}
                min={LYRIC_LINE_HEIGHT_MIN} max={LYRIC_LINE_HEIGHT_MAX} step={LYRIC_LINE_HEIGHT_STEP}
                value={style.lineHeight} onValueChange={(value) => update("lineHeight", value)} />
            </SettingsField>
            {style.translationEnabled && (
              <SettingsField label={t("translationScale")}>
                <PrecisionSlider locale={locale} settingId="translationScale" resetValue={0.75} aria-label={t("translationScale")}
                  min={0.6} max={0.9} step={0.01} value={style.translationScale} onValueChange={(value) => update("translationScale", value)} />
              </SettingsField>
            )}
          </>
        )}
        <SettingsField label={t("alignment")}>
          <SegmentedControl<CardAlign> orientation="horizontal" aria-label={t("alignment")} value={style.align}
            onChange={(value) => update("align", value)}
            options={[{ value: "left", label: t("left") }, { value: "center", label: t("center") }]} />
        </SettingsField>
        {style.layoutMode !== "landscape" && (
          <SettingsToggle
            icon={WrapText}
            label={t("allowMultiLineTitle")}
            checked={style[titleSetting] ?? true}
            onChange={(checked) => update(titleSetting, checked)}
          />
        )}
      </SettingsGrid>
    </SettingsGroup>
  );
}

export function VisualSettingsPanel({
  style,
  onStyleChange,
  song,
  onSongChange,
  t
}: StylePanelProps) {
  function update<K extends keyof CardStyle>(key: K, value: CardStyle[K]) {
    onStyleChange({ ...style, [key]: value });
  }

  const instrumental = style.contentMode === "instrumental";

  function updateProjectSignature(enabled: boolean) {
    // Preserve the legacy watermark field while the newer renderer reads the explicit field.
    onStyleChange({ ...style, showGeneratedWatermark: enabled, showWatermark: enabled });
  }

  function updateExplicitBadge(enabled: boolean) {
    if (!song || !onSongChange) {
      return;
    }

    onSongChange({ ...song, explicit: enabled });
  }

  return (
    <SettingsLayout className="design-settings">
      <SettingsGroup title={t("settings.visibleContent")} icon={Layers}>
        <SettingsGrid className="display-rows" data-testid="visual-toggle-grid">
          {!instrumental && style.layoutMode !== "landscape" && (
            <SettingsToggle icon={ImageIcon} label={t("cover")} checked={style.showCover} onChange={(checked) => update("showCover", checked)} />
          )}
          <SettingsToggle icon={Album} label={t("showAlbumName")} checked={style.showAlbumName} onChange={(checked) => update("showAlbumName", checked)} />
          {!instrumental && (
            <SettingsToggle icon={BadgeAlert} label={t("explicitBadge")} checked={song?.explicit === true} onChange={updateExplicitBadge} />
          )}
        </SettingsGrid>
      </SettingsGroup>
      <SettingsGroup title={t("settings.credits")} icon={PenLine}>
        <SettingsGrid className="display-rows">
          <SettingsToggle icon={Copyright} label={t("showGeneratedWatermark")} checked={style.showGeneratedWatermark} onChange={updateProjectSignature} />
          <SettingsToggle icon={UserRound} label={t("showSharedBy")} checked={style.showSharedBy} onChange={(checked) => update("showSharedBy", checked)}>
            {style.showSharedBy && (
              <TextInput aria-label={t("sharedBy")} value={style.sharedByText}
                onChange={(event) => update("sharedByText", event.target.value)} placeholder={t("sharedByPlaceholder")} />
            )}
          </SettingsToggle>
        </SettingsGrid>
      </SettingsGroup>
    </SettingsLayout>
  );
}
