import assert from "node:assert/strict";
import { parsePrecisionValue } from "../lib/precision-value";
import { normalizeUserSettings, resetUserSettings } from "../lib/settings/user-settings";
import { productivityCopy } from "../lib/editor-productivity-copy";
import { createT } from "../lib/i18n";
import { resolvePreviewCommandState } from "../components/editor/AppCommands";
import type { Locale } from "../lib/types";

for (const text of ["", "-", ".", "1.", "1e2", "Infinity", "NaN", "1.83", "1.49", "2.11"]) {
  assert.equal(parsePrecisionValue(text, 1.5, 2.1, 0.05), null, text);
}
for (const text of ["1.5", "1.65", "2.10", "1,75"]) {
  assert.equal(parsePrecisionValue(text, 1.5, 2.1, 0.05), Number(text.replace(",", ".")));
}
assert.equal(parsePrecisionValue("1001", 720, 1440, 1), 1001);
assert.equal(parsePrecisionValue("0,79", 0.6, 0.9, 0.01), 0.79);
for (const value of [undefined, null, 2, "unknown"]) assert.equal(normalizeUserSettings({ uiTextSize: value }).uiTextSize, "standard");
for (const value of ["standard", "large", "extra-large"] as const) {
  const stored = JSON.parse(JSON.stringify(normalizeUserSettings({ uiTextSize: value, uiThemeMode: "light" })));
  assert.equal(normalizeUserSettings(stored).uiTextSize, value);
  assert.equal(resetUserSettings(stored, { persist: false }).uiTextSize, "standard");
  assert.equal(normalizeUserSettings(stored).uiThemeMode, "light");
}

const locales: Locale[] = ["en", "zh", "zh-TW", "fr", "ja", "es"];
for (const locale of locales) {
  const copy = productivityCopy[locale];
  const t = createT(locale);
  assert.ok(copy.previewUnavailable.length > 0, `${locale} previewUnavailable copy`);
  assert.ok(copy.previewAlwaysVisible.length > 0, `${locale} previewAlwaysVisible copy`);

  const desktopPreviewStep = resolvePreviewCommandState({
    previewAvailable: true,
    previewAlwaysVisible: true,
    previewVisible: true,
    locale
  });
  assert.equal(desktopPreviewStep.disabledReason, copy.previewAlwaysVisible, `${locale} desktop preview disabled`);
  assert.equal(desktopPreviewStep.label, copy.preview, `${locale} disabled preview keeps generic label`);

  const nonPreviewStep = resolvePreviewCommandState({
    previewAvailable: false,
    previewAlwaysVisible: false,
    previewVisible: true,
    locale
  });
  assert.equal(nonPreviewStep.disabledReason, copy.previewUnavailable, `${locale} non-preview view disabled`);

  const nonPreviewDesktop = resolvePreviewCommandState({
    previewAvailable: false,
    previewAlwaysVisible: true,
    previewVisible: true,
    locale
  });
  assert.equal(nonPreviewDesktop.disabledReason, copy.previewUnavailable, `${locale} non-preview takes precedence over wide screen`);

  const guardedPreview = resolvePreviewCommandState({
    guarded: copy.guarded,
    previewAvailable: true,
    previewAlwaysVisible: false,
    previewVisible: true,
    locale
  });
  assert.equal(guardedPreview.disabledReason, copy.guarded, `${locale} guard takes highest precedence`);

  const narrowVisible = resolvePreviewCommandState({
    previewAvailable: true,
    previewAlwaysVisible: false,
    previewVisible: true,
    locale
  });
  assert.equal(narrowVisible.disabledReason, undefined, `${locale} narrow preview step enabled`);
  assert.equal(narrowVisible.label, t("step.hidePreview"), `${locale} enabled visible preview shows Hide Preview`);

  const narrowHidden = resolvePreviewCommandState({
    previewAvailable: true,
    previewAlwaysVisible: false,
    previewVisible: false,
    locale
  });
  assert.equal(narrowHidden.disabledReason, undefined, `${locale} narrow hidden preview enabled`);
  assert.equal(narrowHidden.label, t("step.showPreview"), `${locale} enabled hidden preview shows Show Preview`);
}

console.log("Precision draft bounds/steps/local decimals, interface-text preference migration/reset, and preview command state checks passed.");
