import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";
import { ctx, reportDirectory } from "./context.mjs";
import {
  activateLyricsTool,
  selectSettingsSection,
  setAppReducedMotion,
  setNativeDialogDecision,
  setWindowSize,
  waitForLayoutStable,
  waitForLyricsLineBudget,
  waitForVisible
} from "./helpers.mjs";

export async function assertLyricsWorkspaceSplitInteractions() {
  await setWindowSize(1280, 900);
  await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace-split"));
  const fixedLayout = await ctx.page.getByTestId("lyrics-workspace-split").evaluate((split) => ({
    ratio: Number(split.getAttribute("data-editor-ratio")),
    splitWidth: split.getBoundingClientRect().width,
    toolsWidth: document.querySelector('[data-testid="lyrics-sidebar"]')?.getBoundingClientRect().width ?? 0,
    statusInsideToolbar: Boolean(document.querySelector('[data-testid="lyrics-command-bar"]')?.contains(
      document.querySelector('[data-testid="lyrics-status-bar"]')
    ))
  }));
  assert.ok(Math.abs(fixedLayout.ratio - 2 / 3) <= 0.002, `desktop lyrics use the fixed maximum sidebar ratio: ${JSON.stringify(fixedLayout)}`);
  assert.ok(Math.abs(fixedLayout.toolsWidth / (fixedLayout.splitWidth - 8) - 1 / 3) <= 0.01, `the sidebar occupies one third of usable width: ${JSON.stringify(fixedLayout)}`);
  assert.equal(fixedLayout.statusInsideToolbar, true, "cursor and scope status live inside the command toolbar");
  assert.equal(await ctx.page.getByTestId("lyrics-workspace-resizer").count(), 0, "step two exposes no width adjustment separator");
  assert.equal(await ctx.page.getByTestId("lyrics-command-sidebar-toggle").count(), 1, "desktop step two exposes a collapse button");
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-collapsed"), null, "the sidebar has no collapsed state");
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar-collapsed-layer").count(), 0, "the collapsed motion layer is removed");

  await ctx.page.locator('[data-testid="editor-surface"] [data-testid="settings-button"]').click();
  await waitForVisible("settings-surface");
  await selectSettingsSection("ai");
  await (await waitForVisible("ai-open-api")).click();
  await ctx.page.getByTestId("ai-api-key-input").fill("sk-desktop-panel-regression");
  await expect.poll(() => ctx.page.evaluate(async () => Boolean((await window.lyricsCardDesktop?.loadAISettings())?.hasApiKey)),
    { timeout: 30_000 }).toBe(true);
  await ctx.page.getByTestId("settings-close-button").click();
  await ctx.page.locator('[data-testid="settings-surface"][data-surface-state="closed"]').waitFor({ state: "attached" });

  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();
  const pasteSection = ctx.page.getByTestId("lyrics-cleanup-section-paste");
  assert.equal(await pasteSection.locator("summary").count(), 0, "single-action cleanup section has no redundant disclosure");
  await ctx.page.getByTestId("lyrics-cleanup-paste").waitFor({ state: "visible" });
  for (const tab of ["cleanup", "translation"]) {
    await ctx.page.getByTestId(`lyrics-sidebar-tab-${tab}`).waitFor({ state: "visible" });
  }
  // Observe the transient overlap before triggering it so fast animation completion cannot hide the outgoing ctx.page first.
  const [tabSlide] = await Promise.all([
    ctx.page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
      const cleanup = document.querySelector('[data-testid="lyrics-sidebar-panel-cleanup"]');
      const translation = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
      if (
        viewport?.getAttribute("data-sidebar-ctx.page") !== "translation" ||
        !(cleanup instanceof HTMLElement) ||
        !(translation instanceof HTMLElement) ||
        cleanup.hidden ||
        translation.hidden
      ) {
        return false;
      }
      return {
        cleanupAriaHidden: cleanup.getAttribute("aria-hidden"),
        cleanupInert: cleanup.hasAttribute("inert"),
        cleanupPointerEvents: getComputedStyle(cleanup).pointerEvents,
        translationAriaHidden: translation.getAttribute("aria-hidden"),
        translationInert: translation.hasAttribute("inert")
      };
    }),
    ctx.page.getByTestId("lyrics-sidebar-tab-translation").click()
  ]);
  assert.deepEqual(
    await tabSlide.jsonValue(),
    {
      cleanupAriaHidden: "true",
      cleanupInert: true,
      cleanupPointerEvents: "none",
      translationAriaHidden: null,
      translationInert: false
    },
    "Cleanup and Translation slide concurrently while the outgoing ctx.page immediately leaves the interaction tree"
  );
  await ctx.page.waitForFunction(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const translation = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const translationRect = translation?.getBoundingClientRect();
    return Boolean(
      viewportRect &&
      translationRect &&
      Math.abs(translationRect.left - viewportRect.left) <= 1
    );
  });
  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-sidebar-ctx.page") === "cleanup" &&
    !document.querySelector('[data-testid="lyrics-sidebar-panel-cleanup"]')?.hasAttribute("hidden")
  ));
  await ctx.page.getByTestId("lyrics-status-bar").waitFor({ state: "visible" });
  assert.equal(await ctx.page.getByTestId("lyrics-cleanup-paste").isVisible(), true, "the always-open inspector exposes direct cleanup actions");

  const persistedAiSettings = await ctx.page.evaluate(() => window.lyricsCardDesktop?.loadAISettings());
  assert.equal(persistedAiSettings?.hasApiKey, true, `AI regression has configured settings: ${JSON.stringify(persistedAiSettings)}`);
  const fixedBeforeAI = await ctx.page.evaluate(() => {
    const editor = document.querySelector("#lyrics-workspace-editor")?.getBoundingClientRect();
    const sidebar = document.querySelector('[data-testid="lyrics-sidebar"]')?.getBoundingClientRect();
    const tabs = document.querySelector('[data-testid="lyrics-sidebar-tab-translation"]')?.getBoundingClientRect();
    return {
      editor: editor ? { left: editor.left, width: editor.width } : null,
      sidebar: sidebar ? { left: sidebar.left, width: sidebar.width } : null,
      tabs: tabs ? { left: tabs.left, top: tabs.top, width: tabs.width } : null
    };
  });
  const [concurrentPages] = await Promise.all([
    ctx.page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
      const cleanup = document.querySelector('[data-testid="lyrics-sidebar-panel-cleanup"]');
      const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
      const ai = document.querySelector('[data-testid="lyrics-translation-ai-ctx.page"]');
      if (
        viewport?.getAttribute("data-sidebar-ctx.page") !== "ai" ||
        !(cleanup instanceof HTMLElement) ||
        !(home instanceof HTMLElement) ||
        !(ai instanceof HTMLElement) ||
        cleanup.hidden ||
        ai.hidden
      ) {
        return false;
      }
      return {
        cleanupAriaHidden: cleanup.getAttribute("aria-hidden"),
        cleanupInert: cleanup.hasAttribute("inert"),
        cleanupPointerEvents: getComputedStyle(cleanup).pointerEvents,
        intermediateHomeHidden: home.hidden,
        aiAriaHidden: ai.getAttribute("aria-hidden")
      };
    }),
    ctx.page.getByTestId("lyrics-command-ai").click()
  ]);
  assert.deepEqual(
    await concurrentPages.jsonValue(),
    {
      cleanupAriaHidden: "true",
      cleanupInert: true,
      cleanupPointerEvents: "none",
      intermediateHomeHidden: true,
      aiAriaHidden: null
    },
    "the top AI command performs one direct Cleanup-to-AI slide without exposing the intermediate Translation home"
  );
  await ctx.page.getByTestId("lyrics-translation-ai-ctx.page").waitFor({ state: "visible" });
  await ctx.page.getByTestId("ai-translate-panel").waitFor({ state: "visible" });
  await ctx.page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "lyrics-ai-ctx.page-back",
    undefined,
    { timeout: 5_000 }
  );
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab"), "translation", "AI command selects the Translation tab");
  assert.equal(await ctx.page.getByTestId("lyrics-ai-panel-boundary").count(), 0, "AI translation is no longer an inline child of the home ctx.page");
  assert.equal(await ctx.page.getByTestId("ai-translate-panel").getAttribute("data-presentation"), "sidebar-ctx.page", "AI uses the dedicated sidebar-ctx.page presentation");
  assert.equal(
    await ctx.page.getByTestId("lyrics-ai-ctx.page-back").evaluate((node) => document.activeElement === node),
    true,
    "the top command transfers focus to the AI ctx.page back control after the slide completes"
  );
  const fixedDuringAI = await ctx.page.evaluate(() => {
    const editor = document.querySelector("#lyrics-workspace-editor")?.getBoundingClientRect();
    const sidebar = document.querySelector('[data-testid="lyrics-sidebar"]')?.getBoundingClientRect();
    const tabs = document.querySelector('[data-testid="lyrics-sidebar-tab-translation"]')?.getBoundingClientRect();
    return {
      editor: editor ? { left: editor.left, width: editor.width } : null,
      sidebar: sidebar ? { left: sidebar.left, width: sidebar.width } : null,
      tabs: tabs ? { left: tabs.left, top: tabs.top, width: tabs.width } : null
    };
  });
  for (const area of ["editor", "sidebar", "tabs"]) {
    assert.ok(fixedBeforeAI[area] && fixedDuringAI[area], `${area} geometry is measurable`);
    for (const key of Object.keys(fixedBeforeAI[area])) {
      assert.ok(
        Math.abs(fixedBeforeAI[area][key] - fixedDuringAI[area][key]) <= 1,
        `${area}.${key} stays fixed while only the Translation content ctx.page slides`
      );
    }
  }

  assert.equal(
    await ctx.page.getByTestId("ai-translate-stage-viewport").getAttribute("data-ai-stage"),
    "setup",
    "AI opens on the preset and reasoning setup ctx.page"
  );
  await setNativeDialogDecision("accept", "覆盖现有译文？");
  const confirmAITranslate = ctx.page.getByTestId("confirm-ai-translate");
  await confirmAITranslate.focus();
  assert.equal(await confirmAITranslate.isEnabled(), true, "AI translation starts from the real enabled React control");
  // Begin observing before activation so a fast runner cannot complete the
  // transient overlap before Playwright starts polling for both pages. Invoke
  // the focused button in the renderer so Playwright's synthetic key sequence
  // does not remain open across the Electron native-confirm IPC round trip.
  const [runPageTransition] = await Promise.all([
    ctx.page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="ai-translate-stage-viewport"]');
      const setup = document.querySelector('[data-testid="ai-translate-setup-ctx.page"]');
      const run = document.querySelector('[data-testid="ai-translate-run-ctx.page"]');
      if (
        viewport?.getAttribute("data-ai-stage") !== "run" ||
        !(setup instanceof HTMLElement) ||
        !(run instanceof HTMLElement)
      ) {
        return false;
      }
      return {
        setupAriaHidden: setup.getAttribute("aria-hidden"),
        setupInert: setup.hasAttribute("inert"),
        setupPointerEvents: getComputedStyle(setup).pointerEvents,
        runAriaHidden: run.getAttribute("aria-hidden"),
        runInert: run.hasAttribute("inert")
      };
    }),
    confirmAITranslate.evaluate((node) => {
      if (!(node instanceof HTMLButtonElement)) throw new Error("AI confirm control is not a button");
      node.click();
    })
  ]);
  assert.deepEqual(
    await runPageTransition.jsonValue(),
    {
      setupAriaHidden: "true",
      setupInert: true,
      setupPointerEvents: "none",
      runAriaHidden: null,
      runInert: false
    },
    "starting AI translation slides to a dedicated runtime ctx.page and immediately isolates the setup ctx.page"
  );
  await ctx.page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "lyrics-ai-run-ctx.page-back",
    undefined,
    { timeout: 5_000 }
  );
  assert.equal(
    await ctx.page.getByTestId("lyrics-translation-ctx.page-viewport").getAttribute("data-sidebar-ctx.page"),
    "ai",
    "the runtime transition stays inside the fixed AI sidebar route"
  );
  await ctx.page.evaluate(() => {
    const cancel = document.querySelector('[data-testid="cancel-ai-translate"]');
    if (cancel instanceof HTMLButtonElement) cancel.click();
  });
  await ctx.page.waitForFunction(() => {
    const command = document.querySelector('[data-testid="lyrics-command-ai"]');
    return command instanceof HTMLButtonElement && !command.disabled;
  });
  await ctx.page.getByTestId("lyrics-sidebar-tab-cleanup").click();
  await ctx.page.waitForFunction(() => (
    document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-sidebar-ctx.page") === "cleanup"
  ));
  await ctx.page.getByTestId("lyrics-command-ai").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-sidebar-ctx.page") === "ai"
      && document.activeElement?.getAttribute("data-testid") === "lyrics-ai-run-ctx.page-back",
    undefined,
    { timeout: 5_000 }
  );
  assert.equal(
    await ctx.page.getByTestId("ai-translate-stage-viewport").getAttribute("data-ai-stage"),
    "run",
    "the AI command restores a retained run/results ctx.page and focuses its active back control"
  );
  await ctx.page.getByTestId("lyrics-ai-run-ctx.page-back").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="ai-translate-stage-viewport"]')?.getAttribute("data-ai-stage") === "setup"
      && document.activeElement?.getAttribute("data-testid") === "confirm-ai-translate",
    undefined,
    { timeout: 5_000 }
  );
  assert.equal(
    await ctx.page.getByTestId("ai-translate-run-ctx.page").count(),
    0,
    "returning from the runtime ctx.page completes its exit before restoring setup focus"
  );

  await ctx.page.getByTestId("lyrics-ai-ctx.page-back").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "home"
      && document.activeElement?.getAttribute("data-testid") === "ai-translate-button",
    undefined,
    { timeout: 5_000 }
  );
  await ctx.page.getByTestId("lyrics-translation-home-ctx.page").waitFor({ state: "visible" });
  const translationHierarchy = await ctx.page.evaluate(() => {
    const primary = document.querySelector('[data-testid="lyrics-translation-primary"]');
    const tools = document.querySelector('[data-testid="lyrics-translation-column-tools"]');
    const primaryRect = primary?.getBoundingClientRect();
    const toolsRect = tools?.getBoundingClientRect();
    return {
      primaryBeforeTools: Boolean(primaryRect && toolsRect && primaryRect.top < toolsRect.top),
      toggleInPrimary: Boolean(primary?.contains(document.querySelector('[data-testid="translation-toggle"]'))),
      aiInPrimary: Boolean(primary?.contains(document.querySelector('[data-testid="lyrics-ai-entry"]'))),
      splitInTools: Boolean(tools?.contains(document.querySelector('[data-testid="lyrics-translation-section-split"]'))),
      formatInTools: Boolean(tools?.contains(document.querySelector('[data-testid="lyrics-translation-section-format"]'))),
      swapInTools: Boolean(tools?.contains(document.querySelector('[data-testid="lyrics-translation-section-swap"]')))
    };
  });
  assert.deepEqual(
    translationHierarchy,
    {
      primaryBeforeTools: true,
      toggleInPrimary: true,
      aiInPrimary: true,
      splitInTools: true,
      formatInTools: true,
      swapInTools: true
    },
    `translation first view prioritizes enablement and AI before one column-tools group: ${JSON.stringify(translationHierarchy)}`
  );
  assert.equal(
    await ctx.page.getByTestId("ai-translate-button").evaluate((node) => document.activeElement === node),
    true,
    "returning from the AI ctx.page restores focus to the home-ctx.page AI trigger"
  );

  await setAppReducedMotion(true);
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-reduced-motion") === "true"
  );
  await ctx.page.getByTestId("ai-translate-button").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "ai"
      && document.activeElement?.getAttribute("data-testid") === "lyrics-ai-ctx.page-back",
    undefined,
    { timeout: 5_000 }
  );
  const reducedMotionAIPage = await ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const aiPage = document.querySelector('[data-testid="lyrics-translation-ai-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const pageRect = aiPage?.getBoundingClientRect();
    return {
      reducedMotion: viewport?.getAttribute("data-reduced-motion"),
      horizontalOffset: viewportRect && pageRect ? pageRect.left - viewportRect.left : null,
      transform: aiPage ? getComputedStyle(aiPage).transform : null
    };
  });
  assert.equal(reducedMotionAIPage.reducedMotion, "true", "the Translation viewport follows the shared reduced-motion preference");
  assert.ok(
    reducedMotionAIPage.horizontalOffset !== null && Math.abs(reducedMotionAIPage.horizontalOffset) <= 1,
    `reduced motion enters the AI ctx.page without horizontal travel: ${JSON.stringify(reducedMotionAIPage)}`
  );
  await ctx.page.getByTestId("lyrics-ai-ctx.page-back").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "home"
      && document.activeElement?.getAttribute("data-testid") === "ai-translate-button",
    undefined,
    { timeout: 5_000 }
  );
  await setAppReducedMotion(false);
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-reduced-motion") === "false"
  );
  const homeOffsetAfterReducedMotion = await ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const homeRect = home?.getBoundingClientRect();
    return viewportRect && homeRect ? homeRect.left - viewportRect.left : null;
  });
  assert.ok(
    homeOffsetAfterReducedMotion !== null && Math.abs(homeOffsetAfterReducedMotion) <= 1,
    `restoring regular motion keeps the active Translation home ctx.page anchored: ${homeOffsetAfterReducedMotion}`
  );

  await ctx.page.getByTestId("ai-translate-button").click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "ai"
      && document.activeElement?.getAttribute("data-testid") === "lyrics-ai-ctx.page-back",
    undefined,
    { timeout: 5_000 }
  );
  await ctx.page.locator('button[data-step-id="layout"]').click();
  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await ctx.page.waitForFunction(
    () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "home",
    undefined,
    { timeout: 5_000 }
  );
  assert.equal(await ctx.page.getByTestId("lyrics-translation-ai-ctx.page").count(), 0, "unmounting step two clears the AI child ctx.page before the workspace is reopened");
  const homeOffsetAfterStepReopen = await ctx.page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]');
    const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
    const viewportRect = viewport?.getBoundingClientRect();
    const homeRect = home?.getBoundingClientRect();
    return viewportRect && homeRect ? homeRect.left - viewportRect.left : null;
  });
  assert.ok(
    homeOffsetAfterStepReopen !== null && Math.abs(homeOffsetAfterStepReopen) <= 1,
    `reopening Step 2 anchors the Translation home ctx.page inside its viewport: ${homeOffsetAfterStepReopen}`
  );

  await ctx.page.getByTestId("lyrics-swap-preview").click();
  await ctx.page.getByTestId("lyrics-swap-preview-result").waitFor({ state: "visible" });
  assert.equal(
    await ctx.page.getByTestId("lyrics-swap-preview-result").evaluate((node) => Boolean(
      node.closest(".lyrics-sidebar-operation")?.querySelector('[data-testid="lyrics-swap-preview"]')
    )),
    true,
    "the dangerous column swap keeps its preview and confirmation inline with the invoking operation"
  );
  await ctx.page.getByTestId("lyrics-swap-preview").click();
  await ctx.page.getByTestId("lyrics-swap-preview-result").waitFor({ state: "hidden" });

  await ctx.page.locator('button[data-step-id="layout"]').click();
  await ctx.page.locator('button[data-step-id="lyrics"]').click();
  await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "visible" });
  assert.equal(await ctx.page.getByTestId("lyrics-sidebar").getAttribute("data-active-tab"), "translation", "step switching preserves the active sidebar tab");
  assert.equal(await ctx.page.getByTestId("lyrics-command-sidebar-toggle").count(), 1, "step switching retains the desktop collapse control");
  assert.ok(Math.abs(Number(await ctx.page.getByTestId("lyrics-workspace-split").getAttribute("data-editor-ratio")) - 2 / 3) <= 0.002, "step switching preserves the fixed maximum sidebar width");
}

