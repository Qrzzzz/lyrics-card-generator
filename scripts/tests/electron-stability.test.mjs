import test from "node:test";
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath, fileURLToPath } from "node:url";
import __path from "node:path";
import path from "node:path";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

test("electron-single-instance", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { execFileSync } = require("node:child_process");
  const { EventEmitter } = require("node:events");
  const Module = require("node:module");
  const path = require("node:path");
  const { acquireSingleInstanceOwnership } = require("../../dist-electron/electron/single-instance-ownership");

  const MAIN_GATE_FIXTURE = "--main-gate-fixture";

  // Fake windows make every restore/show/focus transition observable without a
  // graphical session; the separate main-gate fixture covers entry-point ordering.
  function testSecondaryQuitsWithoutOwnership() {
    const app = new FakeApp(false);
    const controller = acquireSingleInstanceOwnership({
      app,
      getMainWindow: () => null
    });

    assert.equal(controller.hasLock, false);
    assert.equal(app.requestCount, 1, "the process requests ownership exactly once");
    assert.equal(app.quitCount, 1, "a process without ownership exits immediately");
    assert.equal(app.listenerCount("second-instance"), 0, "a secondary never registers primary lifecycle handlers");
  }

  function testPendingFocusWaitsForThePrimaryWindow() {
    const app = new FakeApp(true);
    let currentWindow = null;
    const controller = acquireSingleInstanceOwnership({
      app,
      getMainWindow: () => currentWindow
    });

    app.emit("second-instance", {}, [], process.cwd(), {});
    const window = new FakeWindow({ visible: false });
    currentWindow = window;

    assert.equal(controller.markWindowReady(window), true, "a pre-window second launch is fulfilled once the window is ready");
    assert.deepEqual(window.calls, { restore: 0, show: 1, focus: 1 });
  }

  function testReadyWindowFocusesWithoutChangingItsState() {
    const app = new FakeApp(true);
    const window = new FakeWindow();
    const controller = acquireSingleInstanceOwnership({ app, getMainWindow: () => window });

    assert.equal(controller.markWindowReady(window), false, "normal first-instance startup does not manufacture a focus request");
    app.emit("second-instance", {}, [], process.cwd(), {});

    assert.deepEqual(window.calls, { restore: 0, show: 0, focus: 1 });
  }

  function testMinimizedWindowRestoresAndFocuses() {
    const app = new FakeApp(true);
    const window = new FakeWindow({ minimized: true });
    const controller = acquireSingleInstanceOwnership({ app, getMainWindow: () => window });
    controller.markWindowReady(window);

    app.emit("second-instance", {}, [], process.cwd(), {});

    assert.equal(window.minimized, false);
    assert.deepEqual(window.calls, { restore: 1, show: 0, focus: 1 });
  }

  function testHiddenWindowShowsAndFocuses() {
    const app = new FakeApp(true);
    const window = new FakeWindow({ visible: false });
    const controller = acquireSingleInstanceOwnership({ app, getMainWindow: () => window });
    controller.markWindowReady(window);

    app.emit("second-instance", {}, [], process.cwd(), {});

    assert.equal(window.visible, true);
    assert.deepEqual(window.calls, { restore: 0, show: 1, focus: 1 });
  }

  function testReplacementWindowConsumesPendingFocus() {
    const app = new FakeApp(true);
    const firstWindow = new FakeWindow();
    const replacementWindow = new FakeWindow();
    let currentWindow = firstWindow;
    const controller = acquireSingleInstanceOwnership({ app, getMainWindow: () => currentWindow });
    controller.markWindowReady(firstWindow);

    firstWindow.destroyed = true;
    currentWindow = replacementWindow;
    app.emit("second-instance", {}, [], process.cwd(), {});

    assert.equal(controller.markWindowReady(firstWindow), false, "a stale ready event cannot consume pending focus");
    assert.equal(controller.markWindowReady(replacementWindow), true);
    assert.deepEqual(replacementWindow.calls, { restore: 0, show: 0, focus: 1 });
  }

  function testClosingAndQuittingWindowsAreNotRevived() {
    const app = new FakeApp(true);
    const window = new FakeWindow({ minimized: true, visible: false });
    let closing = false;
    const controller = acquireSingleInstanceOwnership({
      app,
      getMainWindow: () => window,
      isWindowClosing: () => closing
    });
    controller.markWindowReady(window);

    closing = true;
    app.emit("second-instance", {}, [], process.cwd(), {});
    closing = false;
    controller.markWindowReady(window);
    assert.deepEqual(window.calls, { restore: 0, show: 0, focus: 0 }, "a closing window is never revived later");

    controller.markQuitting();
    app.emit("second-instance", {}, [], process.cwd(), {});
    controller.markWindowReady(window);
    assert.deepEqual(window.calls, { restore: 0, show: 0, focus: 0 }, "a quitting app cannot accumulate pending focus");
  }

  function testMainEntryOwnershipGate() {
    // Load the real entry point with a stubbed Electron module to prove ownership
    // is decided before privileged setup, not merely inside the helper unit.
    const secondary = runMainGateScenario(false);
    assert.equal(secondary.lockRequests, 1);
    assert.equal(secondary.quitCalls, 1);
    assert.equal(secondary.storeConstructions, 0, "a secondary never becomes an import-history writer");
    assert.equal(secondary.ipcRegistrations, 0, "a secondary registers no privileged IPC");
    assert.equal(secondary.whenReadyCalls, 0, "a secondary never schedules boot");
    assert.equal(secondary.browserWindows, 0, "a secondary creates no window");
    assert.equal(secondary.commandLineSwitches, 0, "a secondary performs no primary-only Chromium setup");
    assert.deepEqual(secondary.appListeners, [], "a secondary registers no primary lifecycle listeners");

    const primary = runMainGateScenario(true);
    assert.equal(primary.lockRequests, 1);
    assert.equal(primary.quitCalls, 0);
    assert.equal(primary.storeConstructions, 1, "the owning process creates exactly one history writer");
    assert.ok(primary.ipcRegistrations > 0, "the owning process registers privileged IPC");
    assert.equal(primary.whenReadyCalls, 1, "the owning process schedules normal boot exactly once");
    assert.equal(primary.browserWindows, 0, "the fixture deliberately holds app readiness before window creation");
    assert.equal(primary.commandLineSwitches, 1);
    assert.ok(primary.appListeners.includes("second-instance"));
    assert.ok(primary.appListeners.includes("before-quit"));
    assert.ok(primary.appListeners.includes("window-all-closed"));
    assert.ok(primary.appListeners.includes("activate"));
    assert.ok(
      primary.events.indexOf("request-lock") < primary.events.indexOf("construct-history-store")
        && primary.events.indexOf("construct-history-store") < primary.events.indexOf("register-ipc")
        && primary.events.indexOf("register-ipc") < primary.events.indexOf("when-ready"),
      "ownership is acquired before writer construction, privileged IPC, and boot"
    );
  }

  function runMainGateScenario(lockResult) {
    const output = execFileSync(process.execPath, [__filename, MAIN_GATE_FIXTURE, String(lockResult)], {
      cwd: path.resolve(__dirname, "..", ".."),
      encoding: "utf8",
      env: { ...process.env, LYRICS_CARD_TEST_USER_DATA: "" },
      windowsHide: true
    });
    const rawLine = output.trim().split(/\r?\n/).find((entry) => entry.includes('"lockRequests":')) ?? "";
    const line = rawLine.slice(rawLine.indexOf("{"));
    return JSON.parse(line);
  }

  function runMainGateFixture(lockResult) {
    const events = [];
    const app = new FakeMainApp(lockResult, events);
    let storeConstructions = 0;
    let ipcRegistrations = 0;
    let browserWindows = 0;

    class FixtureBrowserWindow {
      constructor() {
        browserWindows += 1;
        events.push("construct-browser-window");
      }

      static getAllWindows() {
        return [];
      }
    }

    class FixtureImportHistoryStore {
      constructor() {
        storeConstructions += 1;
        events.push("construct-history-store");
      }

      createManualSave() {}
      updateManualSave() {}
    }

    class FixtureImportHistoryFileStreamRegistry {
      read() { return { ok: false, code: "file_reference_expired" }; }
      release() { return false; }
      releaseSender() { return 0; }
      closeAll() {}
    }

    const electronFixture = {
      app,
      BrowserWindow: FixtureBrowserWindow,
      Menu: { setApplicationMenu: () => events.push("set-application-menu") },
      dialog: { showErrorBox: () => events.push("show-error") },
      ipcMain: {
        handle: () => {
          ipcRegistrations += 1;
          if (ipcRegistrations === 1) events.push("register-ipc");
        }
      },
      safeStorage: {},
      shell: {}
    };
    const importHistoryFixture = {
      ImportHistoryFileStreamRegistry: FixtureImportHistoryFileStreamRegistry,
      ImportHistoryStore: FixtureImportHistoryStore,
      isCanonicalManualSaveEnvelope: () => true,
      normalizeImportHistoryLimit: () => 10,
      readValidatedImportFile: async () => ({ ok: false }),
      toPublicImportHistoryRecord: (record) => record,
      validateImportFileDescriptor: () => ({ ok: false })
    };

    const originalLoad = Module._load;
    Module._load = function loadFixture(request, parent, isMain) {
      if (request === "electron") return electronFixture;
      if (request === "./import-history") return importHistoryFixture;
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      require("../../dist-electron/electron/main.js");
    } finally {
      Module._load = originalLoad;
    }

    process.stdout.write(`${JSON.stringify({
      events,
      lockRequests: app.lockRequests,
      quitCalls: app.quitCalls,
      whenReadyCalls: app.whenReadyCalls,
      commandLineSwitches: app.commandLineSwitches,
      appListeners: app.registeredListeners,
      storeConstructions,
      ipcRegistrations,
      browserWindows
    })}\n`);
  }

  class FakeApp extends EventEmitter {
    constructor(lockResult) {
      super();
      this.lockResult = lockResult;
      this.requestCount = 0;
      this.quitCount = 0;
    }

    requestSingleInstanceLock() {
      this.requestCount += 1;
      return this.lockResult;
    }

    quit() {
      this.quitCount += 1;
    }
  }

  class FakeMainApp extends EventEmitter {
    constructor(lockResult, events) {
      super();
      this.lockResult = lockResult;
      this.events = events;
      this.lockRequests = 0;
      this.quitCalls = 0;
      this.whenReadyCalls = 0;
      this.commandLineSwitches = 0;
      this.registeredListeners = [];
      this.isPackaged = false;
      this.commandLine = {
        appendSwitch: () => {
          this.commandLineSwitches += 1;
          this.events.push("append-command-line-switch");
        }
      };
    }

    on(eventName, listener) {
      this.registeredListeners.push(eventName);
      return super.on(eventName, listener);
    }

    requestSingleInstanceLock() {
      this.lockRequests += 1;
      this.events.push("request-lock");
      return this.lockResult;
    }

    quit() {
      this.quitCalls += 1;
      this.events.push("quit");
    }

    setPath() {}

    getPath() {
      return path.resolve(".single-instance-main-gate-user-data");
    }

    getAppPath() {
      return path.resolve(".");
    }

    getVersion() {
      return require("../../package.json").version;
    }

    setAppUserModelId() {
      this.events.push("set-app-user-model-id");
    }

    whenReady() {
      this.whenReadyCalls += 1;
      this.events.push("when-ready");
      return new Promise(() => {});
    }
  }

  class FakeWindow {
    constructor({ destroyed = false, minimized = false, visible = true } = {}) {
      this.destroyed = destroyed;
      this.minimized = minimized;
      this.visible = visible;
      this.calls = { restore: 0, show: 0, focus: 0 };
    }

    isDestroyed() {
      return this.destroyed;
    }

    isMinimized() {
      return this.minimized;
    }

    isVisible() {
      return this.visible;
    }

    restore() {
      this.calls.restore += 1;
      this.minimized = false;
    }

    show() {
      this.calls.show += 1;
      this.visible = true;
    }

    focus() {
      this.calls.focus += 1;
    }
  }

  if (process.argv[2] === MAIN_GATE_FIXTURE) {
    runMainGateFixture(process.argv[3] === "true");
  } else {
    testSecondaryQuitsWithoutOwnership();
    testPendingFocusWaitsForThePrimaryWindow();
    testReadyWindowFocusesWithoutChangingItsState();
    testMinimizedWindowRestoresAndFocuses();
    testHiddenWindowShowsAndFocuses();
    testReplacementWindowConsumesPendingFocus();
    testClosingAndQuittingWindowsAreNotRevived();
    testMainEntryOwnershipGate();
    console.log("Electron single-instance ownership tests passed");
  }
});

