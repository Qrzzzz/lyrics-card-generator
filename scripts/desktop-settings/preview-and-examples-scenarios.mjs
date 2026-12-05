import assert from "node:assert/strict";
import path from "node:path";
import { builtInAutoWidthCases, ctx, reportDirectory } from "./context.mjs";
import {
  assertExportHost,
  measureExportCardOrphans,
  setNativeDialogDecision,
  setWindowSize,
  waitForCompleteExportEnabled,
  waitForLayoutStable,
  waitForSliderValueInRange
} from "./helpers.mjs";

export async function assertFocusedPresentation(width, height) {
  await setWindowSize(width, height);
  await waitForLayoutStable(ctx.page.locator('[data-stepper-presentation="focus"]'));
  const result = await ctx.page.evaluate(() => {
    const editor = document.querySelector('[data-testid="editor-surface"]');
    const stepper = editor?.querySelector('[data-stepper-presentation="focus"]');
    const rail = stepper?.querySelector('.lyrics-stepper-rail');
    const heading = rail?.querySelector('[data-stepper-heading-row="true"]');
    const headerActions = heading?.querySelector('[data-testid="editor-header-actions"]');
    const content = stepper?.querySelector('.lyrics-stepper-content');
    const companion = stepper?.querySelector('[data-stepper-companion="true"]');
    const preview = document.querySelector('[data-testid="lyric-card-preview"]');
    const previewToggle = document.querySelector('[data-testid="preview-pane-toggle"]');
    const exportHost = document.querySelector('[data-export-card-host]');
    const search = document.querySelector('[data-testid="song-search-primary"] [role="combobox"]');
    const primary = document.querySelector('[data-testid="song-search-primary"]');
    const alternates = document.querySelector('[data-testid="song-import-alternates"]');
    const linkEntry = alternates?.querySelector('input:not([type="file"])');
    const localEntry = alternates?.querySelector('input[type="file"]');
    const stepperRect = stepper?.getBoundingClientRect();
    const asideRect = document.querySelector('[data-testid="song-import-aside"]')?.getBoundingClientRect();
    const aside = document.querySelector('[data-testid="song-import-aside"]');
    const railRect = rail?.getBoundingClientRect();
    const contentRect = content?.getBoundingClientRect();
    const companionRect = companion?.getBoundingClientRect();
    const actionsRect = headerActions?.getBoundingClientRect();
    const geometryTolerance = 1;
    const expectedAsideWidth = window.innerWidth >= 1440 ? 400 : window.innerWidth >= 1180 ? 360 : 320;
    return {
      stepper: stepperRect ? { x: stepperRect.x, width: stepperRect.width } : null,
      aside: asideRect ? { x: asideRect.x, width: asideRect.width } : null,
      content: contentRect ? { x: contentRect.x, width: contentRect.width } : null,
      expectedAsideWidth,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      railOverflow: rail ? rail.scrollWidth - rail.clientWidth : null,
      hasVisiblePreview: Boolean(preview && preview.getBoundingClientRect().right > 0),
      hasPreviewToggle: Boolean(previewToggle),
      exportHostLeft: exportHost?.getBoundingClientRect().left ?? 0,
      hasSearch: Boolean(search),
      hasLinkEntry: Boolean(primary?.contains(linkEntry ?? null)),
      hasLocalEntry: Boolean(primary?.contains(localEntry ?? null)),
      alternatesShareRow: Boolean(
        linkEntry && localEntry &&
        Math.abs(linkEntry.closest('section')?.getBoundingClientRect().top - localEntry.closest('section')?.getBoundingClientRect().top) <= 1
      ),
      hasManualEntry: Boolean(aside?.querySelector('[data-testid="song-info-toggle"][aria-controls][aria-expanded]')),
      hasManualEntryInActions: Boolean(stepper?.querySelector('.lyrics-stepper-actions [data-testid="song-info-toggle"]')),
      navigationButtonIds: stepper
        ? [...stepper.querySelectorAll('.lyrics-stepper-actions button')].map((button) => button.getAttribute('data-testid'))
        : [],
      navigationOverflow: (() => {
        const navigation = stepper?.querySelector('.lyrics-stepper-actions');
        return navigation instanceof HTMLElement ? navigation.scrollWidth - navigation.clientWidth : null;
      })(),
      hasLargeCover: Boolean(aside?.querySelector('[data-testid="song-import-cover"]')),
      hasBackButton: Boolean(stepper?.querySelector('[data-testid="stepper-back-button"]')),
      songImportPanelCount: aside?.querySelectorAll('[data-song-import-panel="true"]').length ?? -1,
      legacyHeaderCount: editor?.querySelectorAll('.editor-header').length ?? -1,
      headerActionPlacement: headerActions?.getAttribute('data-placement'),
      headerActionIds: headerActions
        ? [...headerActions.querySelectorAll('button')].map((button) => button.getAttribute('data-testid'))
        : [],
      hasStepperHeaderActions: Boolean(stepper?.querySelector('[data-stepper-header-actions="true"]')),
      actionsFitRail: Boolean(actionsRect && railRect && actionsRect.left >= railRect.left && actionsRect.right <= railRect.right),
      railSpansFocusWorkbench: Boolean(
        railRect && contentRect && companionRect &&
        Math.abs(railRect.left - contentRect.left) <= geometryTolerance &&
        Math.abs(railRect.right - companionRect.right) <= geometryTolerance &&
        contentRect.top + geometryTolerance >= railRect.bottom &&
        companionRect.top + geometryTolerance >= railRect.bottom
      ),
      compactChrome: stepper?.getAttribute('data-stepper-compact-chrome'),
      activeStep: document.querySelector('[aria-current="step"]')?.getAttribute("data-step-id")
    };
  });
  assert.equal(result.activeStep, "link", `${width}x${height} keeps the song step active`);
  assert.ok(result.stepper, `${width}x${height} renders the focused stepper`);
  assert.ok(result.aside, `${width}x${height} renders the compact import aside`);
  assert.equal(result.hasSearch, true, `${width}x${height} renders the primary search entry`);
  assert.equal(result.hasLinkEntry, true, `${width}x${height} preserves link import`);
  assert.equal(result.hasLocalEntry, true, `${width}x${height} preserves local audio import`);
  assert.equal(
    result.alternatesShareRow,
    width >= 1180,
    `${width}x${height} places alternate imports side by side when the left column is wide enough`
  );
  assert.equal(result.hasManualEntry, true, `${width}x${height} preserves manual metadata entry`);
  assert.equal(result.hasManualEntryInActions, false, `${width}x${height} removes the old manual metadata action beside Next`);
  assert.deepEqual(
    result.navigationButtonIds,
    ["stepper-next-button"],
    `${width}x${height} keeps the navigation row focused on Next`
  );
  assert.ok(result.navigationOverflow !== null && result.navigationOverflow <= 1, `${width}x${height} keeps navigation actions inside their row`);
  assert.equal(result.hasLargeCover, true, `${width}x${height} keeps the album cover in the metadata column`);
  assert.equal(result.hasBackButton, false, `${width}x${height} removes the inapplicable Back button from step one`);
  assert.equal(result.songImportPanelCount, 1, `${width}x${height} combines cover, song metadata, and manual editing`);
  assert.equal(result.legacyHeaderCount, 0, `${width}x${height} removes step one's legacy app header`);
  assert.equal(result.headerActionPlacement, "stepper", `${width}x${height} moves step-one actions into the Stepper`);
  assert.deepEqual(
    result.headerActionIds,
    ["app-command-button", "examples-button", "history-button", "clear-all-button", "settings-button"],
    `${width}x${height} preserves every step-one header action`
  );
  assert.equal(result.hasStepperHeaderActions, true, `${width}x${height} keeps step-one actions inside the Stepper`);
  assert.equal(result.actionsFitRail, true, `${width}x${height} keeps step-one actions within the Stepper rail`);
  assert.equal(result.railSpansFocusWorkbench, true, `${width}x${height} spans the Stepper rail across search and import columns`);
  assert.ok(
    Math.abs(result.aside.width - result.expectedAsideWidth) <= 1,
    `${width}x${height} uses the intended ${result.expectedAsideWidth}px import column: ${JSON.stringify(result)}`
  );
  assert.ok(result.content.width >= 500, `${width}x${height} preserves a usable primary search column: ${JSON.stringify(result)}`);
  assert.ok(result.horizontalOverflow <= 1, `${width}x${height} avoids document-level horizontal overflow: ${JSON.stringify(result)}`);
  assert.ok(result.railOverflow <= 1, `${width}x${height} keeps the compact rail contents inside its panel: ${JSON.stringify(result)}`);
  assert.equal(result.compactChrome, "true", `${width}x${height} uses the shared compact Stepper on step one`);
  assert.ok(
    result.stepper.width > result.aside.width,
    `${width}x${height} keeps search primary over import methods: ${JSON.stringify(result)}`
  );
  assert.equal(result.hasVisiblePreview, false, `${width}x${height} hides the visible preview on step one`);
  assert.equal(result.hasPreviewToggle, false, `${width}x${height} removes the mobile preview toggle on step one`);
  assert.ok(result.exportHostLeft < -90_000, `${width}x${height} keeps the export card off-screen`);
  await assertExportHost(`step one ${width}x${height}`);
}

