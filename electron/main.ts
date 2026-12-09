const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, safeStorage, screen, shell } = require("electron");
const { fitWindowBounds, initialWindowGeometry, windowMinimumSize, watchWindowWorkArea } = require("./window-geometry");
const { createImageDownloadMonitor } = require("./image-download-monitor");
const { createHistoryReplayGateway } = require("./history-replay");
const { createAIService } = require("./ai-service");
const { createRequire } = require("node:module");
const { createAppUpdater } = require("./app-updater");
const { resolveUpdateReleaseUrl } = require("./update-release-url");
const updateCopy = require("./update-copy.json");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { createWindowsFontDirectoryService } = require("./font-directory-service");
const { normalizeStoredPreferences } = require("./user-preferences");
const { createAppPreferencesService } = require("./app-preferences-service");
const { assertTrustedIpcEvent } = require("./ipc-security");
const { createImportFileCapabilityRegistry } = require("./import-file-capabilities");
const { registerDesktopIpc: registerDesktopIpcHandlers } = require("./ipc/register-desktop-ipc");
const {
  ImportHistoryFileStreamRegistry,
  ImportHistoryStore,
  normalizeImportHistoryLimit,
  readValidatedImportFile,
  validateImportFileDescriptor
} = require("./import-history");
const { resolveLocalAppUrl } = require("./local-app-url");
const {
  LOOPBACK_HOST,
  findAvailableLoopbackPort,
  getOriginStatePath,
  isPortUnavailableError,
  selectLoopbackPort,
  writeCachedLoopbackPort
} = require("./local-server-origin");
const { createManualSaveIpcHandlers } = require("./manual-save-ipc");
const {
  STARTUP_SECRET_ENV,
  createPackagedServerStartupSecret,
  isChildProcessAlive,
  waitForPackagedServerReady
} = require("./packaged-server-readiness");
const { acquireSingleInstanceOwnership } = require("./single-instance-ownership");
const { createClipboardImageWriter } = require("./clipboard-image");
const { createSupportAddressCopier } = require("./support-addresses");
const { createStartupTrace } = require("./startup-trace");
const { prepareDesktopStartup } = require("./startup-orchestration");
const { isAllowedLocalNavigation, parseAllowedExternalUrl } = require("./url-policy");

const HOST = LOOPBACK_HOST;
const APP_CANONICAL_ORIGIN_ENV = "LYRICS_CARD_APP_ORIGIN";
const APP_TRUST_PROXY_ENV = "LYRICS_CARD_TRUST_PROXY";
const APP_ID = "com.lyriccard.generator";
const START_TIMEOUT_MS = 45000;
const WINDOW_BACKGROUND_COLOR = "#20242D";
const startupTrace = createStartupTrace();
startupTrace.mark("module-loaded");

if (process.env.LYRICS_CARD_TEST_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.LYRICS_CARD_TEST_USER_DATA));
}

let mainWindow = null;
let imageDownloadMonitor = null;
let nextServerProcess = null;
let localAppUrl = null;
let appBooting = false;
let normalWindowBounds = null;
let windowMaximized = false;
let windowRestoring = false;
let lastEmittedWindowState = null;
let aiService = null;
let importHistoryMutationQueue = Promise.resolve();
// Window closure is a renderer-confirmed handshake so pending persistence can drain first.
let allowWindowClose = false;
let desktopUpdater = null;
// Renderer-supplied paths become sender-bound, expiring, one-use capabilities before later mutations.
const importFileCapabilities = createImportFileCapabilityRegistry({ ttlMs: 30 * 60 * 1000 });
const importHistoryOperations = new Set();
let importHistoryFileStreams = null;
let importHistoryStore = null;
let editorDraftAssets = null;
let historyReplayGateway = null;
let systemFontDirectoryService = null;
// Ownership is decided before IPC registration, service startup, or BrowserWindow creation.
const singleInstanceOwnership = acquireSingleInstanceOwnership({
  app,
  getMainWindow: () => mainWindow,
  isWindowClosing: () => allowWindowClose
});
startupTrace.mark("single-instance-ownership", { hasLock: singleInstanceOwnership.hasLock });


