import test from "node:test";
import assert from "node:assert/strict";
import {
  createEditorStore,
  shallowEqual
} from "../../components/editor/editor-store";
import { selectLyricEditorRootSlice } from "../../components/editor/EditorStoreSlices";
import { areCardBackgroundPropsEqual } from "../../components/preview/CardBackground";
import { defaultState } from "../../components/editor/editor-defaults";
import { DEFAULT_PALETTE } from "../../lib/palette-background";

test("shallowEqual compares own enumerable properties using Object.is", () => {
  const shared = { a: 1, b: "x" };
  assert.equal(shallowEqual(shared, shared), true);
  assert.equal(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" }), true);
  assert.equal(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "y" }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
});

test("selectLyricEditorRootSlice isolates preview, notice, and measurement updates from root editor state", () => {
  const store = createEditorStore();
  const initialSlice = selectLyricEditorRootSlice(store.getState());

  store.dispatch({ type: "SET_PREVIEW_VISIBLE", updater: false });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  store.dispatch({
    type: "SET_FONT_SCHEME_PREVIEW",
    preview: { mode: "custom", cjkFontFamily: "Source Han Serif SC", latinFontFamily: "Mona Sans" }
  });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  store.dispatch({ type: "BUMP_PREVIEW_MEASUREMENT" });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  store.dispatch({
    type: "SET_PERSISTENCE_ISSUE",
    source: "preferences",
    issue: { message: "disk full", retryLabel: "Retry", retry: async () => undefined }
  });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  store.dispatch({ type: "SET_HISTORY_RECOVERY_MESSAGE", message: "recovered" });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  store.dispatch({ type: "RESET_REQUESTED_SETTINGS_TAB" });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), true);

  // Navigation and document changes still notify the root slice.
  store.dispatch({ type: "CHANGE_STEP", step: 2 });
  assert.equal(shallowEqual(initialSlice, selectLyricEditorRootSlice(store.getState())), false);
});

test("areCardBackgroundPropsEqual ignores non-background style changes and detects visual background changes", () => {
  const baseStyle = {
    ...defaultState.style,
    extractedPalette: DEFAULT_PALETTE
  };
  const baseProps = { style: baseStyle, width: 1080, height: 1350 };

  // Typography / watermark / alignment edits must not invalidate CardBackground.
  assert.equal(
    areCardBackgroundPropsEqual(baseProps, {
      ...baseProps,
      style: {
        ...baseStyle,
        lyricFontSize: baseStyle.lyricFontSize + 8,
        align: "center",
        showWatermark: !baseStyle.showWatermark
      }
    }),
    true
  );

  // Background mode, seed, grid, palette, or canvas dimensions must re-render CardBackground.
  assert.equal(
    areCardBackgroundPropsEqual(baseProps, {
      ...baseProps,
      style: { ...baseStyle, gradientLayoutSeed: (baseStyle.gradientLayoutSeed ?? 0) + 1 }
    }),
    false
  );
  assert.equal(
    areCardBackgroundPropsEqual(baseProps, {
      ...baseProps,
      style: { ...baseStyle, showFineGrid: !baseStyle.showFineGrid }
    }),
    false
  );
  assert.equal(
    areCardBackgroundPropsEqual(baseProps, {
      ...baseProps,
      width: 1200
    }),
    false
  );
});