export async function assertUnifiedPreviewChrome(stepId) {
  await ctx.page.locator(`button[data-step-id="${stepId}"]`).click();
  await waitForLayoutStable(ctx.page.locator('[data-stepper-presentation="preview-workbench"]'));
  const result = await ctx.page.evaluate(() => {
    const editor = document.querySelector('[data-testid="editor-surface"]');
    const stepper = editor?.querySelector('[data-stepper-presentation="preview-workbench"]');
    const rail = stepper?.querySelector('.lyrics-stepper-rail');
    const heading = rail?.querySelector('[data-stepper-heading-row="true"]');
    const actions = heading?.querySelector('[data-testid="editor-header-actions"]');
    const workbench = stepper?.querySelector('[data-testid="preview-workbench-viewport"]');
    const preview = stepper?.querySelector('[data-testid="lyric-card-preview"]');
    const titlebarRect = document.querySelector('.desktop-titlebar')?.getBoundingClientRect();
    const titlebarBrand = document.querySelector('.desktop-titlebar__brand');
    const titlebarName = titlebarBrand?.querySelector('span');
    const iconRect = document.querySelector('.desktop-titlebar__icon')?.getBoundingClientRect();
    const titlebarNameRect = titlebarName?.getBoundingClientRect();
    const gradualBlur = document.querySelector('[data-testid="titlebar-gradual-blur"]');
    const gradualBlurRect = gradualBlur?.getBoundingClientRect();
    const blurLayers = gradualBlur?.querySelectorAll('.desktop-titlebar__blur-layer') ?? [];
    const gradualBlurStyle = gradualBlur ? getComputedStyle(gradualBlur) : null;
    const actionsRect = actions?.getBoundingClientRect();
    const railRect = rail?.getBoundingClientRect();
    const workbenchRect = workbench?.getBoundingClientRect();
    const previewRect = preview?.getBoundingClientRect();
    return {
      activeStep: document.querySelector('[aria-current="step"]')?.getAttribute('data-step-id'),
      compactChrome: stepper?.getAttribute('data-stepper-compact-chrome'),
      legacyHeaderCount: editor?.querySelectorAll('.editor-header').length ?? -1,
      actionPlacement: actions?.getAttribute('data-placement'),
      actionIds: actions ? [...actions.querySelectorAll('button')].map((button) => button.getAttribute('data-testid')) : [],
      actionsInsideRail: Boolean(actions && rail?.contains(actions)),
      actionsFitRail: Boolean(actionsRect && railRect && actionsRect.left >= railRect.left && actionsRect.right <= railRect.right),
      railSpansWorkbench: Boolean(
        railRect && workbenchRect && previewRect &&
        railRect.left <= workbenchRect.left && railRect.right >= workbenchRect.right &&
        workbenchRect.top >= railRect.bottom && previewRect.top >= railRect.bottom
      ),
      titlebarIcon: iconRect ? { width: iconRect.width, height: iconRect.height } : null,
      titlebarIconBeforeName: Boolean(iconRect && titlebarNameRect && iconRect.right <= titlebarNameRect.left),
      titlebarGeometry: titlebarRect ? { top: titlebarRect.top, bottom: titlebarRect.bottom } : null,
      railGeometry: railRect ? { top: railRect.top, bottom: railRect.bottom } : null,
      workbenchGeometry: workbenchRect ? { top: workbenchRect.top, bottom: workbenchRect.bottom } : null,
      titlebarBlur: gradualBlurRect ? {
        top: gradualBlurRect.top,
        bottom: gradualBlurRect.bottom,
        height: gradualBlurRect.height,
        pointerEvents: gradualBlurStyle?.pointerEvents,
        layerCount: blurLayers.length,
        backdropFilter: gradualBlurStyle?.backdropFilter
      } : null
    };
  });
  assert.equal(result.activeStep, stepId, `${stepId} remains active after the chrome settles`);
  assert.equal(result.compactChrome, "true", `${stepId} uses the shared compact stepper chrome`);
  assert.equal(result.legacyHeaderCount, 0, `${stepId} removes the legacy editor header`);
  assert.equal(result.actionPlacement, "stepper", `${stepId} places the shared actions in the stepper`);
  assert.deepEqual(
    result.actionIds,
    ["app-command-button", "examples-button", "history-button", "clear-all-button", "settings-button"],
    `${stepId} preserves all editor actions`
  );
  assert.equal(result.actionsInsideRail, true, `${stepId} keeps the actions inside the stepper rail`);
  assert.equal(result.actionsFitRail, true, `${stepId} keeps the actions within the stepper bounds`);
  assert.equal(result.railSpansWorkbench, true, `${stepId} spans the shared rail across the preview workbench`);
  assert.ok(result.titlebarIcon && result.titlebarIcon.width === 18 && result.titlebarIcon.height === 18, `${stepId} renders the small titlebar app icon`);
  assert.equal(result.titlebarIconBeforeName, true, `${stepId} places the titlebar app icon before the app name`);
  assert.deepEqual(
    result.titlebarBlur && {
      height: result.titlebarBlur.height,
      pointerEvents: result.titlebarBlur.pointerEvents,
      layerCount: result.titlebarBlur.layerCount
    },
    { height: 72, pointerEvents: "none", layerCount: 0 },
    `${stepId} keeps the measured gradual titlebar effect without intercepting input`
  );
  assert.ok(
    result.titlebarGeometry && result.titlebarBlur && result.railGeometry && result.workbenchGeometry &&
      Math.abs(result.titlebarGeometry.bottom - 48) <= 0.5 &&
      result.titlebarBlur.bottom >= result.titlebarGeometry.bottom + 20 &&
      result.titlebarBlur.bottom <= result.titlebarGeometry.bottom + 24.5,
    `${stepId} titlebar effect fades shortly after reaching the Stepper rail: ${JSON.stringify(result)}`
  );
  assert.ok(
    result.titlebarBlur?.backdropFilter.includes("blur("),
    `${stepId} applies backdrop blur directly to the masked edge wrapper`
  );
}