function waitForDevelopmentServer(url, timeoutMs = START_TIMEOUT_MS) {
  const startedAt = Date.now();

  return new Promise<void>((resolve, reject) => {
    const check = () => {
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 400) {
          resolve();
          return;
        }

        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Timed out waiting for local development service at ${url}`));
          return;
        }
        setTimeout(check, 300);
      });

      request.on("error", () => {
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Timed out waiting for local Next service at ${url}`));
          return;
        }

        setTimeout(check, 300);
      });

      request.setTimeout(3000, () => {
        request.destroy();
      });
    };

    check();
  });
}

function getPackagedServerDirectory() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "server");
  }

  return path.join(app.getAppPath(), "dist-desktop", "server");
}

function getAppIconPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "icon.ico");
  }

  return path.join(app.getAppPath(), "build", "icon.ico");
}

async function startPackagedNextServer(onProcessLaunchStarted = () => undefined) {
  startupTrace.mark("next-port-selection-start");
  const userDataPath = app.getPath("userData");
  const originStatePath = getOriginStatePath(userDataPath);
  const selection = await selectLoopbackPort({
    stateFilePath: originStatePath,
    profileSeed: userDataPath
  });
  startupTrace.mark("next-port-selected", { port: selection.port, source: selection.source });

  try {
    return await startAndCachePackagedNextServer(
      selection.port,
      selection.source,
      originStatePath,
      onProcessLaunchStarted
    );
  } catch (error) {
    if (!isPortUnavailableError(error)) throw error;
    // The availability probe is advisory. If another process wins the bind race,
    // authenticated readiness still fails closed before an ephemeral fallback is tried.
    const fallbackPort = await findAvailableLoopbackPort({ host: HOST, port: 0 });
    startupTrace.mark("next-port-race-fallback", { port: fallbackPort });
    return startAndCachePackagedNextServer(
      fallbackPort,
      "race-fallback",
      originStatePath,
      onProcessLaunchStarted
    );
  }
}

async function startAndCachePackagedNextServer(port, source, originStatePath, onProcessLaunchStarted) {
  const url = await startPackagedNextServerOnPort(port, source, onProcessLaunchStarted);
  // Persist only the non-sensitive port, and only after this launch's HMAC proof succeeds.
  // The atomic metadata write is not a renderer-readiness prerequisite.
  void writeCachedLoopbackPort(originStatePath, port)
    .then(() => startupTrace.mark("next-port-cached", { port }))
    .catch((error) => {
      console.error("[next] unable to persist the cache origin", error instanceof Error ? error.message : String(error));
      startupTrace.mark("next-port-cache-failed", { port });
    });
  return url;
}

async function startPackagedNextServerOnPort(port, source, onProcessLaunchStarted) {
  const serverDirectory = getPackagedServerDirectory();
  const serverEntry = path.join(serverDirectory, "server.js");
  const serverLauncher = path.join(serverDirectory, "desktop-server-launcher.cjs");
  const standaloneNodeModules = path.join(serverDirectory, "_node_modules");
  const url = `http://${HOST}:${port}`;
  const startupSecret = createPackagedServerStartupSecret();
  let startupOutput = "";
  startupTrace.mark("next-process-spawn-start", { port, source });

  // The per-launch secret is inherited only by this child and authenticates readiness on the released port.
  const spawnedServer = spawn(process.execPath, [serverLauncher, serverEntry], {
    cwd: serverDirectory,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      HOSTNAME: HOST,
      NODE_PATH: process.env.NODE_PATH
        ? `${standaloneNodeModules}${path.delimiter}${process.env.NODE_PATH}`
        : standaloneNodeModules,
      NODE_ENV: "production",
      PORT: String(port),
      [APP_CANONICAL_ORIGIN_ENV]: url,
      [APP_TRUST_PROXY_ENV]: "0",
      [STARTUP_SECRET_ENV]: startupSecret
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true
  });

  nextServerProcess = spawnedServer;
  onProcessLaunchStarted();
  spawnedServer.once("spawn", () => startupTrace.mark("next-process-spawned", { pid: spawnedServer.pid, port }));

  spawnedServer.stdout?.on("data", (chunk) => {
    const text = chunk.toString();
    startupOutput = `${startupOutput}${text}`.slice(-12_000);
    console.log(`[next] ${text.trimEnd()}`);
  });

  spawnedServer.stderr?.on("data", (chunk) => {
    const text = chunk.toString();
    startupOutput = `${startupOutput}${text}`.slice(-12_000);
    console.error(`[next] ${text.trimEnd()}`);
  });

  spawnedServer.once("exit", (code, signal) => handleNextServerExit(spawnedServer, code, signal));

  try {
    await waitForPackagedServerReady({
      url,
      child: spawnedServer,
      startupSecret,
      timeoutMs: START_TIMEOUT_MS
    });
    startupTrace.mark("next-authenticated-ready", { pid: spawnedServer.pid, port });
    if (nextServerProcess !== spawnedServer || !isChildProcessAlive(spawnedServer)) {
      throw new Error("Bundled Next service exited before the renderer could be trusted.");
    }
    return url;
  } catch (error) {
    await waitForChildExitBriefly(spawnedServer);
    if (/\bEADDRINUSE\b/.test(startupOutput) && error && typeof error === "object") {
      error.code = "EADDRINUSE";
    }
    if (nextServerProcess === spawnedServer) await stopNextServer();
    throw error;
  }
}

