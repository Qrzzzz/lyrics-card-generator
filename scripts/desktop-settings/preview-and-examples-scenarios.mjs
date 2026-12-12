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

async function assertStepperFits(stepId) {
  const result = await ctx.page.evaluate(() => {
    const rail = document.querySelector(".lyrics-stepper-rail");
    const bounds = rail.getBoundingClientRect();
    const buttons = [...rail.querySelectorAll("button")];
    return {
      active: rail.querySelector('[aria-current="step"]')?.getAttribute("data-step-id"),
      clipped: buttons.some(button => {
        const rect = button.getBoundingClientRect();
        return rect.width && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.bottom > bounds.bottom + 1);
      }),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.equal(result.active, stepId, `${stepId} remains active after resizing`);
  assert.ok(!result.clipped && result.overflow <= 1, `${stepId} keeps navigation and actions inside the window`);
}

export async function assertFocusedPresentation(width, height) {
  await setWindowSize(width, height);
  await waitForLayoutStable(ctx.page.locator('[data-stepper-presentation="focus"]'));
  await assertStepperFits("link");
  const primary = ctx.page.getByTestId("song-search-primary");
  const aside = ctx.page.getByTestId("song-import-aside");
  await primary.getByRole("combobox").waitFor({ state: "visible" });
  await primary.getByTestId("song-import-alternates").locator('input:not([type="file"])').waitFor({ state: "visible" });
  await primary.locator('input[type="file"]').waitFor({ state: "attached" });
  await aside.getByTestId("song-info-toggle").waitFor({ state: "visible" });
  await aside.getByTestId("song-import-cover").waitFor({ state: "visible" });
  const searchBox = await primary.boundingBox();
  const asideBox = await aside.boundingBox();
  assert.ok(searchBox && asideBox && searchBox.x + searchBox.width <= asideBox.x + 1, "song search and metadata do not overlap");
  assert.equal(await ctx.page.getByTestId("stepper-back-button").count(), 0, "the first step has no back action");
  await assertExportHost(`step one ${width}x${height}`);
}

export async function assertUnifiedPreviewChrome(stepId) {
  await ctx.page.locator(`button[data-step-id="${stepId}"]`).click();
  await waitForLayoutStable(ctx.page.locator('[data-stepper-presentation="preview-workbench"]'));
  await assertStepperFits(stepId);
  const rail = await ctx.page.locator(".lyrics-stepper-rail").boundingBox();
  const workbench = await ctx.page.getByTestId("preview-workbench-viewport").boundingBox();
  assert.ok(rail && workbench && rail.y + rail.height <= workbench.y + 1, `${stepId} keeps the workbench below navigation`);
}

export async function readPreviewWorkbenchGeometry() {
  return ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="preview-workbench-viewport"]');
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
      editor: rect(editor),
      preview: rect(preview),
      exportPanel: rect(exportPanel),
      settingsRatio: Number(viewport?.getAttribute('data-settings-ratio') ?? 0),
      resizerDragging: resizer?.getAttribute('data-dragging') ?? null,
      visualColumns: columnCount('visual-toggle-grid'),
      layoutColumns: columnCount('layout-settings-grid'),
      editorState: state(editor),
      exportState: state(exportPanel)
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

export async function assertPreviewWorkbenchNavigation() {
  await setWindowSize(1280, 900);
  await ctx.page.locator('button[data-step-id="visual"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));

  const initial = await readPreviewWorkbenchGeometry();
  const resizer = ctx.page.getByTestId('preview-workbench-resizer');
  const waitForLimit = (limit) => ctx.page.waitForFunction((attribute) => {
    const handle = document.querySelector('[data-testid="preview-workbench-resizer"]');
    return handle && handle.getAttribute("aria-valuenow") === handle.getAttribute(attribute);
  }, limit);
  await resizer.focus();
  await ctx.page.keyboard.press('End');
  await waitForLimit('aria-valuemax');
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const expanded = await readPreviewWorkbenchGeometry();
  assert.ok(
    expanded.editor && expanded.preview && initial.editor && initial.preview &&
      expanded.editor.width > initial.editor.width &&
      expanded.preview.width < initial.preview.width && expanded.preview.width > 0,
    `End expands settings while keeping the preview visible: ${JSON.stringify({ initial, expanded })}`
  );
  await ctx.page.screenshot({ path: path.join(reportDirectory, "step-five-expanded.png"), fullPage: false });

  await ctx.page.locator('button[data-step-id="layout"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('layout-settings-grid'));
  const expandedLayout = await readPreviewWorkbenchGeometry();
  assert.equal(expandedLayout.layoutColumns, expanded.visualColumns, "layout and visual settings reflow consistently at the same width");
  await ctx.page.screenshot({ path: path.join(reportDirectory, "step-three-expanded.png"), fullPage: false });

  await ctx.page.locator('button[data-step-id="visual"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('visual-toggle-grid'));
  await ctx.page.getByTestId('preview-workbench-resizer').focus();
  await ctx.page.keyboard.press('Home');
  await waitForLimit('aria-valuemin');
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));

  const viewportBox = await ctx.page.getByTestId('preview-workbench-viewport').boundingBox();
  const resizerBox = await ctx.page.getByTestId('preview-workbench-resizer').boundingBox();
  assert.ok(viewportBox && resizerBox, "the adjustable workbench exposes draggable geometry");
  await ctx.page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + Math.min(80, resizerBox.height / 2));
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(viewportBox.x + 10 + (viewportBox.width - 20) * 0.62, resizerBox.y + Math.min(80, resizerBox.height / 2), { steps: 8 });
  await ctx.page.mouse.up();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const dragged = await readPreviewWorkbenchGeometry();
  assert.equal(dragged.resizerDragging, "false", "pointer release ends the resize interaction");
  assert.ok(dragged.settingsRatio > initial.settingsRatio && dragged.settingsRatio < expanded.settingsRatio, `pointer drag sets a continuous ratio: ${JSON.stringify(dragged)}`);

  await ctx.page.getByTestId('preview-workbench-resizer').dblclick();
  await waitForLimit('aria-valuemin');
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  await ctx.page.getByTestId('preview-workbench-resizer').focus();
  await ctx.page.keyboard.press('End');
  await waitForLimit('aria-valuemax');
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const before = await readPreviewWorkbenchGeometry();
  assert.deepEqual(before.editorState, { active: "true", ariaHidden: "false", inert: false }, "step five editor settings remain interactive");
  assert.deepEqual(before.exportState, { active: "false", ariaHidden: "true", inert: true }, "step six export settings stay inert off-screen");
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

  await ctx.page.locator('button[data-step-id="export"]').click();
  await waitForCompleteExportEnabled();
  const after = await readPreviewWorkbenchGeometry();
  assert.equal(after.editorState.inert, true, "hidden settings are inert during export");
  assert.ok(after.preview && before.preview && after.exportPanel &&
    Math.abs(after.preview.left - before.preview.left) <= 1 &&
    Math.abs(after.preview.width - before.preview.width) <= 1 &&
    after.exportPanel.right <= after.preview.left, "export preserves the resized preview and leaves its controls to the left");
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
  await ctx.page.locator('button[data-step-id="visual"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const reversed = await readPreviewWorkbenchGeometry();
  assert.equal(reversed.exportState.inert, true, "returning to settings disables hidden export controls");
  assert.ok(Math.abs(reversed.preview.left - before.preview.left) <= 1, "the preview remains anchored on return");

  await setWindowSize(1000, 700);
  await ctx.page.locator('button[data-step-id="export"]').click();
  await waitForLayoutStable(ctx.page.getByTestId('preview-workbench-track'));
  const narrow = await ctx.page.evaluate(() => {
    const preview = document.querySelector('[data-workbench-panel="preview"]');
    const editor = document.querySelector('[data-workbench-panel="editor-settings"]');
    const exportPanel = document.querySelector('[data-workbench-panel="export-settings"]');
    const previewRect = preview?.getBoundingClientRect();
    const exportRect = exportPanel?.getBoundingClientRect();
    return {
      preview: previewRect ? { top: previewRect.top, bottom: previewRect.bottom } : null,
      exportPanel: exportRect ? { top: exportRect.top, bottom: exportRect.bottom } : null,
      editorDisplay: editor ? getComputedStyle(editor).display : null,
      exportDisplay: exportPanel ? getComputedStyle(exportPanel).display : null,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.equal(narrow.editorDisplay, "none", `the minimum-width export view removes inert old settings: ${JSON.stringify(narrow)}`);
  assert.notEqual(narrow.exportDisplay, "none", `the minimum-width export settings remain visible: ${JSON.stringify(narrow)}`);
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