export async function readPreviewWorkbenchGeometry() {
  return ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="preview-workbench-viewport"]');
    const track = document.querySelector('[data-testid="preview-workbench-track"]');
    const editor = document.querySelector('[data-workbench-panel="editor-settings"]');
    const preview = document.querySelector('[data-workbench-panel="preview"]');
    const exportPanel = document.querySelector('[data-workbench-panel="export-settings"]');
    const resizer = document.querySelector('[data-testid="preview-workbench-resizer"]');
    const rect = (element) => {
      const value = element?.getBoundingClientRect();
      return value ? { left: value.left, right: value.right, width: value.width } : null;
    };
    const columnCount = (testId) => {
      const element = document.querySelector(`[data-testid="${testId}"]`);
      const columns = element ? getComputedStyle(element).gridTemplateColumns : "";
      return columns ? columns.trim().split(/\s+/).length : 0;
    };
    const state = (element) => ({
      active: element?.getAttribute('data-active') ?? null,
      ariaHidden: element?.getAttribute('aria-hidden') ?? null,
      inert: Boolean(element?.inert)
    });
    return {
      exportActive: viewport?.getAttribute('data-export-active'),
      viewport: rect(viewport),
      track: rect(track),
      editor: rect(editor),
      preview: rect(preview),
      exportPanel: rect(exportPanel),
      resizer: rect(resizer),
      settingsRatio: Number(viewport?.getAttribute('data-settings-ratio') ?? 0),
      resizerValue: Number(resizer?.getAttribute('aria-valuenow') ?? 0),
      resizerMinimum: Number(resizer?.getAttribute('aria-valuemin') ?? 0),
      resizerMaximum: Number(resizer?.getAttribute('aria-valuemax') ?? 0),
      resizerDragging: resizer?.getAttribute('data-dragging') ?? null,
      visualColumns: columnCount('visual-toggle-grid'),
      layoutColumns: columnCount('layout-settings-grid'),
      editorState: state(editor),
      exportState: state(exportPanel),
      transform: track ? getComputedStyle(track).transform : null
    };
  });
}