async function waitForChildExitBriefly(child, timeoutMs = 300) {
  if (!isChildProcessAlive(child)) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once("exit", finish);
  });
}

function createWindow(targetUrl = localAppUrl) {
  startupTrace.mark("window-create-start");
  allowWindowClose = false;
  // Keep renderer privileges behind the preload bridge; the window remains hidden until its first safe paint.
  mainWindow = new BrowserWindow({
    title: "Lyrics Card Generator",
    ...initialWindowGeometry(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea),
    show: false,
    frame: false,
    roundedCorners: true,
    thickFrame: true,
    backgroundColor: WINDOW_BACKGROUND_COLOR,
    transparent: false,
    icon: getAppIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js")
    }
  });
  const createdWindow = mainWindow;
  imageDownloadMonitor = createImageDownloadMonitor(createdWindow);
  watchWindowWorkArea(createdWindow, screen);
  const createdRendererId = createdWindow.webContents.id;
  startupTrace.mark("window-created");
  normalWindowBounds = mainWindow.getBounds();
  windowMaximized = false;
  lastEmittedWindowState = null;

  const rememberNormalBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (windowRestoring) return;
    if (windowMaximized) return;
    if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    normalWindowBounds = mainWindow.getBounds();
    windowMaximized = false;
  };

  const rememberAndMaybeEmitWindowState = () => {
    rememberNormalBounds();
    emitWindowState();
  };

  mainWindow.on("move", rememberAndMaybeEmitWindowState);
  mainWindow.on("resize", rememberAndMaybeEmitWindowState);
  mainWindow.on("maximize", () => {
    windowMaximized = true;
    emitWindowState();
  });
  mainWindow.on("unmaximize", () => {
    windowMaximized = false;
    emitWindowState();
  });
  mainWindow.on("restore", () => {
    windowMaximized = mainWindow?.isMaximized() ?? false;
    emitWindowState();
  });
  mainWindow.on("enter-full-screen", emitWindowState);
  mainWindow.on("leave-full-screen", emitWindowState);

  void readAppPreferences()
    .then((preferences) => {
      applyWindowMaterial(resolveEffectiveUiThemeId(preferences?.userSettings));
    })
    .catch(() => {
      applyWindowMaterial(undefined);
    });

  mainWindow.once("ready-to-show", () => {
    // Ignore readiness from a window that was replaced or destroyed during asynchronous startup.
    if (mainWindow !== createdWindow || createdWindow.isDestroyed()) return;
    createdWindow.show();
    startupTrace.mark("window-visible");
    singleInstanceOwnership.markWindowReady(createdWindow);
  });
  mainWindow.webContents.once("dom-ready", () => startupTrace.mark("renderer-dom-ready"));
  mainWindow.webContents.once("did-finish-load", () => startupTrace.mark("renderer-load-finished"));
  const desktopSession = mainWindow.webContents.session;
  // The desktop renderer does not require browser permission grants or device access.
  desktopSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  desktopSession.setPermissionCheckHandler(() => false);
  if (typeof desktopSession.setDevicePermissionHandler === "function") {
    desktopSession.setDevicePermissionHandler(() => false);
  }

  mainWindow.on("close", (event) => {
    if (allowWindowClose) return;
    // Give the renderer a chance to persist its latest document and acknowledge close explicitly.
    event.preventDefault();
    requestRendererClose();
  });
  mainWindow.on("closed", () => {
    singleInstanceOwnership.markWindowClosed(createdWindow);
    importFileCapabilities.clear();
    void importHistoryFileStreams.releaseSender(createdRendererId);
    if (mainWindow === createdWindow) mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Same-origin app navigation stays internal; only allowlisted HTTPS destinations leave the app.
    if (isAllowedLocalNavigation(url, localAppUrl)) {
      return { action: "allow" };
    }
    const external = parseAllowedExternalUrl(url);
    if (external) void shell.openExternal(external.toString());
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAllowedLocalNavigation(url, localAppUrl)) {
      return;
    }

    event.preventDefault();
    const external = parseAllowedExternalUrl(url);
    if (external) void shell.openExternal(external.toString());
  });

  if (targetUrl) loadMainWindow(createdWindow, targetUrl);
  return createdWindow;
}

