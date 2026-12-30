"use client";

import { CustomColorInput } from "@/components/ui/ColorPicker";
import { colorPickerCopy } from "@/lib/color-picker-copy";
import { SegmentedControl } from "@/components/ui/controls";
import { SettingsField } from "./SettingsLayout";
import type { createT } from "@/lib/i18n";
import type { CardStyle, Locale } from "@/lib/types";

type ColorControlsProps = {
  style: CardStyle;
  locale: Locale;
  onStyleChange: (style: CardStyle) => void;
  t: ReturnType<typeof createT>;
};

export function ColorControls({ style, onStyleChange, locale, t }: ColorControlsProps) {
  const selectedColorMode = style.textColorMode === "custom" ? "custom" : style.textColorMode === "auto" ? "auto" : "white";
  const lightMaterial = style.contentMode === "lyrics" && style.lyricMaterial === "light";

  function selectColorMode(mode: "auto" | "white" | "custom") {
    if (mode === "auto") { onStyleChange({ ...style, textColorMode: "auto" }); return; }
    if (mode === "custom") {
      onStyleChange({
        ...style,
        textColorMode: "custom",
        resolvedTextColor: style.customTextColor
      });
      return;
    }

    onStyleChange({
      ...style,
      textColorMode: "preset",
      textColorPreset: "white",
      resolvedTextColor: "#FFFFFF"
    });
  }

  function updateCustomColor(customTextColor: string) {
    onStyleChange({
      ...style,
      textColorMode: "custom",
      customTextColor,
      resolvedTextColor: customTextColor
    });
  }

  return (
    <>
      {style.contentMode === "lyrics" && (
        <SettingsField label={t("lyricMaterial")}>
          <SegmentedControl<"solid" | "light">
            orientation="horizontal"
            value={style.lyricMaterial ?? "solid"}
            onChange={(lyricMaterial) => onStyleChange({ ...style, lyricMaterial })}
            options={[
              { value: "solid", label: t("solidInk") },
              { value: "light", label: t("lightInk") }
            ]}
            aria-label={t("lyricMaterial")}
          />
        </SettingsField>
      )}
      {!lightMaterial && <SettingsField label={t("textColor")}>
        <SegmentedControl<"auto" | "white" | "custom">
          orientation="horizontal"
          value={selectedColorMode}
          onChange={selectColorMode}
          options={[
            { value: "auto", label: t("auto") },
            { value: "white", label: t("pureWhite") },
            { value: "custom", label: t("custom") }
          ]}
          aria-label={t("textColor")}
        />
      </SettingsField>}
      {!lightMaterial && selectedColorMode === "custom" && (
        <CustomColorInput value={style.customTextColor} onChange={updateCustomColor}
          label={t("custom")} invalidMessage={colorPickerCopy[locale].invalid} />
      )}
    </>
  );
}