export async function assertDirectionalWorkbenchTransitions() {
  async function switchAndRead(stepId) {
    await ctx.page.locator(`button[data-step-id="${stepId}"]`).click();
    await ctx.page.waitForFunction((expectedStepId) => {
      const container = document.querySelector('[data-testid="preview-workbench-settings-transition"]');
      if (!(container instanceof HTMLElement) || container.children.length !== 1) return false;
      const panel = container.firstElementChild;
      if (!(panel instanceof HTMLElement) || panel.getAttribute("data-settings-step-id") !== expectedStepId) return false;
      const style = getComputedStyle(panel);
      return style.opacity === "1" && style.transform === "none";
    }, stepId, { timeout: 5_000 });

    return ctx.page.getByTestId("preview-workbench-settings-transition").evaluate((container) => {
      const panel = container.firstElementChild;
      const preview = document.querySelector('[data-testid="lyric-card-preview"]');
      const previewRect = preview?.getBoundingClientRect();
      return {
        stepId: panel?.getAttribute("data-settings-step-id"),
        direction: panel?.getAttribute("data-step-direction"),
        overflow: getComputedStyle(container).overflow,
        previewProbe: preview?.getAttribute("data-motion-probe"),
        previewLeft: previewRect?.left ?? 0,
        previewWidth: previewRect?.width ?? 0
      };
    });
  }

  await ctx.page.locator('button[data-step-id="layout"]').click();
  await waitForLayoutStable(ctx.page.getByTestId("preview-workbench-track"));
  await ctx.page.waitForFunction(() => document.querySelector('[data-testid="preview-workbench-settings-transition"]')?.children.length === 1);
  await ctx.page.getByTestId("lyric-card-preview").evaluate((preview) => preview.setAttribute("data-motion-probe", "stable"));
  const baseline = await switchAndRead("layout");
  const checks = [
    ["font", "forward"],
    ["visual", "forward"],
    ["font", "backward"],
    ["layout", "backward"]
  ];

  for (const [stepId, direction] of checks) {
    const result = await switchAndRead(stepId);
    assert.equal(result.stepId, stepId, `${stepId} settles as the only active settings panel`);
    assert.equal(result.direction, direction, `${stepId} uses the expected ${direction} transition`);
    assert.equal(result.overflow, "hidden", `${stepId} clips the moving settings panels inside the left workbench`);
    assert.equal(result.previewProbe, "stable", `${stepId} keeps the same lyric preview mounted while settings move`);
    assert.ok(
      Math.abs(result.previewLeft - baseline.previewLeft) <= 1 && Math.abs(result.previewWidth - baseline.previewWidth) <= 1,
      `${stepId} leaves preview geometry stable: ${JSON.stringify({ baseline, result })}`
    );
  }
}