function loadMainWindow(window, targetUrl) {
  if (!window || window.isDestroyed() || window !== mainWindow) {
    throw new Error("The startup window is unavailable before renderer navigation.");
  }
  startupTrace.mark("window-load-url");
  void window.loadURL(targetUrl);
}

function getWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { maximized: false };
  }

  return { maximized: windowMaximized || mainWindow.isMaximized() };
}

function emitWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  const nextState = getWindowState();
  if (lastEmittedWindowState?.maximized === nextState.maximized) {
    return;
  }

  lastEmittedWindowState = nextState;
  mainWindow.webContents.send("lyrics-card:window-state-changed", nextState);
}

function isAcrylicTheme(theme) {
  return theme === "dark-acrylic" || theme === "light-acrylic";
}

function resolveEffectiveUiThemeId(settings) {
  if (!settings || typeof settings !== "object") {
    return undefined;
  }

  let mode = "album-dynamic";
  if (settings.uiThemeMode === "system") {
    mode = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  } else if (settings.uiThemeMode === "dark" || settings.uiThemeMode === "light" || settings.uiThemeMode === "album-dynamic") {
    mode = settings.uiThemeMode;
  } else if (settings.uiTheme === "dark" || settings.uiTheme === "dark-acrylic" || settings.uiTheme === "dark-pink") {
    mode = "dark";
  } else if (settings.uiTheme === "light" || settings.uiTheme === "light-acrylic" || settings.uiTheme === "light-blue") {
    mode = "light";
  }

  if (mode === "album-dynamic") {
    return "album-dynamic";
  }

  const acrylic = typeof settings.uiAcrylicEnabled === "boolean"
    ? settings.uiAcrylicEnabled
    : isAcrylicTheme(settings.uiTheme);

  if (mode === "dark" && acrylic) return "dark-acrylic";
  if (mode === "light" && acrylic) return "light-acrylic";
  return mode;
}

function applyWindowMaterial(theme) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, applied: "none", reason: "window-unavailable" };
  }

  const acrylic = isAcrylicTheme(theme);
  const backgroundColor = acrylic ? "#00000000" : WINDOW_BACKGROUND_COLOR;

  try {
    if (process.platform === "win32" && typeof mainWindow.setBackgroundMaterial === "function") {
      mainWindow.setBackgroundMaterial(acrylic ? "acrylic" : "none");
      mainWindow.setBackgroundColor(backgroundColor);
      return { ok: true, applied: acrylic ? "acrylic" : "none", reason: "" };
    }

    mainWindow.setBackgroundColor(backgroundColor);
    return { ok: false, applied: "transparent-fallback", reason: "unsupported-platform-or-api" };
  } catch (error) {
    mainWindow.setBackgroundColor(backgroundColor);
    return {
      ok: false,
      applied: "transparent-fallback",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

function stopNextServer() {
  if (!nextServerProcess) {
    return Promise.resolve();
  }

  const serverProcess = nextServerProcess;
  // Clear ownership before termination so the child's exit callback is treated as intentional shutdown.
  nextServerProcess = null;
  return terminateNextServerProcess(serverProcess);
}

async function terminateNextServerProcess(serverProcess) {
  if (!isChildProcessAlive(serverProcess)) {
    return;
  }

  const pid = serverProcess.pid;

  if (!pid) {
    return;
  }

  if (serverProcess.connected) {
    try {
      serverProcess.send({ type: "lyrics-card:shutdown-server" }, () => undefined);
    } catch {
      // The IPC channel may close between the connected check and send.
    }
    await waitForChildExitBriefly(serverProcess, 1_000);
    if (!isChildProcessAlive(serverProcess)) return;
  }

  if (process.platform === "win32") {
    return new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 5_000);
      killer.once("error", finish);
      killer.once("exit", finish);
    });
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process may have already exited.
  }
}