if (process.argv[2] !== "--main-gate-fixture") test("installer-theme", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const locales = JSON.parse(await readFile(path.join(root, "build/installer/locales.json"), "utf8"));
  assert.deepEqual(Object.keys(locales).sort(), ["en", "es", "fr", "ja", "zh-CN", "zh-TW"]);
  for (const [language, copy] of Object.entries(locales)) {
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(locales.en).sort(), `${language} keys`);
    for (const [key, value] of Object.entries(copy)) assert.ok(value.trim().length, `${language}.${key}`);
  }
  const include = await readFile(path.join(root, "build/installer.nsh"), "utf8");
  assert.match(include, /\$\{IfNot\} \$\{Silent\}\s+\$\{AndIfNot\} \$\{isUpdated\}/, "unattended/update callers must retain the native engine path");
  assert.doesNotMatch(include, /MUI_BGCOLOR|customWelcomePage|SetCtlColors/, "do not regress to wizard recoloring");
  if (process.platform === "win32") {
    const build = spawnSync(process.execPath, ["scripts/build-installer-shell.mjs"], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const report = path.join(root, "dist-desktop/installer/self-test.txt");
    const run = spawnSync(path.join(root, "dist-desktop/installer/LyricsSetup.exe"), ["--self-test", report, "--version", version], { timeout: 30_000, windowsHide: true });
    const output = await readFile(report, "utf8");
    assert.equal(run.status, 0, output);
    console.log(output.trim());
  } else {
    console.log("Installer locale/contracts passed; native WPF checks require Windows.");
  }
});