export async function assertLyricsWorkspaceContentPressure(originalLyrics, translationLyrics, translationToggle) {
  await setWindowSize(1920, 1080);
  await translationToggle.click();
  await translationLyrics.waitFor({ state: "detached" });

  const shortThirtySix = Array.from({ length: 36 }, (_, index) => `short phrase ${String(index + 1).padStart(2, "0")}`).join("\n");
  await originalLyrics.fill(shortThirtySix);
  await waitForLyricsLineBudget("36 / 36");
  const singleColumn = await ctx.page.getByTestId("lyrics-editor-columns").evaluate((columns) => {
    const editor = columns.querySelector("textarea");
    const viewport = columns.parentElement;
    const columnsRect = columns.getBoundingClientRect();
    const viewportRect = viewport?.getBoundingClientRect();
    const editorRect = editor?.getBoundingClientRect();
    return {
      bilingual: columns.getAttribute("data-bilingual"),
      columnsWidth: columnsRect.width,
      editorWidth: editorRect?.width ?? 0,
      leftGap: viewportRect ? columnsRect.left - viewportRect.left : 0,
      rightGap: viewportRect ? viewportRect.right - columnsRect.right : 0,
      textareaCount: columns.querySelectorAll('textarea:not([data-lyrics-editor-measure="true"])').length
    };
  });
  assert.equal(singleColumn.bilingual, "false", "single-language editing uses one canvas");
  assert.equal(singleColumn.textareaCount, 1, "single-language editing renders one textarea");
  assert.ok(singleColumn.columnsWidth >= 720 && singleColumn.columnsWidth <= 840, `single-language paper stays in the comfortable width range: ${JSON.stringify(singleColumn)}`);
  assert.ok(Math.abs(singleColumn.leftGap - singleColumn.rightGap) <= 2, `single-language paper stays centered: ${JSON.stringify(singleColumn)}`);

  await setWindowSize(1000, 700);
  const ninetySixLines = Array.from({ length: 96 }, (_, index) => `pressure line ${String(index + 1).padStart(2, "0")}`).join("\n");
  await originalLyrics.fill(ninetySixLines);
  await waitForLyricsLineBudget("96 / 36");
  await ctx.page.getByTestId("lyrics-shared-scroll").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const longLine = "a deliberately long lyric fragment ".repeat(28).trim();
  const trimmedThirtySix = [longLine, ...Array.from({ length: 35 }, (_, index) => `trimmed line ${index + 2}`)].join("\n");
  await originalLyrics.fill(trimmedThirtySix);
  await waitForLyricsLineBudget("36 / 36");
  const pressureResult = await ctx.page.getByTestId("lyrics-workspace").evaluate((workspace) => {
    const textarea = workspace.querySelector("textarea");
    const shared = workspace.querySelector('[data-testid="lyrics-shared-scroll"]');
    return {
      textareaCount: workspace.querySelectorAll('textarea:not([data-lyrics-editor-measure="true"])').length,
      textareaScrollWidth: textarea?.scrollWidth ?? 0,
      textareaClientWidth: textarea?.clientWidth ?? 0,
      sharedOverflowX: shared ? getComputedStyle(shared).overflowX : null,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.equal(pressureResult.textareaCount, 1, "96-line trimming pressure stays in the single editor");
  assert.ok(pressureResult.textareaScrollWidth <= pressureResult.textareaClientWidth + 1, `long lines wrap without textarea overflow: ${JSON.stringify(pressureResult)}`);
  assert.equal(pressureResult.sharedOverflowX, "hidden", "long lines do not add a shared horizontal scrollbar");
  assert.ok(pressureResult.pageOverflow <= 1, `pressure content does not overflow the window: ${JSON.stringify(pressureResult)}`);

  await translationToggle.click();
  await translationLyrics.waitFor({ state: "visible" });
}

export async function assertLyricsWorkspaceNarrowBehavior(originalLyrics, translationLyrics) {
  const previousMinimumSize = await ctx.electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const previous = window.getMinimumSize();
    window.setMinimumSize(600, 600);
    return previous;
  });
  try {
    await setWindowSize(760, 720);
    await ctx.page.waitForFunction(() => document.querySelector('[data-testid="lyrics-workspace-split"]')?.getAttribute("data-side-by-side") === "false");
    assert.equal(await ctx.page.getByTestId("lyrics-sidebar").count(), 1, "narrow layout keeps one stable drawer lifecycle");
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "hidden" });
    assert.equal(await ctx.page.getByTestId("lyrics-workspace-resizer").count(), 0, "narrow layout removes the desktop separator");
    const editorWidthBefore = await ctx.page.locator("#lyrics-workspace-editor").evaluate((node) => node.getBoundingClientRect().width);
    await ctx.page.getByTestId("lyrics-command-sidebar-toggle").click();
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "visible" });
    await waitForLayoutStable(ctx.page.getByTestId("lyrics-sidebar"));
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar-close-drawer").evaluate((node) => document.activeElement === node),
      true,
      "opening the narrow drawer moves keyboard focus to its close control"
    );
    const drawerGeometry = await ctx.page.evaluate(() => {
      const editor = document.querySelector('#lyrics-workspace-editor');
      const sidebar = document.querySelector('[data-testid="lyrics-sidebar"]');
      const split = document.querySelector('[data-testid="lyrics-workspace-split"]');
      const editorRect = editor?.getBoundingClientRect();
      const sidebarRect = sidebar?.getBoundingClientRect();
      const splitRect = split?.getBoundingClientRect();
      return {
        editorWidth: editorRect?.width ?? 0,
        sidebarWidth: sidebarRect?.width ?? 0,
        sidebarBottom: sidebarRect?.bottom ?? 0,
        splitBottom: splitRect?.bottom ?? 0,
        mobileDrawer: sidebar?.getAttribute("data-mobile-drawer"),
        backdrop: Boolean(document.querySelector('[data-testid="lyrics-sidebar-backdrop"]')),
        horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.ok(Math.abs(drawerGeometry.editorWidth - editorWidthBefore) <= 1, `opening the drawer does not squeeze the lyric editor: ${JSON.stringify(drawerGeometry)}`);
    assert.equal(drawerGeometry.mobileDrawer, "true", "narrow sidebar identifies itself as an overlay drawer");
    assert.equal(drawerGeometry.backdrop, true, "narrow drawer includes a dismissible backdrop");
    assert.ok(Math.abs(drawerGeometry.sidebarBottom - drawerGeometry.splitBottom) <= 1, `drawer anchors to the workspace bottom: ${JSON.stringify(drawerGeometry)}`);
    assert.ok(drawerGeometry.sidebarWidth >= editorWidthBefore - 1, `drawer uses the workspace width without shrinking the editor: ${JSON.stringify(drawerGeometry)}`);
    assert.ok(drawerGeometry.horizontalOverflow <= 1, `760px drawer avoids horizontal ctx.page overflow: ${JSON.stringify(drawerGeometry)}`);
    assert.equal(await ctx.page.getByTestId("lyrics-sidebar").getAttribute("role"), "dialog", "narrow drawer exposes dialog semantics");
    assert.equal(await ctx.page.getByTestId("lyrics-sidebar").getAttribute("aria-modal"), "true", "narrow drawer identifies its modal focus boundary");
    if (ctx.runVisualDiagnostics) {
      await ctx.page.screenshot({ path: path.join(reportDirectory, "step-two-drawer-760x720.png"), fullPage: false });
    }

    await ctx.page.getByTestId("lyrics-sidebar-close-drawer").click();
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "hidden" });
    assert.equal(await ctx.page.getByTestId("lyrics-command-find").count(), 0, "narrow command bar does not expose low-value find/replace");
    for (const command of ["undo", "redo", "search", "ai"]) {
      await ctx.page.getByTestId(`lyrics-command-${command}`).waitFor({ state: "visible" });
    }
    for (const command of ["fetch"]) {
      await ctx.page.getByTestId(`lyrics-command-${command}`).waitFor({ state: "visible" });
    }
    await activateLyricsTool("paste");
    assert.equal(await ctx.page.getByTestId("lyrics-sidebar").isVisible(), true, "search reveals the invoked tool in the drawer");
    await ctx.page.getByTestId("lyrics-sidebar-close-drawer").click();
    await ctx.page.getByTestId("lyrics-command-sidebar-toggle").click();
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "visible" });
    await ctx.page.waitForFunction(
      () => document.activeElement?.getAttribute("data-testid") === "lyrics-sidebar-close-drawer",
      undefined,
      { timeout: 5_000 }
    );
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar-close-drawer").evaluate((node) => document.activeElement === node),
      true,
      "plain drawer disclosure focuses the close control"
    );
    await ctx.page.getByTestId("lyrics-sidebar-close-drawer").press("Shift+Tab");
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar").evaluate((node) => node.contains(document.activeElement)),
      true,
      "reverse Tab remains inside the modal drawer"
    );
    await ctx.page.keyboard.press("Tab");
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar-close-drawer").evaluate((node) => document.activeElement === node),
      true,
      "forward Tab wraps from the drawer's final control to its close control"
    );
    await ctx.page.getByTestId("lyrics-sidebar-tab-translation").click();
    await ctx.page.getByTestId("translation-toggle").waitFor({ state: "visible" });
    await ctx.page.getByTestId("ai-translate-button").click();
    await ctx.page.waitForFunction(
      () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "ai"
        && document.activeElement?.getAttribute("data-testid") === "lyrics-ai-ctx.page-back",
      undefined,
      { timeout: 5_000 }
    );
    const setupScrollBeforeRun = await ctx.page.getByTestId("ai-translate-setup-ctx.page").evaluate((node) => {
      const target = Math.min(96, Math.max(0, node.scrollHeight - node.clientHeight));
      node.scrollTop = target;
      return { target, actual: node.scrollTop };
    });
    assert.ok(
      setupScrollBeforeRun.target > 0 &&
        Math.abs(setupScrollBeforeRun.actual - setupScrollBeforeRun.target) <= 1,
      `the narrow AI setup ctx.page has an independently scrollable position: ${JSON.stringify(setupScrollBeforeRun)}`
    );
    await setNativeDialogDecision("accept", "覆盖现有译文？");
    await ctx.page.getByTestId("confirm-ai-translate").evaluate((node) => {
      if (!(node instanceof HTMLButtonElement)) throw new Error("AI confirm control is not a button");
      node.click();
    });
    await ctx.page.waitForFunction(
      () => document.querySelector('[data-testid="ai-translate-stage-viewport"]')?.getAttribute("data-ai-stage") === "run"
        && document.activeElement?.getAttribute("data-testid") === "lyrics-ai-run-ctx.page-back",
      undefined,
      { timeout: 5_000 }
    );
    await ctx.page.getByTestId("lyrics-sidebar-tab-translation").focus();
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar-tab-translation").evaluate((node) => document.activeElement === node),
      true,
      "the fixed Translation tab can hold focus while the runtime ctx.page is active"
    );
    await ctx.page.keyboard.press("Escape");
    await ctx.page.waitForFunction(
      () => document.querySelector('[data-testid="ai-translate-stage-viewport"]')?.getAttribute("data-ai-stage") === "setup"
        && document.activeElement?.getAttribute("data-testid") === "confirm-ai-translate",
      undefined,
      { timeout: 5_000 }
    );
    const setupScrollAfterRun = await ctx.page.getByTestId("ai-translate-setup-ctx.page").evaluate((node) => node.scrollTop);
    assert.ok(
      Math.abs(setupScrollAfterRun - setupScrollBeforeRun.target) <= 1,
      `returning from runtime restores the setup ctx.page scroll position: ${JSON.stringify({
        before: setupScrollBeforeRun,
        after: setupScrollAfterRun
      })}`
    );
    assert.equal(
      await ctx.page.getByTestId("lyrics-translation-ctx.page-viewport").getAttribute("data-sidebar-ctx.page"),
      "ai",
      "the first narrow Escape cancels runtime and returns to AI setup without leaving the AI route"
    );
    assert.equal(
      await ctx.page.getByTestId("lyrics-sidebar").isVisible(),
      true,
      "the first narrow Escape keeps the modal drawer open even when focus started on its fixed tabs"
    );
    await ctx.page.keyboard.press("Escape");
    await ctx.page.waitForFunction(
      () => document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-translation-ctx.page") === "home",
      undefined,
      { timeout: 5_000 }
    );
    const exitFocusTrap = await ctx.page.evaluate(() => {
      const exitingPage = document.querySelector('[data-testid="lyrics-translation-ai-ctx.page"][inert]');
      const lastHomeControl = document.querySelector('[data-testid="lyrics-swap-preview"]');
      if (!(exitingPage instanceof HTMLElement) || !(lastHomeControl instanceof HTMLElement)) {
        return null;
      }

      lastHomeControl.focus({ preventScroll: true });
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true
      });
      lastHomeControl.dispatchEvent(event);
      return {
        defaultPrevented: event.defaultPrevented,
        activeTestId: document.activeElement?.getAttribute("data-testid"),
        exitingPageInert: exitingPage.hasAttribute("inert")
      };
    });
    assert.deepEqual(
      exitFocusTrap,
      {
        defaultPrevented: true,
        activeTestId: "lyrics-sidebar-search",
        exitingPageInert: true
      },
      "the narrow focus trap ignores inert exit controls and wraps to the active Translation tab"
    );
    await waitForLayoutStable(ctx.page.getByTestId("lyrics-translation-home-ctx.page"));
    const focusAfterAiEscape = await ctx.page.evaluate(() => ({
      testId: document.activeElement?.getAttribute("data-testid"),
      tag: document.activeElement?.tagName,
      drawerOpen: !document.querySelector('[data-testid="lyrics-sidebar"]')?.hasAttribute("hidden"),
      homeActive: document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]')?.getAttribute("data-ctx.page-active"),
      reducedMotion: document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getAttribute("data-reduced-motion"),
      homeOffset: (() => {
        const viewportRect = document.querySelector('[data-testid="lyrics-translation-ctx.page-viewport"]')?.getBoundingClientRect();
        const homeRect = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]')?.getBoundingClientRect();
        return viewportRect && homeRect ? homeRect.left - viewportRect.left : null;
      })(),
      homeTransform: (() => {
        const home = document.querySelector('[data-testid="lyrics-translation-home-ctx.page"]');
        return home ? getComputedStyle(home).transform : null;
      })()
    }));
    assert.ok(
      focusAfterAiEscape.homeOffset !== null && Math.abs(focusAfterAiEscape.homeOffset) <= 1,
      `the second narrow Escape completes the Translation home entry before drawer dismissal: ${JSON.stringify(focusAfterAiEscape)}`
    );
    assert.equal(
      focusAfterAiEscape.testId,
      "ai-translate-button",
      `the second narrow Escape restores focus after returning home: ${JSON.stringify(focusAfterAiEscape)}`
    );
    assert.equal(await ctx.page.getByTestId("lyrics-sidebar").isVisible(), true, "the second narrow Escape returns to Translation home without closing the drawer");
    await ctx.page.keyboard.press("Escape");
    await ctx.page.getByTestId("lyrics-sidebar").waitFor({ state: "hidden" });
    await ctx.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "lyrics-command-sidebar-toggle");
    assert.equal(
      await ctx.page.getByTestId("lyrics-command-sidebar-toggle").evaluate((node) => document.activeElement === node),
      true,
      "the drawer close control restores focus to its disclosure"
    );

    await setWindowSize(610, 720);
    await waitForLayoutStable(ctx.page.getByTestId("lyrics-workspace"));
    const stacked = await ctx.page.getByTestId("lyrics-editor-columns").evaluate((columns) => {
      const editors = [...columns.querySelectorAll('textarea:not([data-lyrics-editor-measure="true"])')]
        .map((node) => node.getBoundingClientRect());
      return {
        count: editors.length,
        original: editors[0] ? { top: editors[0].top, bottom: editors[0].bottom, width: editors[0].width } : null,
        translation: editors[1] ? { top: editors[1].top, bottom: editors[1].bottom, width: editors[1].width } : null,
        horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.equal(stacked.count, 2, "narrow bilingual mode retains both editors");
    assert.ok(
      stacked.original && stacked.translation && stacked.translation.top >= stacked.original.bottom,
      `610px bilingual mode stacks editors instead of squeezing two columns: ${JSON.stringify(stacked)}`
    );
    assert.ok(stacked.horizontalOverflow <= 1, `610px bilingual editor avoids horizontal ctx.page overflow: ${JSON.stringify(stacked)}`);
    assert.equal(await originalLyrics.isVisible(), true, "narrow mode keeps the original editor usable");
    assert.equal(await translationLyrics.isVisible(), true, "narrow mode keeps the translation editor usable");
    if (ctx.runVisualDiagnostics) {
      await ctx.page.screenshot({ path: path.join(reportDirectory, "step-two-stacked-610x720.png"), fullPage: false });
    }
  } finally {
    await ctx.electronApp.evaluate(({ BrowserWindow }, minimum) => {
      BrowserWindow.getAllWindows()[0].setMinimumSize(...minimum);
    }, previousMinimumSize);
    await setWindowSize(1000, 700);
  }
}