function disposeSystemFontDirectoryService() {
  systemFontDirectoryService?.dispose();
  systemFontDirectoryService = null;
}

function handleNextServerExit(serverProcess, code, signal) {
  // Ignore stale or deliberately stopped children; only the active service owns renderer viability.
  if (nextServerProcess !== serverProcess) return;
  console.error(`[next] exited code=${code} signal=${signal}`);
  nextServerProcess = null;
  // During startup the readiness promise owns failure and optional safe fallback.
  if (!localAppUrl) return;

  localAppUrl = null;
  allowWindowClose = true;
  singleInstanceOwnership.markQuitting();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
  app.quit();
}

async function boot() {
  startupTrace.mark("app-ready-boot-start");
  appBooting = true;
  let serverLaunchStarted = false;
  let resolveServerLaunchStarted;
  const serverLaunchStartedPromise = new Promise((resolve) => {
    resolveServerLaunchStarted = resolve;
  });
  const markServerLaunchStarted = () => {
    if (serverLaunchStarted) return;
    serverLaunchStarted = true;
    resolveServerLaunchStarted();
  };
  try {
    const { resolvedAppUrl, window: startupWindow } = await prepareDesktopStartup({
      initializeHistory: async () => {
        startupTrace.mark("history-initialize-start");
        await importHistoryStore.initialize().catch((error) => {
          console.error("[import-history] unable to initialize history", error instanceof Error ? error.message : "unknown error");
        });
        startupTrace.mark("history-initialize-end");
      },
      resolveAppUrl: () => resolveLocalAppUrl({
        isPackaged: app.isPackaged,
        devServerUrl: process.env.ELECTRON_DEV_SERVER_URL,
        startLocalServer: () => startPackagedNextServer(markServerLaunchStarted).finally(markServerLaunchStarted)
      }),
      waitForDevelopmentServer,
      waitForBackgroundStart: () => (app.isPackaged ? serverLaunchStartedPromise : Promise.resolve()),
      createHiddenWindow: () => createWindow(null)
    });
    // Authenticated readiness is valid only while the same owned child remains alive.
    if (!resolvedAppUrl.waitForReady && !isChildProcessAlive(nextServerProcess)) {
      throw new Error("Bundled Next service exited before the renderer could be trusted.");
    }
    localAppUrl = resolvedAppUrl.url;
    loadMainWindow(startupWindow, localAppUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    startupTrace.mark("boot-failed");
    localAppUrl = null;
    allowWindowClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    await stopNextServer();
    dialog.showErrorBox("Lyrics Card Generator", `Unable to start the local desktop service.\n\n${message}`);
    singleInstanceOwnership.markQuitting();
    app.quit();
  } finally {
    appBooting = false;
  }
}

function initializePrimaryInstance() {
  startupTrace.mark("primary-initialize-start");
  aiService = createAIService({ filePath: getAISettingsPath(), safeStorage });
  importHistoryFileStreams = new ImportHistoryFileStreamRegistry();
  const { EditorDraftAssets } = require("./editor-draft");
  editorDraftAssets = new EditorDraftAssets(path.join(app.getPath("userData"), "app-data", "draft-covers"));
  importHistoryStore = new ImportHistoryStore({
    filePath: path.join(app.getPath("userData"), "app-data", "import-history.json"),
    draftAssets: editorDraftAssets
  });
  historyReplayGateway = createHistoryReplayGateway({ draftAssets: editorDraftAssets, fileStreams: importHistoryFileStreams });
  setInterval(() => { void importHistoryStore.collectDraftAssets(); }, 60 * 60 * 1000).unref();
  systemFontDirectoryService = createWindowsFontDirectoryService({
    onError: (error) => console.error("[fonts] unable to list Windows fonts", error)
  });
  app.commandLine.appendSwitch(
    "enable-features",
    "OverlayScrollbar,OverlayScrollbarFlashAfterAnyScrollUpdate,OverlayScrollbarFlashWhenMouseEnter"
  );
  app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(null);
  const updateRequire = app.isPackaged
    ? createRequire(path.join(process.resourcesPath, "updater", "package.json"))
    : require;
  desktopUpdater = createAppUpdater({
    currentVersion: app.getVersion(),
    supported: app.isPackaged && process.platform === "win32" && process.arch === "x64",
    resolveReleaseUrl: (url) => resolveUpdateReleaseUrl(net, url),
    createUpdater: () => new (updateRequire("electron-updater").NsisUpdater)(),
    createCancellationToken: () => new (updateRequire("builder-util-runtime").CancellationToken)(),
    confirm: async (version) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const preferences = await readAppPreferences();
      const copy = updateCopy[preferences?.locale] ?? updateCopy.en;
      const response = await dialog.showMessageBox(mainWindow, {
        type: "question", title: copy.title, message: copy.message.replace("{version}", version),
        detail: copy.detail, buttons: [copy.confirm, copy.cancel], defaultId: 1, cancelId: 1, noLink: true
      });
      return response.response === 0;
    },
    emit: (state) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send("lyrics-card:update-state-changed", state);
      }
    },
    requestClose: requestRendererClose
  });
  registerDesktopIpc();
  startupTrace.mark("primary-initialize-end");
  app.whenReady().then(boot);

  app.on("before-quit", (event) => {
    if (appBooting && mainWindow && !mainWindow.isDestroyed()) {
      // No renderer has been trusted yet, so the normal persistence handshake is unavailable.
      allowWindowClose = true;
      mainWindow.destroy();
    } else if (mainWindow && !mainWindow.isDestroyed() && !allowWindowClose) {
      // Route operating-system quit through the same renderer persistence handshake as the close button.
      event.preventDefault();
      requestRendererClose();
      return;
    }
    singleInstanceOwnership.markQuitting();
    disposeSystemFontDirectoryService();
    void stopNextServer();
  });

  app.on("will-quit", disposeSystemFontDirectoryService);
  app.on("will-quit", () => {
    void importHistoryFileStreams.closeAll();
  });

  app.on("window-all-closed", () => {
    void stopNextServer();
    if (process.platform !== "darwin") {
      singleInstanceOwnership.markQuitting();
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && localAppUrl) {
      createWindow();
    }
  });
}