export async function assertPreviewWorkbenchPan() {
  await setWindowSize(1280, 900);
  await ctx.page.locator('button[data-step-id="visual"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));

  const initial = await readPreviewWorkbenchGeometry();
  assert.ok(Math.abs(initial.settingsRatio - 0.5) <= 0.005, `step five starts at an equal split: ${JSON.stringify(initial)}`);
  assert.equal(initial.resizerValue, 50, "the resize separator exposes the default percentage");
  assert.equal(initial.resizerMinimum, 50, "the resize separator does not shrink settings below half");
  assert.ok(initial.resizerMaximum >= 66, "a 1280-wide window exposes the full two-thirds setting range");
  assert.equal(initial.visualColumns, 2, "the default-width visual settings use two compact columns");

  const resizer = ctx.page.getByTestId('preview-workbench-resizer');
  const idleResizerLine = await resizer.evaluate((element) => {
    const line = getComputedStyle(element, '::before');
    return { backgroundColor: line.backgroundColor, width: line.width };
  });
  assert.equal(idleResizerLine.width, '1px', "the resize separator renders as one thin line without a wider visual handle");
  await resizer.hover();
  await ctx.page.waitForFunction((idleColor) => {
    const element = document.querySelector('[data-testid="preview-workbench-resizer"]');
    return element && getComputedStyle(element, '::before').backgroundColor !== idleColor;
  }, idleResizerLine.backgroundColor);
  const hoveredResizerLine = await resizer.evaluate((element) => {
    const line = getComputedStyle(element, '::before');
    return { backgroundColor: line.backgroundColor, width: line.width };
  });
  assert.equal(hoveredResizerLine.width, '1px', "hover feedback keeps the separator at one-pixel width");
  assert.notEqual(hoveredResizerLine.backgroundColor, idleResizerLine.backgroundColor, "hover changes only the separator line color");
  await resizer.focus();
  await ctx.page.keyboard.press('End');
  await ctx.page.waitForFunction(() => Number(document.querySelector('[data-testid="preview-workbench-viewport"]')?.getAttribute('data-settings-ratio')) > 0.65);
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const expanded = await readPreviewWorkbenchGeometry();
  assert.ok(
    expanded.editor && expanded.preview && initial.editor && initial.preview &&
      expanded.editor.width > initial.editor.width + 150 &&
      expanded.preview.width < initial.preview.width - 150 &&
      expanded.preview.width >= 360,
    `End expands settings while preserving the preview minimum: ${JSON.stringify({ initial, expanded })}`
  );
  assert.equal(expanded.visualColumns, 3, "the wider visual settings reflow eight toggles into three columns");
  await ctx.page.screenshot({ path: path.join(reportDirectory, "step-five-expanded.png"), fullPage: false });

  await ctx.page.locator('button[data-step-id="layout"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('layout-settings-grid'));
  const expandedLayout = await readPreviewWorkbenchGeometry();
  assert.equal(expandedLayout.layoutColumns, expanded.visualColumns, "layout and visual settings use the same three-column rule at the same expanded width");
  await ctx.page.screenshot({ path: path.join(reportDirectory, "step-three-expanded.png"), fullPage: false });

  await ctx.page.locator('button[data-step-id="visual"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('visual-toggle-grid'));
  await ctx.page.getByTestId('preview-workbench-resizer').focus();
  await ctx.page.keyboard.press('Home');
  await ctx.page.waitForFunction(() => Math.abs(Number(document.querySelector('[data-testid="preview-workbench-viewport"]')?.getAttribute('data-settings-ratio')) - 0.5) < 0.005);
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  assert.equal((await readPreviewWorkbenchGeometry()).visualColumns, 2, "Home restores the equal split and two-column toggles");

  const viewportBox = await ctx.page.getByTestId('preview-workbench-viewport').boundingBox();
  const resizerBox = await ctx.page.getByTestId('preview-workbench-resizer').boundingBox();
  assert.ok(viewportBox && resizerBox, "the adjustable workbench exposes draggable geometry");
  await ctx.page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + Math.min(80, resizerBox.height / 2));
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(viewportBox.x + 10 + (viewportBox.width - 20) * 0.62, resizerBox.y + Math.min(80, resizerBox.height / 2), { steps: 8 });
  await ctx.page.mouse.up();
  await ctx.page.waitForFunction(() => {
    const ratio = Number(document.querySelector('[data-testid="preview-workbench-viewport"]')?.getAttribute('data-settings-ratio'));
    return ratio > 0.60 && ratio < 0.64;
  });
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const dragged = await readPreviewWorkbenchGeometry();
  assert.equal(dragged.resizerDragging, "false", "pointer release ends the resize interaction");
  assert.ok(dragged.settingsRatio > 0.60 && dragged.settingsRatio < 0.64, `pointer drag sets a continuous ratio: ${JSON.stringify(dragged)}`);

  await ctx.page.getByTestId('preview-workbench-resizer').dblclick();
  await ctx.page.waitForFunction(() => Math.abs(Number(document.querySelector('[data-testid="preview-workbench-viewport"]')?.getAttribute('data-settings-ratio')) - 0.5) < 0.005);
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  await ctx.page.getByTestId('preview-workbench-resizer').focus();
  await ctx.page.keyboard.press('End');
  await ctx.page.waitForFunction(() => Number(document.querySelector('[data-testid="preview-workbench-viewport"]')?.getAttribute('data-settings-ratio')) > 0.65);
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const before = await readPreviewWorkbenchGeometry();
  assert.equal(before.exportActive, "false", "step five keeps the editor side of the workbench active");
  assert.deepEqual(before.editorState, { active: "true", ariaHidden: "false", inert: false }, "step five editor settings remain interactive");
  assert.deepEqual(before.exportState, { active: "false", ariaHidden: "true", inert: true }, "step six export settings stay inert off-screen");
  assert.ok(
    before.viewport && before.editor && before.preview && before.exportPanel &&
      Math.abs(before.editor.left - before.viewport.left) <= 1.5 &&
      Math.abs(before.preview.right - before.viewport.right) <= 1.5 &&
      before.exportPanel.left > before.viewport.right,
    `step five shows settings then preview while export remains off-screen: ${JSON.stringify(before)}`
  );

  const pressureStage = ctx.page.getByTestId('lyric-card-preview-pressure');
  const pressureBox = await pressureStage.boundingBox();
  assert.ok(pressureBox, "step five preview pressure target is visible");
  await ctx.page.mouse.move(pressureBox.x + pressureBox.width * 0.18, pressureBox.y + pressureBox.height * 0.2);
  await ctx.page.waitForFunction(() => getComputedStyle(document.querySelector(".preview-pressure-card")).transform !== "none");
  const pressureState = await pressureStage.evaluate((element) => {
    const card = element.querySelector('.preview-pressure-card');
    const style = card ? getComputedStyle(card) : null;
    return {
      enabled: element.getAttribute('data-pressure-enabled'),
      transform: style?.transform ?? null,
      filter: style?.filter ?? null
    };
  });
  assert.equal(pressureState.enabled, "true", "step five enables preview pressure feedback");
  assert.ok(pressureState.transform?.startsWith("matrix3d("), `preview hover produces a 3D transform: ${JSON.stringify(pressureState)}`);
  assert.ok(pressureState.filter?.includes("drop-shadow"), `preview hover keeps the raised card shadow: ${JSON.stringify(pressureState)}`);

  const expectedStepSixPanelWidth = (before.viewport.width - before.resizer.width) / 2;
  await ctx.page.locator('button[data-step-id="export"]').click();
  await ctx.page.waitForFunction(({ initialWidth, targetWidth }) => {
    const preview = document.querySelector('[data-workbench-panel="preview"]');
    const width = preview?.getBoundingClientRect().width ?? 0;
    return width > initialWidth + 1 && width < targetWidth - 1;
  }, { initialWidth: before.preview.width, targetWidth: expectedStepSixPanelWidth });
  const during = await readPreviewWorkbenchGeometry();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const after = await readPreviewWorkbenchGeometry();

  assert.ok(
    during.track && before.track && during.preview &&
      during.track.left < before.track.left - 1 &&
      during.preview.width > before.preview.width + 1 &&
      during.preview.width < expectedStepSixPanelWidth - 1,
    `step five to six synchronizes the left pan with a smooth preview expansion: ${JSON.stringify({ before, during })}`
  );
  assert.equal(after.exportActive, "true", "step six activates the export side of the workbench");
  assert.equal(await ctx.page.getByTestId('preview-workbench-resizer').count(), 0, "step six hides the step-three-to-five resize separator");
  assert.deepEqual(after.editorState, { active: "false", ariaHidden: "true", inert: true }, "step five settings become inert off-screen left");
  assert.deepEqual(after.exportState, { active: "true", ariaHidden: "false", inert: false }, "step six export settings become interactive on the right");
  const exportFormatState = await ctx.page.locator('[data-workbench-panel="export-settings"] .choice-dropdown[data-choice-values="png webp jpg"] [role="combobox"]').evaluateAll((buttons) =>
    ["png", "webp", "jpg"].map((value) => ({value, checked: buttons[0]?.getAttribute("data-choice-value") === value ? "true" : "false"}))
  );
  assert.deepEqual(
    exportFormatState,
    [
      { value: "png", checked: "false" },
      { value: "webp", checked: "true" },
      { value: "jpg", checked: "false" }
    ],
    "step six inherits the WebP default selected in settings"
  );
  await waitForCompleteExportEnabled();
  assert.ok(
    after.viewport && after.editor && after.preview && after.exportPanel && before.viewport &&
      after.editor.right <= after.viewport.left + 1.5 &&
      Math.abs(after.preview.left - after.viewport.left) <= 1.5 &&
      Math.abs(after.exportPanel.right - after.viewport.right) <= 1.5 &&
      Math.abs(after.preview.width - expectedStepSixPanelWidth) <= 1.5 &&
      Math.abs(after.preview.width - after.exportPanel.width) <= 1.5 &&
      after.preview.left < before.preview.left - before.viewport.width * 0.4 &&
      after.exportPanel.left < before.exportPanel.left - before.viewport.width * 0.4,
    `step six lands with an equal half-width preview and export panel after a synchronized left pan: ${JSON.stringify({ before, after })}`
  );
  assert.ok(after.transform && after.transform !== "none", `step six retains the translated workbench transform: ${after.transform}`);

  await ctx.page.locator('button[data-step-id="visual"]').click();
  await ctx.page.waitForFunction(
    ({ expectedPreviewLeft, tolerance }) => {
      const viewport = document.querySelector('[data-testid="preview-workbench-viewport"]');
      const editor = document.querySelector('[data-workbench-panel="editor-settings"]');
      const preview = document.querySelector('[data-workbench-panel="preview"]');
      const exportPanel = document.querySelector('[data-workbench-panel="export-settings"]');
      if (!viewport || !editor || !preview || !exportPanel) return false;

      const viewportRect = viewport.getBoundingClientRect();
      const editorRect = editor.getBoundingClientRect();
      const previewRect = preview.getBoundingClientRect();
      const exportRect = exportPanel.getBoundingClientRect();
      return viewport.getAttribute("data-export-active") === "false"
        && Math.abs(editorRect.left - viewportRect.left) <= tolerance
        && Math.abs(previewRect.right - viewportRect.right) <= tolerance
        && Math.abs(previewRect.left - expectedPreviewLeft) <= tolerance
        && exportRect.left > viewportRect.right;
    },
    { expectedPreviewLeft: before.preview.left, tolerance: 1.5 },
    { polling: 80, timeout: 10_000 }
  );
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const reversed = await readPreviewWorkbenchGeometry();
  assert.equal(reversed.exportActive, "false", "reverse navigation restores the editor side of the workbench");
  assert.deepEqual(reversed.editorState, { active: "true", ariaHidden: "false", inert: false }, "reverse navigation re-enables visual settings");
  assert.deepEqual(reversed.exportState, { active: "false", ariaHidden: "true", inert: true }, "reverse navigation makes export settings inert again");
  assert.ok(
    reversed.viewport && reversed.editor && reversed.preview && reversed.exportPanel && before.viewport &&
      Math.abs(reversed.editor.left - reversed.viewport.left) <= 1.5 &&
      Math.abs(reversed.preview.right - reversed.viewport.right) <= 1.5 &&
      reversed.exportPanel.left > reversed.viewport.right &&
      Math.abs(reversed.preview.left - before.preview.left) <= 1.5,
    `step six to five returns the same track to settings-left and preview-right: ${JSON.stringify({ before, reversed })}`
  );

  await setWindowSize(1000, 700);
  await ctx.page.locator('button[data-step-id="export"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const narrow = await ctx.page.evaluate(() => {
    const preview = document.querySelector('[data-workbench-panel="preview"]');
    const editor = document.querySelector('[data-workbench-panel="editor-settings"]');
    const exportPanel = document.querySelector('[data-workbench-panel="export-settings"]');
    const track = document.querySelector('[data-testid="preview-workbench-track"]');
    const previewRect = preview?.getBoundingClientRect();
    const exportRect = exportPanel?.getBoundingClientRect();
    return {
      preview: previewRect ? { top: previewRect.top, bottom: previewRect.bottom } : null,
      exportPanel: exportRect ? { top: exportRect.top, bottom: exportRect.bottom } : null,
      editorDisplay: editor ? getComputedStyle(editor).display : null,
      exportDisplay: exportPanel ? getComputedStyle(exportPanel).display : null,
      transform: track ? getComputedStyle(track).transform : null,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.equal(narrow.editorDisplay, "none", `the minimum-width export view removes inert old settings: ${JSON.stringify(narrow)}`);
  assert.notEqual(narrow.exportDisplay, "none", `the minimum-width export settings remain visible: ${JSON.stringify(narrow)}`);
  assert.equal(narrow.transform, "none", `the minimum-width layout uses the stacked reduced transform: ${JSON.stringify(narrow)}`);
  assert.ok(
    narrow.preview && narrow.exportPanel && narrow.exportPanel.top < narrow.preview.top,
    `the minimum-width layout keeps export settings before the preview: ${JSON.stringify(narrow)}`
  );
  assert.ok(narrow.horizontalOverflow <= 1, `the minimum-width workbench avoids horizontal overflow: ${JSON.stringify(narrow)}`);
}


export async function assertPreviewFits(width, height, scrolled) {
  await setWindowSize(width, height);
  await ctx.page.locator('[data-testid="editor-surface"]').evaluate((element, shouldScroll) => {
    element.scrollTop = shouldScroll ? element.scrollHeight : 0;
  }, scrolled);
  try {
    await ctx.page.waitForFunction(() => {
      const preview = document.querySelector('[data-testid="lyric-card-preview"]');
      if (!(preview instanceof HTMLElement)) return false;
      const rect = preview.getBoundingClientRect();
      return rect.top >= -1 && rect.bottom <= window.innerHeight + 1;
    }, undefined, { timeout: 5_000 });
  } catch (error) {
    const geometry = await ctx.page.evaluate(() => {
      const preview = document.querySelector('[data-testid="lyric-card-preview"]');
      const previewPanel = document.querySelector('[data-workbench-panel="preview"]');
      const track = document.querySelector('[data-testid="preview-workbench-track"]');
      const editor = document.querySelector('[data-testid="editor-surface"]');
      const rect = (element) => {
        const value = element?.getBoundingClientRect();
        return value ? { top: value.top, bottom: value.bottom, height: value.height } : null;
      };
      return {
        preview: rect(preview),
        previewPanel: rect(previewPanel),
        track: rect(track),
        editor: rect(editor),
        editorScrollTop: editor instanceof HTMLElement ? editor.scrollTop : null,
        viewportHeight: window.innerHeight
      };
    });
    throw new Error(`${width}x${height} preview did not settle inside the viewport: ${JSON.stringify(geometry)}`, { cause: error });
  }
  const bounds = await ctx.page.getByTestId("lyric-card-preview").evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const shell = element.querySelector('[data-testid="lyric-card-preview-shell"]');
    return {
      top: rect.top,
      bottom: rect.bottom,
      viewportHeight: window.innerHeight,
      shellClientHeight: shell?.clientHeight ?? 0,
      shellScrollHeight: shell?.scrollHeight ?? 0,
      scale: shell?.getAttribute("data-preview-scale") ?? ""
    };
  });
  assert.ok(bounds.top >= -1, `${width}x${height} preview begins above the viewport: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.bottom <= bounds.viewportHeight + 1, `${width}x${height} preview exceeds the viewport: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.shellScrollHeight <= bounds.shellClientHeight + 1, `${width}x${height} preview card is clipped: ${JSON.stringify(bounds)}`);
  assert.ok(Number(bounds.scale) > 0, `${width}x${height} preview scale is invalid: ${JSON.stringify(bounds)}`);
}

export async function assertExampleImportRemeasuresPreview() {
  await setWindowSize(1440, 900);
  await waitForLayoutStable(ctx.page.getByTestId("preview-workbench-track"), 10_000);
  await waitForLayoutStable(ctx.page.getByTestId("lyric-card-preview-shell"), 10_000);
  await ctx.page.waitForFunction(() => {
    const shell = document.querySelector('[data-testid="lyric-card-preview-shell"]');
    const card = shell?.querySelector('[data-export-card="true"]');
    if (!(shell instanceof HTMLElement) || !(card instanceof HTMLElement)) return false;
    const rect = shell.getBoundingClientRect();
    const styles = getComputedStyle(shell);
    const availableWidth = shell.clientWidth - Number.parseFloat(styles.paddingLeft) - Number.parseFloat(styles.paddingRight);
    const availableHeight = window.innerHeight - rect.top - Number.parseFloat(styles.paddingTop) - Number.parseFloat(styles.paddingBottom) - 16;
    const expectedScale = Math.min(
      Math.max(availableWidth, 120) / card.offsetWidth,
      Math.max(availableHeight, 120) / card.offsetHeight,
      0.52
    );
    const scale = Number(shell.getAttribute("data-preview-scale"));
    return Number.isFinite(scale) && Math.abs(scale - expectedScale) <= 0.005;
  }, undefined, { timeout: 10_000 });
  const beforeMeasurement = await ctx.page.getByTestId("lyric-card-preview-shell").evaluate((shell) => {
    const card = shell.querySelector('[data-export-card="true"]');
    if (!(shell instanceof HTMLElement) || !(card instanceof HTMLElement)) return null;
    const rect = shell.getBoundingClientRect();
    const styles = getComputedStyle(shell);
    const availableWidth = shell.clientWidth - Number.parseFloat(styles.paddingLeft) - Number.parseFloat(styles.paddingRight);
    const availableHeight = window.innerHeight - rect.top - Number.parseFloat(styles.paddingTop) - Number.parseFloat(styles.paddingBottom) - 16;
    const expected = Math.min(
      Math.max(availableWidth, 120) / card.offsetWidth,
      Math.max(availableHeight, 120) / card.offsetHeight,
      0.52
    );
    return {
      actual: Number(shell.getAttribute("data-preview-scale")),
      expected,
      cardWidth: card.offsetWidth,
      cardHeight: card.offsetHeight,
      availableWidth,
      availableHeight
    };
  });
  assert.ok(beforeMeasurement, "precondition exposes preview geometry");
  assert.ok(
    Math.abs(beforeMeasurement.actual - beforeMeasurement.expected) <= 0.005,
    `precondition uses the calculated preview scale: ${JSON.stringify(beforeMeasurement)}`
  );
  assert.equal(await ctx.page.locator('button[data-step-id="layout"]').getAttribute("aria-current"), "step", "example import starts on step three");

  await ctx.page.getByTestId("editor-surface").getByTestId("examples-button").click();
  await ctx.page.getByTestId("load-example-opalite").waitFor({ state: "visible" });
  await setNativeDialogDecision("accept", "替换当前歌曲？");
  await ctx.page.getByTestId("load-example-opalite").click();

  await waitForLayoutStable(ctx.page.getByTestId("editor-surface"), 10_000);
  await waitForLayoutStable(ctx.page.getByTestId("preview-workbench-track"), 10_000);
  await waitForLayoutStable(ctx.page.getByTestId("lyric-card-preview-shell"), 10_000);
  await ctx.page.waitForFunction(() => {
    const surface = document.querySelector('[data-testid="editor-surface"]');
    const shell = document.querySelector('[data-testid="lyric-card-preview-shell"]');
    const card = shell?.querySelector('[data-export-card="true"]');
    if (!(surface instanceof HTMLElement) || !(shell instanceof HTMLElement) || !(card instanceof HTMLElement)) return false;
    const transform = getComputedStyle(surface).transform;
    const matrix = transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
    const rect = shell.getBoundingClientRect();
    const styles = getComputedStyle(shell);
    const availableWidth = shell.clientWidth - Number.parseFloat(styles.paddingLeft) - Number.parseFloat(styles.paddingRight);
    const availableHeight = window.innerHeight - rect.top - Number.parseFloat(styles.paddingTop) - Number.parseFloat(styles.paddingBottom) - 16;
    const expectedScale = Math.min(
      Math.max(availableWidth, 120) / card.offsetWidth,
      Math.max(availableHeight, 120) / card.offsetHeight,
      0.52
    );
    const scale = Number(shell.getAttribute("data-preview-scale"));
    return surface.getAttribute("aria-hidden") === "false" &&
      Math.abs(matrix.m41) <= 1 &&
      Math.abs(matrix.m42) <= 1 &&
      Number.isFinite(scale) &&
      Math.abs(scale - expectedScale) <= 0.005;
  }, undefined, { timeout: 10_000 });

  const afterMeasurement = await ctx.page.getByTestId("lyric-card-preview-shell").evaluate((shell) => {
    const card = shell.querySelector('[data-export-card="true"]');
    if (!(shell instanceof HTMLElement) || !(card instanceof HTMLElement)) return null;
    const rect = shell.getBoundingClientRect();
    const styles = getComputedStyle(shell);
    const availableWidth = shell.clientWidth - Number.parseFloat(styles.paddingLeft) - Number.parseFloat(styles.paddingRight);
    const availableHeight = window.innerHeight - rect.top - Number.parseFloat(styles.paddingTop) - Number.parseFloat(styles.paddingBottom) - 16;
    const expected = Math.min(
      Math.max(availableWidth, 120) / card.offsetWidth,
      Math.max(availableHeight, 120) / card.offsetHeight,
      0.52
    );
    return {
      actual: Number(shell.getAttribute("data-preview-scale")),
      expected,
      cardWidth: card.offsetWidth,
      cardHeight: card.offsetHeight,
      availableWidth,
      availableHeight
    };
  });
  assert.ok(afterMeasurement, "example import exposes returned preview geometry");
  assert.ok(
    Math.abs(afterMeasurement.actual - afterMeasurement.expected) <= 0.005,
    `example import restores the calculated preview scale: ${JSON.stringify(afterMeasurement)}`
  );
  assert.equal(await ctx.page.locator('button[data-step-id="layout"]').getAttribute("aria-current"), "step", "example import returns directly to step three");
}

export async function assertBuiltInExamplesAutoWidth() {
  await ctx.page.locator('button[data-step-id="font"]').click();
  const lineHeight = ctx.page.getByRole("slider", { name: "行高", exact: true });
  assert.equal(await lineHeight.getAttribute("min"), "1.5", "desktop exposes the new line-height minimum");
  assert.equal(await lineHeight.getAttribute("max"), "2.1", "desktop exposes the new line-height maximum");
  assert.equal(await lineHeight.getAttribute("step"), "0.05", "desktop preserves 0.05 line-height steps");
  assert.equal(await lineHeight.inputValue(), "1.8", "desktop starts at the new 1.8 line height");

  await ctx.page.locator('button[data-step-id="layout"]').click();

  const autoWidth = ctx.page.getByRole("switch", { name: "自动宽度", exact: true });
  const width = ctx.page.getByRole("slider", { name: "宽度", exact: true });
  const results = {};

  for (const [caseIndex, example] of builtInAutoWidthCases.entries()) {
    await ctx.page.locator('button[data-step-id="layout"]').click();
    if (await autoWidth.getAttribute("aria-checked") === "true") {
      await autoWidth.click();
    }

    await ctx.page.getByTestId("editor-surface").getByTestId("examples-button").click();
    await ctx.page.getByTestId(`load-example-${example.id}`).waitFor({ state: "visible" });
    if (caseIndex === 0) {
      const actualIds = await ctx.page.locator('[data-testid^="load-example-"]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-testid")?.replace("load-example-", "")).filter(Boolean)
      );
      assert.deepEqual(
        actualIds.sort(),
        builtInAutoWidthCases.map((item) => item.id).sort(),
        "desktop auto-width fixtures cover every built-in example"
      );
    }

    await setNativeDialogDecision("accept", "替换当前歌曲？");
    await ctx.page.getByTestId(`load-example-${example.id}`).click();
    await ctx.page.locator('button[data-step-id="layout"][aria-current="step"]').waitFor({ state: "visible" });

    await ctx.page.locator('button[data-step-id="lyrics"]').click();
    const original = ctx.page.getByRole("textbox", { name: "原文", exact: true });
    assert.equal(
      (await original.inputValue()).split(/\r?\n/).filter((line) => line.trim()).length,
      example.lyricLines,
      `${example.id} loads its original lyric lines`
    );
    const translationToggle = ctx.page.getByTestId("translation-toggle");
    assert.equal(
      await translationToggle.getAttribute("aria-checked"),
      example.translationLines > 0 ? "true" : "false",
      `${example.id} resolves the zh translation state`
    );
    if (example.translationLines > 0) {
      const translation = ctx.page.getByRole("textbox", { name: "译文", exact: true });
      assert.equal(
        (await translation.inputValue()).split(/\r?\n/).filter((line) => line.trim()).length,
        example.translationLines,
        `${example.id} loads its translated lyric lines`
      );
    }

    await ctx.page.locator('button[data-step-id="layout"]').click();
    const settledWidths = [];
    for (const key of ["Home", "End"]) {
      if (await autoWidth.getAttribute("aria-checked") === "true") {
        await autoWidth.click();
      }
      await width.focus();
      await width.press(key);
      await ctx.page.evaluate(async () => { await document.fonts.ready; });
      await autoWidth.click();
      const settled = await waitForSliderValueInRange(
        width,
        example.min,
        example.max,
        `${example.id} settles inside its calibrated range after ${key}`
      );
      settledWidths.push(settled);
    }

    assert.equal(settledWidths[0], settledWidths[1], `${example.id} ignores the enabling width`);
    assert.ok(
      settledWidths[0] >= example.min && settledWidths[0] <= example.max,
      `${example.id} width ${settledWidths[0]} is outside ${example.min}-${example.max}`
    );
    assert.equal(settledWidths[0] % 20, 0, `${example.id} uses a candidate width`);
    const wrapMetrics = await measureExportCardOrphans();
    assert.ok(wrapMetrics, `${example.id} exposes auto-width wrap metrics`);
    assert.equal(wrapMetrics.lyricLines, example.lyricLines, `${example.id} measures every lyric line`);
    assert.equal(wrapMetrics.translationLines, example.translationLines, `${example.id} measures every translation line`);
    assert.equal(wrapMetrics.severeOrphans, 0, `${example.id} leaves no severe orphan: ${JSON.stringify(wrapMetrics)}`);
    results[example.id] = settledWidths[0];
  }

  if (await autoWidth.getAttribute("aria-checked") === "true") {
    await autoWidth.click();
  }
  return results;
}