if (process.argv[2] !== "--main-gate-fixture") test("app-updater", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { EventEmitter } = require("node:events");
  const { CancellationToken } = require("builder-util-runtime");
  const { createAppUpdater, RELEASES_URL, stableVersion, isNewer } = require("../../dist-electron/electron/app-updater");

  const version = "6.3.2";
  const info = () => ({ version, files: [{ url: `Lyrics.Card.Generator.Setup.${version}.exe`, sha512: Buffer.alloc(64).toString("base64"), size: 100 }] });
  function fixture(overrides = {}) {
    const events = [];
    const calls = [];
    const candidate = new EventEmitter();
    candidate.setFeedURL = (value) => { candidate.feed = value; };
    candidate.checkForUpdates = async () => ({ updateInfo: info() });
    candidate.downloadUpdate = async () => { calls.push("download"); candidate.emit("download-progress", { percent: 67.2 }); };
    candidate.quitAndInstall = (...args) => { calls.push(["install", ...args]); };
    const options = {
      currentVersion: "6.3.1", supported: true,
      resolveReleaseUrl: async (url) => {
        assert.equal(url, `${RELEASES_URL}/latest`);
        return `${RELEASES_URL}/tag/v${version}`;
      },
      createUpdater: () => candidate,
      createCancellationToken: () => new CancellationToken(),
      confirm: async () => { calls.push("confirm"); return true; },
      emit: (state) => events.push(state),
      requestClose: () => { calls.push("flush-request"); return true; },
      ...overrides
    };
    const service = createAppUpdater(options);
    return { service, candidate, events, calls };
  }

  async function main() {
    assert.equal(stableVersion("v6.3.2"), version);
    for (const value of ["v6.3.2-rc.1", "../6.3.2", "6.03.2", "6.3.2/foo", "6.3.9007199254740992"]) assert.equal(stableVersion(value), null);
    assert.equal(isNewer("6.10.0", "6.9.9"), true);
    assert.equal(isNewer("6.3.1", "6.3.1"), false);
    assert.equal(isNewer("6.3.1", "6.3.1-rc.1"), true);
    assert.equal(isNewer("6.3.0", "6.3.1"), false);

    const flow = fixture();
    assert.equal((await flow.service.download()).phase, "idle", "no download without a checked candidate");
    assert.equal(flow.service.installAfterFlush(), false);
    assert.equal((await flow.service.check()).phase, "available");
    assert.equal(flow.candidate.feed.url, `${RELEASES_URL}/download/v${version}/`);
    assert.equal(flow.candidate.autoDownload, false);
    assert.equal(flow.candidate.autoInstallOnAppQuit, false);
    assert.equal(flow.candidate.allowDowngrade, false);
    assert.equal(flow.candidate.disableDifferentialDownload, true);
    assert.deepEqual(flow.calls, [], "checking never asks for consent or downloads");
    assert.equal((await flow.service.download()).phase, "downloaded");
    assert.deepEqual(flow.calls, ["confirm", "download", "flush-request"]);
    assert.ok(flow.events.some((state) => state.phase === "downloading" && state.percent === 67));
    flow.service.closeFailed();
    assert.equal(flow.service.getState().error, "save");
    assert.equal(flow.service.installAfterFlush(), false, "failed save revokes pending installation even on later ordinary close");
    flow.service.requestInstall();
    assert.equal(flow.service.installAfterFlush(), true);
    assert.deepEqual(flow.calls.at(-1), ["install", true, true]);
    assert.equal(flow.service.installAfterFlush(), false, "install is one-shot");

    const decline = fixture({ confirm: async () => false });
    await decline.service.check();
    assert.equal((await decline.service.download()).phase, "available");
    assert.deepEqual(decline.calls, [], "declining never downloads, closes, or installs");
    for (const currentVersion of ["6.3.2", "6.4.0"]) {
      const latest = fixture({ currentVersion, createUpdater: () => assert.fail("current versions need no update metadata") });
      assert.equal((await latest.service.check()).phase, "latest");
    }
    for (const location of ["https://evil.test/v6.3.2", `${RELEASES_URL}/tag/v6.3.2-rc.1`, `${RELEASES_URL}/tag/v6.3.2?x=y`, `${RELEASES_URL}/tag/garbage`]) {
      const bad = fixture({ resolveReleaseUrl: async () => location });
      assert.equal((await bad.service.check()).error, "metadata");
    }
    for (const mutate of [
      (value) => { value.version = "6.3.1"; },
      (value) => { value.files[0].url = "https://evil.test/setup.exe"; },
      (value) => { value.files[0].url = "../setup.exe"; },
      (value) => { value.files[0].sha512 = "invalid"; },
      (value) => { value.files[0].size = 1024 ** 3; },
      (value) => { value.files.push({ ...value.files[0] }); },
      (value) => { value.packages = { x64: { path: "https://evil.test/package" } }; }
    ]) {
      const bad = fixture();
      bad.candidate.checkForUpdates = async () => { const value = info(); mutate(value); return { updateInfo: value }; };
      assert.equal((await bad.service.check()).error, "metadata");
      await bad.service.download();
      assert.deepEqual(bad.calls, []);
    }
    const hashFailure = fixture();
    hashFailure.candidate.downloadUpdate = async () => { throw new Error("sha512 checksum mismatch"); };
    await hashFailure.service.check();
    assert.equal((await hashFailure.service.download()).error, "integrity");
    assert.deepEqual(hashFailure.calls, ["confirm"]);
    assert.equal(hashFailure.service.installAfterFlush(), false);

    const installFailure = fixture();
    installFailure.candidate.quitAndInstall = () => installFailure.candidate.emit("error", new Error("spawn failed"));
    await installFailure.service.check();
    await installFailure.service.download();
    assert.throws(() => installFailure.service.installAfterFlush(), /could not start/);
    assert.equal(installFailure.service.getState().phase, "downloaded");
    assert.equal(installFailure.service.getState().error, "installError");

    const cancel = fixture();
    let entered;
    const downloading = new Promise((resolve) => { entered = resolve; });
    cancel.candidate.downloadUpdate = (token) => new Promise((_, reject) => {
      entered(); token.onCancel(() => reject(new Error("cancelled")));
    });
    await cancel.service.check();
    const pending = cancel.service.download();
    await downloading;
    assert.equal((await cancel.service.check()).phase, "downloading", "checks cannot replace an active candidate");
    await cancel.service.download();
    cancel.service.cancel();
    assert.equal((await pending).phase, "available");
    assert.equal(cancel.service.getState().error, undefined);
    assert.deepEqual(cancel.calls, ["confirm"], "cancellation never reaches installer");

    assert.equal((await fixture({ supported: false }).service.check()).error, "unsupported");
    assert.equal((await fixture({ resolveReleaseUrl: async () => { throw new Error("Release HTTP 403"); } }).service.check()).error, "network");
    assert.equal((await fixture({ resolveReleaseUrl: async () => { throw new DOMException("timeout", "TimeoutError"); } }).service.check()).error, "timeout");
    console.log("Updater regression tests passed: consent, versions, trusted metadata, checksum failure, cancellation, concurrency, and save-before-install.");
  }
  await main();
});
