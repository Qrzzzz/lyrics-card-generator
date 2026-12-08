import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { selectChoiceValue } from "./choice-test-helpers.mjs";
import { prepareEditorLanguage, waitForEditorPreferences } from "./editor-language-test-helpers.mjs";
import { closeElectronApplication } from "./electron-test-lifecycle.mjs";

export { closeElectronApplication, prepareEditorLanguage, selectChoiceValue, waitForEditorPreferences };

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveDesktopExecutable(root = REPO_ROOT) {
  return process.env.LYRICS_CARD_TEST_EXECUTABLE?.trim()
    ? path.resolve(process.env.LYRICS_CARD_TEST_EXECUTABLE)
    : path.join(root, "release", "win-unpacked", "Lyrics Card Generator.exe");
}

export async function installNativeDialogStub(electronApp) {
  await electronApp.evaluate(({ dialog }) => {
    globalThis.__lyricsCardNativeDialogTest = { defaultDecision: "dismiss", nextDecision: null, calls: [] };
    dialog.showMessageBox = async (_browserWindow, options) => {
      const state = globalThis.__lyricsCardNativeDialogTest;
      const pendingDecision = state.nextDecision;
      const matchesExpectedDialog = pendingDecision && (
        !pendingDecision.expectedMessage || pendingDecision.expectedMessage === options.message
      );
      const decision = matchesExpectedDialog ? pendingDecision.decision : state.defaultDecision;
      if (matchesExpectedDialog) state.nextDecision = null;
      state.calls.push({
        type: options.type,
        title: options.title,
        message: options.message,
        detail: options.detail,
        buttons: options.buttons,
        defaultId: options.defaultId,
        cancelId: options.cancelId,
        noLink: options.noLink,
        testDecision: decision,
        matchedExpectedDialog: Boolean(matchesExpectedDialog),
        pendingExpectedMessage: pendingDecision?.expectedMessage ?? null
      });
      return {
        response: decision === "accept" ? 0 : (options.cancelId ?? 0),
        checkboxChecked: false
      };
    };
  });
}

export async function setDesktopWindowContentSize(electronApp, page, width, height) {
  await electronApp.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.unmaximize();
    win.setContentSize(size.width, size.height, false);
  }, { width, height });
  await page.waitForFunction(
    ({ w, h }) => Math.abs(innerWidth - w) <= 2 && Math.abs(innerHeight - h) <= 2,
    { w: width, h: height }
  );
}

export async function switchDesktopTheme(page, theme) {
  await page.getByTestId("settings-tab-appearance").click();
  await selectChoiceValue(page, theme, page.locator('[data-settings-panel="appearance"]:not([hidden])'));
  await page.waitForFunction(
    (expected) => document.querySelector(".app-shell")?.getAttribute("data-ui-theme") === expected,
    theme
  );
}

export async function withDesktopSession(options, fn) {
  const {
    prefix = "lyrics-card-desktop-",
    label = prefix.replace(/-+$/, ""),
    reportDir,
    env: extraEnv = {},
    sourceUrl = "",
    timeout = 60_000,
    locale,
    waitPreferences = false,
    reducedMotion = false,
    nativeDialogStub = false,
    beforeLaunch,
    exitOnClose = false,
    captureConsoleErrors = false
  } = options ?? {};

  const profile = await mkdtemp(path.join(tmpdir(), prefix));
  const reportDirectory = reportDir ? path.resolve(REPO_ROOT, reportDir) : null;
  if (reportDirectory) await mkdir(reportDirectory, { recursive: true });
  if (beforeLaunch) await beforeLaunch({ profile, reportDirectory });

  const executablePath = resolveDesktopExecutable();
  const rendererErrors = [];
  const rendererDialogs = [];
  let app;
  let page;

  async function launch(launchOverrides = {}) {
    const mergedEnv = {
      ...process.env,
      LYRICS_CARD_TEST_USER_DATA: profile,
      ...(sourceUrl ? { ELECTRON_DEV_SERVER_URL: sourceUrl } : {}),
      ...extraEnv,
      ...(launchOverrides.env ?? {})
    };
    delete mergedEnv.ELECTRON_RUN_AS_NODE;

    const launchArgs = sourceUrl
      ? { args: [REPO_ROOT], env: mergedEnv, timeout }
      : { executablePath, env: mergedEnv, timeout };
    app = await electron.launch(launchArgs);
    if (nativeDialogStub) await installNativeDialogStub(app);
    page = await app.firstWindow({ timeout });
    page.on("pageerror", (error) => rendererErrors.push(error.stack || error.message));
    if (captureConsoleErrors) {
      page.on("console", (message) => {
        if (message.type() === "error") rendererErrors.push(message.text());
      });
    }
    if (nativeDialogStub) {
      page.on("dialog", async (dialog) => {
        rendererDialogs.push({ type: dialog.type(), message: dialog.message() });
        await dialog.dismiss();
      });
    }
    if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
    if (locale) await prepareEditorLanguage(page, locale);
    else if (waitPreferences) await waitForEditorPreferences(page);
    return { app, page };
  }

  async function close(closeLabel = label) {
    if (exitOnClose && app) {
      await app.evaluate(({ app: nativeApp }) => nativeApp.exit(0)).catch(() => {});
    }
    await closeElectronApplication(app, { label: closeLabel });
    app = undefined;
    page = undefined;
  }

  async function relaunch(relaunchLabel = `${label}-before-restart`, launchOverrides = {}) {
    await close(relaunchLabel);
    return await launch(launchOverrides);
  }

  try {
    await launch();
    const session = {
      get app() { return app; },
      get page() { return page; },
      profile,
      executablePath,
      reportDirectory,
      rendererErrors,
      rendererDialogs,
      relaunch,
      close,
      writeReportJson: async (name, data) => {
        if (!reportDirectory) throw new Error("reportDir was not configured for this desktop session");
        await writeFile(path.join(reportDirectory, name), JSON.stringify(data, null, 2) + "\n");
      }
    };
    return await fn(session);
  } finally {
    await close(label);
    assert.equal(
      path.dirname(path.resolve(profile)).toLowerCase(),
      path.resolve(tmpdir()).toLowerCase(),
      "cleanup stays inside the temporary profile directory"
    );
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch(() => {});
  }
}