if (singleInstanceOwnership.hasLock) {
  initializePrimaryInstance();
}

function registerDesktopIpc() {
  registerDesktopIpcHandlers({
    ipcMain,
    assertTrustedIpcEvent,
    getMainWindow: () => mainWindow,
    getLocalAppUrl: () => localAppUrl,
    desktopUpdater,
    applyWindowMaterial,
    getWindowMaximized: () => windowMaximized,
    setWindowMaximized: (value) => { windowMaximized = value; },
    getNormalWindowBounds: () => normalWindowBounds,
    setNormalWindowBounds: (value) => { normalWindowBounds = value; },
    setWindowRestoring: (value) => { windowRestoring = value; },
    screen,
    windowMinimumSize,
    fitWindowBounds,
    emitWindowState,
    getWindowState,
    requestRendererClose,
    getAppPreferencesService: () => appPreferencesService,
    aiService,
    flushImportHistoryOperations,
    setAllowWindowClose: (value) => { allowWindowClose = value; },
    dialog,
    normalizeNativeDialogInput,
    app,
    process,
    readAppPreferences: () => appPreferencesService.read(),
    normalizeStoredPreferences,
    normalizeImportHistoryLimit,
    importHistoryStore,
    trackImportHistoryMutation,
    enqueueAppPreferencesWrite: (preferences) => enqueueAppPreferencesWrite(preferences),
    getSystemFontDirectoryService: () => systemFontDirectoryService,
    shell,
    parseAllowedExternalUrl,
    createClipboardImageWriter,
    nativeImage,
    clipboard,
    getImageDownloadMonitor: () => imageDownloadMonitor,
    createSupportAddressCopier,
    fs,
    path,
    importFileCapabilities,
    validateImportFileDescriptor,
    readValidatedImportFile,
    getImportHistoryFileStreams: () => importHistoryFileStreams,
    getEditorDraftAssets: () => editorDraftAssets,
    createImportHistoryReplayPayload: (...args) => createImportHistoryReplayPayload(...args),
    waitForImportHistoryMutationQueue: () => importHistoryMutationQueue,
    readImportHistoryLimit,
    importHistoryErrorCode,
    createManualSaveIpcHandlers
  });
}

