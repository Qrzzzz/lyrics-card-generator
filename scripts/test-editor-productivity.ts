import assert from "node:assert/strict";
import { parsePrecisionValue } from "../lib/precision-value";
import { normalizeUserSettings, resetUserSettings } from "../lib/settings/user-settings";
import { productivityCopy } from "../lib/editor-productivity-copy";
import { createT } from "../lib/i18n";
import { resolvePreviewCommandState, shouldLocateLyricsToolOnly } from "../components/editor/AppCommands";
import { loadLyricsWorkspaceCopy } from "../components/editor/lyrics-workspace-copy";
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

// #299: cross-step separator navigation locates instead of immediately mutating line 1.
assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 3, true), true, "cross-step separator navigation locates tool only");
assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator", locateOnly: true }, 1, true), true, "explicit locateOnly flag is honored");
assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 1, false), true, "overlay surface separator navigation locates tool only");
assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "separator" }, 1, true), false, "in-step separator command runs directly at cursor");
assert.equal(shouldLocateLyricsToolOnly({ step: 1, toolId: "trim" }, 3, true), false, "non-separator tools keep default behavior");

// #298, #301, #302, #303: verify six-locale copy completeness.
async function verifyLocaleCopy() {
  for (const locale of locales) {
    const copy = productivityCopy[locale];
    assert.ok(copy.fetchRequiresSongLink.length > 0, `${locale} fetchRequiresSongLink copy`);
    assert.notEqual(copy.search, "Search", `${locale} command button label avoids ambiguous Search`);
    assert.notEqual(copy.search, "搜索", `${locale} command button label avoids ambiguous 搜索`);
    const wsCopy = await loadLyricsWorkspaceCopy(locale);
    assert.ok(wsCopy.instrumentalEmptyHint.length > 0, `${locale} instrumentalEmptyHint copy`);
    assert.ok(wsCopy.switchToLyricsMode.length > 0, `${locale} switchToLyricsMode copy`);
    assert.ok(wsCopy.columnLines.includes("{count}"), `${locale} columnLines copy`);
    assert.ok(wsCopy.addTranslation.length > 0, `${locale} addTranslation copy`);
    assert.ok(wsCopy.lineDiffBadge.includes("{count}"), `${locale} lineDiffBadge copy`);
    assert.ok(wsCopy.lineBudgetCompact.includes("{total}"), `${locale} lineBudgetCompact copy`);
    assert.ok(wsCopy.dismissFeedback.length > 0, `${locale} dismissFeedback copy`);
    assert.ok(wsCopy.resizeWorkspace.length > 0, `${locale} resizeWorkspace copy`);
  }
}
void verifyLocaleCopy().then(() => {
  console.log("Precision draft bounds/steps/local decimals, interface-text preference migration/reset, and preview/command/locale checks passed.");
});
