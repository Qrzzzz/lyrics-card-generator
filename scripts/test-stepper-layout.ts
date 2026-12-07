import assert from "node:assert/strict";
import { __internalStepperLayout } from "../components/editor/hooks/useBalancedStepperLayout";
import {
  __internalPreviewWorkbenchSplit,
  resolvePreviewWorkbenchSplit,
  resolvePreviewWorkbenchTrack
} from "../components/editor/hooks/usePreviewWorkbenchSplit";
import { revokeReplacedBlobUrl } from "../lib/object-url-lifecycle";

const { chooseStepperLayout } = __internalStepperLayout;

// The stepper chooses whole balanced rows instead of shrinking every label to
// fit an arbitrary column count.
assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 960,
    itemWidths: [100, 80, 72, 112, 104, 72],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 96,
    compactMinItemWidth: 76
  }),
  { columns: 6, compact: false },
  "wide container should use one balanced row"
);

assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 520,
    itemWidths: [100, 80, 72, 112, 104, 72],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 96,
    compactMinItemWidth: 76
  }),
  { columns: 3, compact: false },
  "medium container should use 3 + 3"
);

assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 220,
    itemWidths: [100, 80, 72, 112, 104, 72],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 96,
    compactMinItemWidth: 76
  }),
  { columns: 2, compact: true },
  "narrow container should use compact 2 + 2 + 2"
);

assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 360,
    itemWidths: [190, 176, 164, 184, 188, 172],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 96,
    compactMinItemWidth: 76
  }),
  { columns: 2, compact: true },
  "compact fallback should prefer 2 + 2 + 2 over a heavily truncated 3 + 3"
);

const equalWorkbench = resolvePreviewWorkbenchSplit({ viewportWidth: 1216, requestedRatio: 0.5 });
assert.equal(equalWorkbench.ratio, 0.5, "the preview workbench defaults to an equal split");
assert.ok(
  Math.abs(equalWorkbench.settingsWidth - equalWorkbench.previewWidth) < 0.001,
  "the default split gives settings and preview the same usable width"
);

const wideWorkbench = resolvePreviewWorkbenchSplit({
  viewportWidth: 1216,
  requestedRatio: __internalPreviewWorkbenchSplit.MAX_SETTINGS_RATIO
});
assert.ok(
  Math.abs(wideWorkbench.ratio - 2 / 3) < 0.0001 && wideWorkbench.previewWidth > 398,
  "a 1280-class window can expand settings to two thirds while preserving the preview"
);

const expandedStepFiveTrack = resolvePreviewWorkbenchTrack(wideWorkbench, false);
const balancedStepSixTrack = resolvePreviewWorkbenchTrack(wideWorkbench, true);
assert.ok(
  expandedStepFiveTrack.previewWidth < balancedStepSixTrack.previewWidth &&
    Math.abs(balancedStepSixTrack.previewWidth - wideWorkbench.usableWidth / 2) < 0.001 &&
    Math.abs(balancedStepSixTrack.previewWidth - balancedStepSixTrack.exportWidth) < 0.001 &&
    Math.abs(balancedStepSixTrack.offset + balancedStepSixTrack.editorWidth + wideWorkbench.gap) < 0.001,
  "step six grows any narrower step-five preview to an equal half-width split and pans by the matching track width"
);

const constrainedWorkbench = resolvePreviewWorkbenchSplit({
  viewportWidth: 960,
  requestedRatio: __internalPreviewWorkbenchSplit.MAX_SETTINGS_RATIO
});
assert.ok(
  Math.abs(constrainedWorkbench.previewWidth - __internalPreviewWorkbenchSplit.MIN_PREVIEW_WIDTH) < 0.001 &&
    constrainedWorkbench.ratio < 2 / 3,
  "the smallest side-by-side window caps settings before the preview becomes too narrow"
);

const originalRevokeObjectUrl = URL.revokeObjectURL;
const revokedObjectUrls: string[] = [];
URL.revokeObjectURL = (url) => {
  revokedObjectUrls.push(url);
};
try {
  assert.equal(revokeReplacedBlobUrl("https://example.com/cover.png", ""), false);
  assert.equal(revokeReplacedBlobUrl("blob:kept", "blob:kept"), false);
  assert.equal(revokeReplacedBlobUrl("blob:committed", "blob:draft", "blob:committed"), false);
  assert.equal(revokeReplacedBlobUrl("blob:discarded", "blob:next"), true);
  assert.deepEqual(revokedObjectUrls, ["blob:discarded"]);
} finally {
  URL.revokeObjectURL = originalRevokeObjectUrl;
}

// Compact chrome still wraps to 3x2 or 2x3 when labels cannot fit cleanly in 6 columns.
assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 760,
    itemWidths: [120, 92, 148, 152, 144, 88],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 84,
    compactMinItemWidth: 68
  }),
  { columns: 3, compact: false },
  "compact chrome with long labels on a 760px container should wrap to 3 + 3 instead of forcing 6 columns"
);

assert.deepEqual(
  chooseStepperLayout({
    containerWidth: 300,
    itemWidths: [140, 120, 155, 160, 150, 110],
    stepCount: 6,
    gapPx: 8,
    comfortableMinItemWidth: 84,
    compactMinItemWidth: 68
  }),
  { columns: 2, compact: true },
  "compact chrome on narrow containers should fall back to compact 2 + 2 + 2"
);

console.log("Stepper layout and object-URL lifecycle tests passed");