function trackImportHistoryMutation(operation) {
  // Preference reads occur inside this chain, preserving order across create, update, clear, trim, and remove.
  const pending = importHistoryMutationQueue.then(operation, operation);
  importHistoryMutationQueue = pending.then(() => undefined, () => undefined);
  return trackImportHistoryPromise(pending);
}

function trackImportHistoryPromise(pending) {
  importHistoryOperations.add(pending);
  void pending
    .finally(() => importHistoryOperations.delete(pending))
    .catch(() => undefined);
  return pending;
}

async function flushImportHistoryOperations() {
  // Loop because a settling operation may expose additional tracked work before shutdown completes.
  while (importHistoryOperations.size > 0) {
    await Promise.allSettled([...importHistoryOperations]);
  }
  await importHistoryMutationQueue;
  await importHistoryStore.flush();
}

const IMPORT_HISTORY_DOMAIN_ERROR_CODES = new Set([
  "invalid_transfer", "transfer_too_large", "missing_lyrics", "no_remote_history",
  "corrupt_backup_failed",
  "history_confirmation_stale",
  "history_migration_failed",
  "history_storage_limit",
  "invalid_file",
  "invalid_kind",
  "invalid_record",
  "invalid_snapshot",
  "not_found"
]);

function importHistoryErrorCode(error) {
  return IMPORT_HISTORY_DOMAIN_ERROR_CODES.has(error?.code)
    ? error.code
    : "history_write_failed";
}

async function readImportHistoryLimit() {
  const preferences = await readAppPreferences();
  return normalizeImportHistoryLimit(preferences?.userSettings?.importHistoryLimit);
}

const createImportHistoryReplayPayload = (...args) => historyReplayGateway.createPayload(...args);

function getAISettingsPath() {
  return path.join(app.getPath("userData"), "ai-settings.json");
}

function getAppPreferencesPath() {
  return path.join(app.getPath("userData"), "app-preferences.json");
}

function requestRendererClose() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return false;
  mainWindow.webContents.send("lyrics-card:window-close-requested");
  return true;
}

const NATIVE_DIALOG_TYPES = new Set(["info", "warning", "error", "question"]);

function normalizeNativeDialogInput(input) {
  if (!input || typeof input !== "object" || !NATIVE_DIALOG_TYPES.has(input.type)) return null;
  if (!isNativeDialogText(input.title, 160) || !isNativeDialogText(input.message, 320)) return null;
  if (!isNativeDialogText(input.detail, 2_048, true) || !isNativeDialogText(input.primaryLabel, 80)) return null;
  if (input.cancelLabel !== undefined && !isNativeDialogText(input.cancelLabel, 80)) return null;
  return input;
}

function isNativeDialogText(value, maximumLength, allowEmpty = false) {
  return typeof value === "string" &&
    value.length <= maximumLength &&
    (allowEmpty || value.trim().length > 0);
}

const appPreferencesService = createAppPreferencesService({ getTargetPath: getAppPreferencesPath });
const enqueueAppPreferencesWrite = (preferences) => appPreferencesService.write(preferences);
const readAppPreferences = () => appPreferencesService.read();
