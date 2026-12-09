import test from "node:test";
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath, fileURLToPath, pathToFileURL } from "node:url";
import __path from "node:path";
import path from "node:path";
import assert from "node:assert/strict";
import { enforceBudget, checkDistributionResources } from "../lib/distribution-budgets.mjs";
import { mkdtemp, mkdir, writeFile, truncate, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nextConfig from "../../next.config.mjs";
import { fontVersion, versionFontReferences } from "../lib/font-cache-versions.mjs";

test("distribution-budgets", async () => {
  assert.equal(enforceBudget("fixture", 100, 100).remaining, 0);
  assert.throws(() => enforceBudget("large dependency", 101, 100), /exceeds budget/);
  assert.throws(() => enforceBudget("invalid measurement", NaN, 100), /exceeds budget/);
  const report = await checkDistributionResources(fileURLToPath(new URL("../../", import.meta.url)));
  for (const [name, measurement] of Object.entries(report)) {
    assert.throws(() => enforceBudget(name, measurement.bytes + measurement.limit, measurement.limit), /exceeds budget/);
  }
  const fixture = await mkdtemp(path.join(tmpdir(), "lyrics-resource-budget-"));
  try {
    await mkdir(path.join(fixture, "public", "fonts"), { recursive: true });
    const oversized = path.join(fixture, "public", "fonts", "oversized-fixture.otf");
    await writeFile(oversized, "");
    await truncate(oversized, report["public/fonts"].limit + 1);
    await assert.rejects(checkDistributionResources(fixture), /exceeds budget/, "an actual oversized resource fails the build owner's gate");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
  console.log("Distribution budgets passed; oversized resource mutations rejected.");
});

test("image-download-monitor", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { EventEmitter } = require("node:events");
  const { createImageDownloadMonitor } = require("../../dist-electron/electron/image-download-monitor");
  const session = new EventEmitter();
  const window = new EventEmitter();
  const results = [];
  window.isDestroyed = () => false;
  window.webContents = { session, isDestroyed: () => false, send: (channel, result) => results.push({ channel, ...result }) };
  const monitor = createImageDownloadMonitor(window);
  const url = "data:image/png;base64,AA==";
  const item = (fileName = "card.png", dataUrl = url) => Object.assign(new EventEmitter(), { getURL: () => dataUrl, getFilename: () => fileName });
  assert.equal(monitor.prepare("export-1", "card.png", url), true);
  const foreign = item();
  session.emit("will-download", {}, foreign, {});
  foreign.emit("done", {}, "interrupted");
  assert.equal(results.length, 0, "another renderer must not consume the reservation");
  const unrelated = item("other.png");
  session.emit("will-download", {}, unrelated, window.webContents);
  assert.equal(unrelated.listenerCount("done"), 0);
  const differentBytes = item("card.png", "data:image/png;base64,AQ==");
  session.emit("will-download", {}, differentBytes, window.webContents);
  assert.equal(differentBytes.listenerCount("done"), 0, "same filename with different bytes must not match");
  const failed = item();
  session.emit("will-download", {}, failed, window.webContents);
  failed.emit("done", {}, "interrupted");
  assert.deepEqual(results.at(-1), { channel: "lyrics-card:image-download-result", id: "export-1", state: "interrupted" });
  for (const [id, state] of [["export-2", "completed"], ["export-3", "cancelled"]]) {
    assert.equal(monitor.prepare(id, "card.png", url), true);
    const download = item();
    session.emit("will-download", {}, download, window.webContents);
    download.emit("done", {}, state);
    assert.equal(results.at(-1).state, state);
    assert.equal(results.at(-1).id, id);
  }
  assert.equal(monitor.prepare("bad", "card.png", url), false);
  assert.equal(monitor.prepare("export-4", "card.png", "https://example.com/card.png"), false);
  assert.equal(monitor.prepare("export-4", "card.png", url), true);
  const active = item();
  session.emit("will-download", {}, active, window.webContents);
  window.emit("closed");
  assert.equal(session.listenerCount("will-download"), 0);
  assert.equal(active.listenerCount("done"), 0);
  console.log("Native image download monitor: ownership, byte identity, failed/completed/cancelled results and cleanup passed.");
});

test("domain-services", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const { EventEmitter } = require("node:events");
  const { createAIService } = require("../../dist-electron/electron/ai-service");
  const { createAppPreferencesService } = require("../../dist-electron/electron/app-preferences-service");
  const { createHistoryReplayGateway } = require("../../dist-electron/electron/history-replay");
  const { normalizeStoredPreferences } = require("../../dist-electron/electron/user-preferences");

  async function main() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "domain-services-"));
    try {
      const handlers = new Map();
      let calls = 0;
      let finish;
      let transport;
      const service = createAIService({ filePath: path.join(root, "ai.json"),
        safeStorage: { isEncryptionAvailable: () => true, encryptString: (value) => Buffer.from(value), decryptString: (value) => value.toString() },
        connectionTest: async () => { calls++; },
        translation: async (options) => { calls++; transport = options; await new Promise((resolve) => { finish = resolve; }); return "finished"; }
      });
      service.register((channel, handler) => handlers.set(channel, handler));
      class Sender extends EventEmitter { id = 1; sent = []; isDestroyed() { return false; } send(...value) { this.sent.push(value); } }
      const sender = new Sender();
      const event = { sender };
      const invoke = (channel, ...args) => handlers.get(`lyrics-card:${channel}`)(event, ...args);
      const summary = await invoke("ai-settings-save", { model: "test", apiKey: "fake-fixture-key", temperature: 9 });
      assert.equal(summary.hasApiKey, true);
      assert.equal(summary.temperature, 2);
      assert.equal("encryptedApiKey" in summary, false);
      await invoke("ai-settings-save", { model: "preserved" });
      assert.equal((await invoke("ai-settings-load")).hasApiKey, true);
      for (const request of [null, [], { prompt: 7 }, { prompt: "" }, { prompt: "text", reasoning: "true" }]) {
        await assert.rejects(invoke("ai-translate", "request-001", request), /AI_ERROR:invalid_request/);
      }
      assert.equal(calls, 0, "invalid IPC shapes never reach provider transports");
      const run = invoke("ai-translate", "request-001", { prompt: "text", reasoning: true });
      while (!transport) await new Promise((resolve) => setImmediate(resolve));
      transport.onDelta("first");
      assert.equal(sender.sent.length, 1);
      assert.deepEqual(invoke("ai-translate-cancel", "request-001"), { cancelled: true, active: true });
      assert.equal(transport.signal.aborted, true);
      transport.onDelta("late");
      transport.onReasoningDelta("late");
      transport.onStatus("translating");
      assert.equal(sender.sent.length, 1, "cancelled sender generations suppress every late stream event");
      finish();
      await run;
      assert.equal(invoke("ai-translate-cancel", "request-001").active, false, "settled request releases registry ownership");
      await invoke("ai-settings-api-key-clear");
      assert.equal((await invoke("ai-settings-load")).hasApiKey, false);
      await service.flush();

      const filePath = path.join(root, "preferences.json");
      const preferences = normalizeStoredPreferences({ schemaVersion: 1, revision: 1, updatedAt: 1, locale: "en", userSettings: { importHistoryLimit: "unlimited" } });
      assert.ok(preferences);
      let fail = false;
      const store = createAppPreferencesService({ getTargetPath: () => filePath, filesystem: { ...fs,
        readFile: (...args) => { if (fail) throw Object.assign(new Error("locked"), { code: "EACCES" }); return fs.readFile(...args); }
      }, onDiagnostic: () => {} });
      await store.write(preferences);
      fail = true;
      assert.equal((await store.read()).userSettings.importHistoryLimit, "unlimited", "transient read failure keeps validated history retention");
      fail = false;
      await store.write({ ...preferences, revision: 3, updatedAt: 3 });
      await store.write({ ...preferences, revision: 2, updatedAt: 2 });
      assert.equal((await store.read()).revision, 3);
      await store.flush();

      let hydrated = false;
      const gateway = createHistoryReplayGateway({ draftAssets: { hydrate: async () => { hydrated = true; return { snapshot: "fixture" }; } },
        fileStreams: { open: async () => ({ ok: false, code: "file_missing" }) }
      });
      const base = { id: "record", display: { title: "Saved", artist: "Artist", album: "", source: "unknown" }, createdAt: 1, lastUsedAt: 1 };
      const replay = await gateway.createPayload({ ...base, kind: "draft", editorDraft: {} }, undefined, 1);
      assert.equal(replay.kind, "draft");
      assert.equal(hydrated, true);
      const missing = await gateway.createPayload({ ...base, kind: "local-audio", source: { path: "/fixture.mp3" } }, undefined, 1);
      assert.deepEqual(missing, { ok: false, code: "file_missing", canRelocate: true });
      console.log("Domain services: credential preservation, IPC rejection, cancellation ownership, preferences fallback and replay boundaries passed.");
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }
  await main();
});

test("electron-startup-orchestration", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { prepareDesktopStartup } = require("../../dist-electron/electron/startup-orchestration");

  async function testPackagedWorkRunsInParallel() {
    const history = deferred();
    const appUrl = deferred();
    const serverLaunch = deferred();
    const events = [];
    let loaded = false;
    const operation = prepareDesktopStartup({
      initializeHistory: () => {
        events.push("history-start");
        return history.promise;
      },
      resolveAppUrl: () => {
        events.push("server-start");
        return appUrl.promise;
      },
      waitForDevelopmentServer: async () => assert.fail("packaged startup never uses the development probe"),
      waitForBackgroundStart: () => {
        events.push("server-launch-wait");
        return serverLaunch.promise;
      },
      createHiddenWindow: () => {
        events.push("window-created-hidden");
        return { hidden: true, navigate: () => { loaded = true; } };
      }
    });

    assert.deepEqual(events, ["history-start", "server-start", "server-launch-wait"]);
    serverLaunch.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(events, ["history-start", "server-start", "server-launch-wait", "window-created-hidden"]);
    assert.equal(loaded, false, "the hidden window is not navigated by prerequisite coordination");
    appUrl.resolve({ url: "http://127.0.0.1:43100", waitForReady: false });
    await Promise.resolve();
    let settled = false;
    void operation.then(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false, "history readiness remains a prerequisite after server readiness");
    history.resolve();
    const result = await operation;
    assert.deepEqual(result.resolvedAppUrl, { url: "http://127.0.0.1:43100", waitForReady: false });
    assert.equal(result.window.hidden, true);
    assert.equal(loaded, false);
  }

  async function testDevelopmentReadinessPrecedesCompletion() {
    const developmentReady = deferred();
    const events = [];
    const operation = prepareDesktopStartup({
      initializeHistory: async () => events.push("history-ready"),
      resolveAppUrl: async () => ({ url: "http://127.0.0.1:3000", waitForReady: true }),
      waitForDevelopmentServer: async (url) => {
        events.push(`development-wait:${url}`);
        await developmentReady.promise;
        events.push("development-ready");
      },
      waitForBackgroundStart: async () => events.push("development-launch-ready"),
      createHiddenWindow: () => ({ hidden: true })
    });
    await Promise.resolve();
    assert.ok(events.includes("development-wait:http://127.0.0.1:3000"));
    developmentReady.resolve();
    await operation;
    assert.ok(events.indexOf("development-ready") > events.indexOf("development-wait:http://127.0.0.1:3000"));
  }

  async function testFailureNeverReturnsATrustedWindow() {
    let windowCreated = false;
    await assert.rejects(
      () => prepareDesktopStartup({
        initializeHistory: async () => undefined,
        resolveAppUrl: async () => { throw new Error("readiness rejected"); },
        waitForDevelopmentServer: async () => undefined,
        waitForBackgroundStart: () => new Promise(() => undefined),
        createHiddenWindow: () => {
          windowCreated = true;
          return { hidden: true };
        }
      }),
      /readiness rejected/
    );
    assert.equal(windowCreated, false, "an early readiness failure aborts before native window construction");
  }

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  async function run() {
    await testPackagedWorkRunsInParallel();
    await testDevelopmentReadinessPrecedesCompletion();
    await testFailureNeverReturnsATrustedWindow();
    console.log("Electron startup orchestration tests passed");
  }

  await run();
});

test("static-cache-policy", async () => {
  const rules = await nextConfig.headers();
  const bySource = new Map(rules.map((rule) => [rule.source, new Map(rule.headers.map((header) => [header.key, header.value]))]));
  const immutable = "public, max-age=31536000, immutable";

  for (const source of ["/_next/static/:path*", "/fonts/:path*", "/app-icon.png"]) {
    assert.equal(bySource.get(source)?.get("Cache-Control"), immutable, `${source} is content-addressed and immutable`);
  }
  const contentSecurityPolicy = bySource.get("/:path*")?.get("Content-Security-Policy") ?? "";
  assert.match(contentSecurityPolicy, /default-src 'self'/);
  assert.match(contentSecurityPolicy, /connect-src 'self' blob: https:/, "local object URLs remain exportable under CSP");
  assert.match(contentSecurityPolicy, /object-src 'none'/);

  const [globalsSource, staticAssetsSource, readinessSource] = await Promise.all([
    readFile("app/globals.css", "utf8"),
    readFile("lib/static-assets.ts", "utf8"),
    readFile("app/api/desktop-ready/route.ts", "utf8")
  ]);
  assert.equal(globalsSource, await versionFontReferences(globalsSource), "every font URL matches current content");
  assert.ok([...globalsSource.matchAll(/url\("\/fonts\//g)].length >= 7, "all registered fonts are enumerated");
  assert.notEqual(fontVersion(Buffer.from("font-before")), fontVersion(Buffer.from("font-after")), "a font content mutation changes its cache key");
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), "lyrics-font-version-"));
  try {
    await mkdir(path.join(fixtureRoot, "public", "fonts"), { recursive: true });
    const fontFile = path.join(fixtureRoot, "public", "fonts", "fixture.woff2");
    const css = 'src: url("/fonts/fixture.woff2")';
    const rootUrl = pathToFileURL(`${fixtureRoot}${path.sep}`);
    await writeFile(fontFile, "font-before");
    const before = await versionFontReferences(css, rootUrl);
    await writeFile(fontFile, "font-after");
    const after = await versionFontReferences(before, rootUrl);
    assert.notEqual(before, after, "mutating the actual font fixture changes its CSS URL");
    assert.equal(after, await versionFontReferences(after, rootUrl), "version generation is idempotent");
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
  const fontRules = rules.filter((rule) => rule.source === "/fonts/:path*");
  assert.equal(fontRules[0].headers[0].value, "public, max-age=0, must-revalidate");
  assert.equal(fontRules[1].has[0].key, "v");
  assert.match(staticAssetsSource, /app-icon\.png\?v=\$\{APP_ICON_SHA256\.slice\(0, 16\)\}/);
  assert.match(readinessSource, /dynamic = "force-dynamic"/);
  assert.equal((readinessSource.match(/"Cache-Control": "no-store"/g) ?? []).length, 2);
  assert.ok(!bySource.has("/api/:path*"), "dynamic API cache contracts remain route-specific");

  console.log("Static cache policy tests passed");
});

test("electron-system-appearance", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require('node:assert/strict');
  const { readFileSync } = require('node:fs');
  const vm = require('node:vm');
  const source = readFileSync('dist-electron/electron/main.js', 'utf8');
  const declaration = source.match(/function resolveEffectiveUiThemeId\(settings\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(declaration, 'exercise the native startup resolver actually used by createWindow');
  for (const dark of [true, false]) {
    const resolve = vm.runInNewContext(`(${declaration})`, {
      nativeTheme: { shouldUseDarkColors: dark },
      isAcrylicTheme: value => value === 'dark-acrylic' || value === 'light-acrylic'
    });
    assert.equal(resolve({ uiThemeMode: 'system' }), dark ? 'dark' : 'light');
    assert.equal(resolve({ uiThemeMode: 'system', uiAcrylicEnabled: true }), dark ? 'dark-acrylic' : 'light-acrylic');
    for (const mode of ['dark', 'light', 'album-dynamic']) assert.equal(resolve({ uiThemeMode: mode }), mode);
    assert.equal(resolve({ uiTheme: 'light-acrylic' }), 'light-acrylic');
    assert.equal(resolve({ uiTheme: 'dark-acrylic' }), 'dark-acrylic');
  }
  console.log('Electron startup system appearance and explicit/legacy theme tests passed');
});

test("window-geometry", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { EventEmitter } = require("node:events");
  const { fitWindowBounds, initialWindowGeometry, watchWindowWorkArea } = require("../../dist-electron/electron/window-geometry");

  async function main() {
    // Areas are already in DIP: scaling again would incorrectly shrink windows.
    for (const area of [
      { x: 0, y: 0, width: 1093, height: 574 },
      { x: 0, y: 0, width: 1280, height: 680 },
      { x: -1536, y: -40, width: 1536, height: 824 },
      { x: 1920, y: 100, width: 640, height: 360 }
    ]) {
      const initial = initialWindowGeometry(area);
      assert.ok(initial.x >= area.x && initial.y >= area.y);
      assert.ok(initial.x + initial.width <= area.x + area.width);
      assert.ok(initial.y + initial.height <= area.y + area.height);
      assert.ok(initial.minWidth <= initial.width && initial.minHeight <= initial.height);
      if (area.width >= 1040) assert.ok(initial.minWidth <= area.width / 2, "minimum width permits a half-screen tile");
      const restored = fitWindowBounds({ x: -5000, y: 5000, width: 2400, height: 1800 }, area);
      assert.equal(restored.x, area.x + 2);
      assert.equal(restored.y, area.y + 2);
      assert.equal(restored.width, area.width - 4);
      assert.equal(restored.height, area.height - 4);
    }
    const screen = new EventEmitter();
    const window = new EventEmitter();
    let bounds = { x: 2100, y: 30, width: 1280, height: 900 };
    let area = { x: 1920, y: 0, width: 1093, height: 574 };
    let maximized = false;
    let changes = 0;
    Object.assign(screen, { getDisplayMatching: () => ({ workArea: area }) });
    Object.assign(window, { isDestroyed: () => false, getBounds: () => bounds,
      setBounds: (next) => { bounds = next; changes++; }, setMinimumSize: (w, h) => { assert.ok(w <= area.width && h <= area.height); },
      isMaximized: () => maximized, isFullScreen: () => false, isMinimized: () => false });
    watchWindowWorkArea(window, screen);
    screen.emit("display-metrics-changed");
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(bounds, { x: 1922, y: 2, width: 1089, height: 570 });
    maximized = true;
    area = { x: 0, y: 0, width: 800, height: 500 };
    screen.emit("display-removed");
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(changes, 1, "the system owns maximized bounds");
    maximized = false;
    window.emit("unmaximize");
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(bounds, { x: 2, y: 2, width: 796, height: 496 });
    window.emit("closed");
    assert.equal(screen.listenerCount("display-metrics-changed"), 0);
    assert.equal(screen.listenerCount("display-removed"), 0);
    console.log("Window work-area contracts passed (simulated displays; native DPI acceptance remains separate).");
  }
  await main();
});

test("electron-ai-prompt-settings", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { normalizePromptLibrary } = require("../../dist-electron/shared/ai-prompt-settings");

  const normalized = normalizePromptLibrary({
    localeOverrides: {
      zh: { formatRulesOverride: "只输出中文", styleOverrides: [{ id: "lyrical", title: "中文", prompt: "中文风格" }] },
      en: { formatRulesOverride: "English only", styleOverrides: [{ id: "lyrical", title: "English", prompt: "English style" }] }
    },
    customPresets: [
      { id: "custom:a", title: "Old A", prompt: "Old" },
      { id: "custom:a", title: "A", prompt: "Updated" },
      { id: "custom:b", title: "B", prompt: "Second" },
      { id: "custom:empty", title: "Empty", prompt: "" }
    ]
  });

  assert.equal(normalized.localeOverrides.zh.styleOverrides[0].prompt, "中文风格");
  assert.equal(normalized.localeOverrides.en.styleOverrides[0].prompt, "English style");
  assert.equal(normalized.localeOverrides.zh.formatRulesOverride, "");
  assert.equal(normalized.localeOverrides.en.formatRulesOverride, "");
  assert.equal(normalized.customPresets.length, 2);
  assert.equal(normalized.customPresets[0].title, "A");
  assert.equal(normalized.customPresets[1].id, "custom:b");
  assert.equal(normalized.customPresets[0].initialTitle, "A");
  assert.equal(normalized.customPresets[0].initialPrompt, "Updated");

  const legacy = normalizePromptLibrary({ formatRulesOverride: "legacy", styleOverrides: [{ id: "spoken", title: "Legacy", prompt: "Legacy prompt" }] });
  assert.equal(legacy.localeOverrides.zh.formatRulesOverride, "");
  assert.equal(legacy.localeOverrides.en, undefined);

  console.log(JSON.stringify({ ok: true, electronAiPromptSettingsTests: 10 }, null, 2));
});

test("electron-ai-settings-store", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const { AISettingsStore } = require("../../dist-electron/electron/ai-settings-store");

  const DEFAULTS = {
    baseUrl: "https://api.openai.com/v1",
    model: "",
    temperature: 0.7,
    defaultStyle: "recommended",
    reasoningEnabled: false,
    promptLibrary: { localeOverrides: {}, hiddenStyleIds: [], customPresets: [] }
  };

  function settings(model, encryptedApiKey = "encrypted:key-one") {
    return { ...DEFAULTS, model, encryptedApiKey };
  }

  function normalizeStored(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    if (typeof input.encryptedApiKey !== "string") return null;
    if (typeof input.baseUrl !== "string" || typeof input.model !== "string") return null;
    return {
      ...DEFAULTS,
      ...input,
      baseUrl: input.baseUrl.trim() || DEFAULTS.baseUrl,
      model: input.model.trim(),
      encryptedApiKey: input.encryptedApiKey
    };
  }

  function injectedFs(overrides = {}) {
    return new Proxy(fs, {
      get(target, property) {
        return overrides[property] ?? target[property];
      }
    });
  }

  async function readDocument(filePath) {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  }

  async function writeDocument(filePath, document) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  }

  async function listTemporaryFiles(directory) {
    return (await fs.readdir(directory)).filter((name) => name.includes(".tmp-"));
  }

  function createStore(filePath, options = {}) {
    let nonce = 0;
    return new AISettingsStore({
      filePath,
      defaultSettings: DEFAULTS,
      normalizeStored,
      createNonce: () => `fixture-${++nonce}`,
      ...options
    });
  }

  async function expectCode(promise, code) {
    await assert.rejects(promise, (error) => error?.code === code);
  }

  async function testAtomicNewKeyAndBackup(root) {
    const filePath = path.join(root, "atomic-new-key", "ai-settings.json");
    const store = createStore(filePath);
    const saved = await store.save(settings("gpt-new", ""), {
      credentialAction: "set",
      encryptedApiKey: "encrypted:new-key"
    });
    assert.equal(saved.encryptedApiKey, "encrypted:new-key");
    assert.deepEqual(await readDocument(filePath), saved);
    assert.deepEqual(await readDocument(`${filePath}.bak`), saved);
  }

  async function testPartialWritePreservesPrimaryAndCleans(root) {
    const directory = path.join(root, "partial-write");
    const filePath = path.join(directory, "ai-settings.json");
    const original = settings("original");
    await writeDocument(filePath, original);
    await writeDocument(`${filePath}.bak`, original);

    const faulted = injectedFs({
      open: async (candidate, ...args) => {
        const handle = await fs.open(candidate, ...args);
        if (!String(candidate).startsWith(`${filePath}.tmp-`)) return handle;
        return {
          writeFile: async (value) => {
            await handle.writeFile(String(value).slice(0, 12), "utf8");
            const error = new Error("injected partial write");
            error.code = "EIO";
            throw error;
          },
          sync: (...syncArgs) => handle.sync(...syncArgs),
          close: (...closeArgs) => handle.close(...closeArgs)
        };
      }
    });
    const store = createStore(filePath, { fs: faulted });
    await expectCode(store.save(settings("partial")), "EIO");
    assert.deepEqual(await readDocument(filePath), original);
    assert.deepEqual(await listTemporaryFiles(directory), []);
  }

  async function testRenameFailurePreservesPrimaryAndCleans(root) {
    const directory = path.join(root, "rename-failure");
    const filePath = path.join(directory, "ai-settings.json");
    const original = settings("original");
    await writeDocument(filePath, original);
    await writeDocument(`${filePath}.bak`, original);
    const faulted = injectedFs({
      rename: async (source, target) => {
        if (target === filePath) {
          const error = new Error("injected pre-rename crash");
          error.code = "EIO";
          throw error;
        }
        return fs.rename(source, target);
      }
    });
    const store = createStore(filePath, { fs: faulted });
    await expectCode(store.save(settings("not-published")), "EIO");
    assert.deepEqual(await readDocument(filePath), original);
    assert.deepEqual(await listTemporaryFiles(directory), []);
  }

  async function testTruncatedPrimaryRecoversEncryptedKey(root) {
    const directory = path.join(root, "truncated-primary");
    const filePath = path.join(directory, "ai-settings.json");
    const backup = settings("recovered", "encrypted:recovered-key");
    await writeDocument(filePath, backup);
    await writeDocument(`${filePath}.bak`, backup);
    await fs.writeFile(filePath, '{"model":"truncated', "utf8");

    const diagnostics = [];
    const store = createStore(filePath, { onDiagnostic: (entry) => diagnostics.push(entry) });
    const recovered = await store.read();
    assert.equal(recovered.encryptedApiKey, "encrypted:recovered-key");
    assert.deepEqual(await readDocument(filePath), backup);
    assert.ok(diagnostics.some(({ event }) => event === "primary_read_failed"));
  }

  async function testRecoveredKeySurvivesNonKeySave(root) {
    const filePath = path.join(root, "recovery-save", "ai-settings.json");
    const backup = settings("before", "encrypted:preserved-key");
    await writeDocument(filePath, backup);
    await writeDocument(`${filePath}.bak`, backup);
    await fs.writeFile(filePath, "{}", "utf8");

    const store = createStore(filePath);
    const saved = await store.save(settings("after", ""), { credentialAction: "preserve" });
    assert.equal(saved.model, "after");
    assert.equal(saved.encryptedApiKey, "encrypted:preserved-key");
    assert.equal((await readDocument(filePath)).encryptedApiKey, "encrypted:preserved-key");
  }

  async function testInvalidRecoveryDoesNotSolidifyFallback(root) {
    const filePath = path.join(root, "invalid-recovery", "ai-settings.json");
    await writeDocument(filePath, { model: "partial-without-key" });
    await fs.writeFile(`${filePath}.bak`, "not json", "utf8");
    const store = createStore(filePath);

    await expectCode(
      store.save(settings("must-not-persist", ""), { credentialAction: "preserve" }),
      "ai_settings_credential_recovery_failed"
    );
    assert.deepEqual(await readDocument(filePath), { model: "partial-without-key" });

    const cleared = await store.save(null, { credentialAction: "clear" });
    assert.equal(cleared.encryptedApiKey, "");
    assert.equal((await readDocument(filePath)).encryptedApiKey, "");
  }

  async function testNewKeyRepairsInvalidRecovery(root) {
    const filePath = path.join(root, "new-key-repair", "ai-settings.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "{", "utf8");
    await fs.writeFile(`${filePath}.bak`, "[]", "utf8");
    const store = createStore(filePath);
    const repaired = await store.save(settings("repaired", ""), {
      credentialAction: "set",
      encryptedApiKey: "encrypted:replacement-key"
    });
    assert.equal(repaired.encryptedApiKey, "encrypted:replacement-key");
    assert.deepEqual(await readDocument(`${filePath}.bak`), repaired);
  }

  async function testMemoryLastKnownGoodRecovery(root) {
    const filePath = path.join(root, "memory-recovery", "ai-settings.json");
    const original = settings("memory", "encrypted:memory-key");
    await writeDocument(filePath, original);
    await writeDocument(`${filePath}.bak`, original);
    const store = createStore(filePath);
    assert.equal((await store.read()).encryptedApiKey, "encrypted:memory-key");
    await fs.writeFile(filePath, "{", "utf8");
    await fs.writeFile(`${filePath}.bak`, "{", "utf8");
    const recovered = await store.read();
    assert.equal(recovered.encryptedApiKey, "encrypted:memory-key");
    assert.deepEqual(await readDocument(filePath), original);
  }

  async function testOverlappingSavePreservesNewestKey(root) {
    const filePath = path.join(root, "overlap", "ai-settings.json");
    const original = settings("original", "encrypted:old-key");
    await writeDocument(filePath, original);
    await writeDocument(`${filePath}.bak`, original);
    let releaseRename;
    const renameBlocked = new Promise((resolve) => { releaseRename = resolve; });
    let observeRename;
    const renameObserved = new Promise((resolve) => { observeRename = resolve; });
    let blocked = false;
    const delayed = injectedFs({
      rename: async (source, target) => {
        if (target === filePath && !blocked) {
          blocked = true;
          observeRename();
          await renameBlocked;
        }
        return fs.rename(source, target);
      }
    });
    const store = createStore(filePath, { fs: delayed });
    const newKeySave = store.save(settings("first", ""), {
      credentialAction: "set",
      encryptedApiKey: "encrypted:newest-key"
    });
    await renameObserved;
    const laterNonKeySave = store.save(settings("second", ""), { credentialAction: "preserve" });
    releaseRename();
    await Promise.all([newKeySave, laterNonKeySave]);
    const persisted = await readDocument(filePath);
    assert.equal(persisted.model, "second");
    assert.equal(persisted.encryptedApiKey, "encrypted:newest-key");
  }

  async function testRecoveryReadCannotOverwriteLaterSave(root) {
    const filePath = path.join(root, "read-save-overlap", "ai-settings.json");
    const backup = settings("backup", "encrypted:backup-key");
    await writeDocument(filePath, backup);
    await writeDocument(`${filePath}.bak`, backup);
    await fs.writeFile(filePath, "{", "utf8");
    let releaseRecovery;
    const recoveryBlocked = new Promise((resolve) => { releaseRecovery = resolve; });
    let observeRecovery;
    const recoveryObserved = new Promise((resolve) => { observeRecovery = resolve; });
    let blocked = false;
    const delayed = injectedFs({
      rename: async (source, target) => {
        if (target === filePath && !blocked) {
          blocked = true;
          observeRecovery();
          await recoveryBlocked;
        }
        return fs.rename(source, target);
      }
    });
    const store = createStore(filePath, { fs: delayed });
    const recoveryRead = store.read();
    await recoveryObserved;
    const newKeySave = store.save(settings("newer", ""), {
      credentialAction: "set",
      encryptedApiKey: "encrypted:newer-key"
    });
    releaseRecovery();
    await Promise.all([recoveryRead, newKeySave]);
    const persisted = await readDocument(filePath);
    assert.equal(persisted.model, "newer");
    assert.equal(persisted.encryptedApiKey, "encrypted:newer-key");
  }

  async function testWindowsReplaceRetriesAndBoundary(root) {
    const successPath = path.join(root, "windows-retry", "success", "ai-settings.json");
    const original = settings("original");
    await writeDocument(successPath, original);
    await writeDocument(`${successPath}.bak`, original);
    let primaryAttempts = 0;
    const delays = [];
    const retrying = injectedFs({
      rename: async (source, target) => {
        if (target === successPath && primaryAttempts++ < 2) {
          const error = new Error("injected Windows sharing violation");
          error.code = "EBUSY";
          throw error;
        }
        return fs.rename(source, target);
      }
    });
    const successStore = createStore(successPath, {
      fs: retrying,
      platform: "win32",
      replaceRetryDelaysMs: [1, 2],
      sleep: async (delay) => { delays.push(delay); }
    });
    await successStore.save(settings("retried"));
    assert.equal(primaryAttempts, 3);
    assert.deepEqual(delays, [1, 2]);
    assert.equal((await readDocument(successPath)).model, "retried");

    const failurePath = path.join(root, "windows-retry", "failure", "ai-settings.json");
    await writeDocument(failurePath, original);
    await writeDocument(`${failurePath}.bak`, original);
    let failedAttempts = 0;
    const exhausted = injectedFs({
      rename: async (source, target) => {
        if (target === failurePath) {
          failedAttempts += 1;
          const error = new Error("persistent Windows sharing violation");
          error.code = "EPERM";
          throw error;
        }
        return fs.rename(source, target);
      }
    });
    const failureStore = createStore(failurePath, {
      fs: exhausted,
      platform: "win32",
      replaceRetryDelaysMs: [1, 2],
      sleep: async () => undefined
    });
    await expectCode(failureStore.save(settings("never-published")), "EPERM");
    assert.equal(failedAttempts, 3);
    assert.deepEqual(await readDocument(failurePath), original);
    assert.deepEqual(await listTemporaryFiles(path.dirname(failurePath)), []);
  }

  async function testStaleCrashTemporaryCleanup(root) {
    const directory = path.join(root, "stale-cleanup");
    const filePath = path.join(directory, "ai-settings.json");
    const original = settings("clean");
    await writeDocument(filePath, original);
    await writeDocument(`${filePath}.tmp-crashed`, { encryptedApiKey: "encrypted:stale" });
    await writeDocument(`${filePath}.bak.tmp-crashed`, { encryptedApiKey: "encrypted:stale" });
    const store = createStore(filePath);
    assert.equal((await store.read()).model, "clean");
    assert.deepEqual(await listTemporaryFiles(directory), []);
  }

  async function main() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "lyrics-card-ai-settings-"));
    try {
      await testAtomicNewKeyAndBackup(root);
      await testPartialWritePreservesPrimaryAndCleans(root);
      await testRenameFailurePreservesPrimaryAndCleans(root);
      await testTruncatedPrimaryRecoversEncryptedKey(root);
      await testRecoveredKeySurvivesNonKeySave(root);
      await testInvalidRecoveryDoesNotSolidifyFallback(root);
      await testNewKeyRepairsInvalidRecovery(root);
      await testMemoryLastKnownGoodRecovery(root);
      await testOverlappingSavePreservesNewestKey(root);
      await testRecoveryReadCannotOverwriteLaterSave(root);
      await testWindowsReplaceRetriesAndBoundary(root);
      await testStaleCrashTemporaryCleanup(root);
      console.log(JSON.stringify({ ok: true, aiSettingsStoreTests: 13 }, null, 2));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }

  await main();
});

test("electron-font-options", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const { normalizeFontOptions } = require("../../dist-electron/electron/font-options");

  const options = normalizeFontOptions([
    { label: "方正舒体 (TrueType)", family: "FZShuTi", fontWeight: 400, fontStyle: "normal" },
    { label: "思源黑体 Heavy", family: "Source Han Sans SC Heavy", fontWeight: 900, fontStyle: "normal" },
    { label: "Mona Sans 斜体", family: "Mona Sans", fontWeight: 700, fontStyle: "italic" },
    { label: "方正舒体", family: "FZShuTi", fontWeight: 400, fontStyle: "normal" },
    { label: "无效字体", family: "Broken, fallback", fontWeight: 400, fontStyle: "normal" }
  ]);

  assert(options.length === 3, "deduplicates valid mapped font faces and rejects fallback lists");
  assert(options.some((option) => option.label === "方正舒体" && option.family === "FZShuTi"), "maps Chinese labels to CSS families");
  assert(options.some((option) => option.label === "思源黑体 Heavy" && option.fontWeight === 900), "preserves font weight");
  assert(options.some((option) => option.label === "Mona Sans 斜体" && option.fontStyle === "italic"), "preserves italic style");

  console.log(JSON.stringify({ ok: true, electronFontOptions: options.length }, null, 2));

  function assert(condition, message) {
    if (!condition) {
      throw new Error(`Assertion failed: ${message}`);
    }
  }
});

test("electron-font-directory-service", async () => {
  const require = __createRequire(import.meta.url);
  const __filename = __fileURLToPath(import.meta.url);
  const __dirname = __path.dirname(__filename);
  const assert = require("node:assert/strict");
  const { EventEmitter } = require("node:events");
  const {
    DEFAULT_REGISTRY_REFRESH_INTERVAL_MS,
    FONT_SCAN_CANCELLED,
    FONT_SCAN_TIMEOUT,
    FontDirectoryService,
    buildWindowsFontDiscoveryScript,
    createFontSourceWatcher,
    createWindowsFontScanner
  } = require("../../dist-electron/electron/font-directory-service");

  const firstScan = {
    options: [
      { label: "方正舒体 (TrueType)", family: "FZShuTi", fontWeight: 400, fontStyle: "normal" },
      { label: "Arial", family: "Arial", fontWeight: 400, fontStyle: "normal" }
    ],
    sourceDirectories: ["C:\\Windows\\Fonts"]
  };
  const secondScan = {
    options: [
      ...firstScan.options,
      { label: "思源黑体 Heavy", family: "Source Han Sans SC Heavy", fontWeight: 900, fontStyle: "normal" }
    ],
    sourceDirectories: ["C:\\Windows\\Fonts", "C:\\Users\\test\\AppData\\Local\\Microsoft\\Windows\\Fonts"]
  };

  (async () => {
    await testColdAndRepeatedRequests();
    await testConcurrentRequests();
    await testConcurrentFailureAndRetry();
    await testInvalidationAndFailedRefresh();
    await testInvalidationDuringScan();
    await testRegistryOnlyRefreshWithCompleteWatchers();
    await testConservativeRefreshWithoutWatchers();
    await testCancellation();
    await testScannerTimeoutAndCleanup();
    await testScannerShutdownAndCleanup();
    testMissingSourceParentWatcher();
    testPowerShellSourceContract();
    console.log(JSON.stringify({ ok: true, electronFontDirectoryService: 13 }, null, 2));
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

  async function testColdAndRepeatedRequests() {
    let scans = 0;
    const watchers = createWatcherHarness();
    const service = new FontDirectoryService({
      scan: async () => {
        scans += 1;
        return firstScan;
      },
      watch: watchers.watch,
      refreshIntervalMs: 0,
      registryRefreshIntervalMs: 0
    });

    const cold = await service.list();
    const repeated = await Promise.all(Array.from({ length: 5 }, () => service.list()));
    assert.equal(scans, 1, "one cold request scans exactly once and repeated requests stay hot");
    assert.ok(repeated.every((fonts) => fonts === cold), "hot requests reuse the normalized successful snapshot");
    assert.deepEqual(cold.map((font) => font.label), ["方正舒体", "Arial"], "the existing zh-CN sort order is preserved");
    assert.equal(watchers.open.size, 1, "the successful source directory is watched once");
    assert.equal(service.getDiagnostics().hasRefreshTimer, false, "the test can explicitly disable both refresh deadlines");
    service.dispose();
    assert.equal(watchers.closed, 1, "dispose closes the active source watcher");
  }

  async function testConcurrentRequests() {
    let scans = 0;
    const pending = deferred();
    const service = new FontDirectoryService({
      scan: () => {
        scans += 1;
        return pending.promise;
      },
      watch: createWatcherHarness().watch,
      refreshIntervalMs: 0
    });

    const requests = Array.from({ length: 8 }, () => service.list());
    await Promise.resolve();
    assert.equal(scans, 1, "N concurrent cold requests share one physical scan");
    pending.resolve(firstScan);
    const results = await Promise.all(requests);
    assert.ok(results.every((fonts) => fonts === results[0]), "one concurrent batch receives one identical result");
    assert.equal(service.getDiagnostics().coalescedRequests, 7);
    service.dispose();
  }

  async function testConcurrentFailureAndRetry() {
    let scans = 0;
    let rejectFirst;
    const failedScan = new Promise((_resolve, reject) => { rejectFirst = reject; });
    const fallbackOptions = [{ label: "Fallback", family: "Fallback", fontWeight: 400, fontStyle: "normal" }];
    const errors = [];
    const service = new FontDirectoryService({
      scan: () => {
        scans += 1;
        return scans === 1 ? failedScan : Promise.resolve(firstScan);
      },
      fallbackOptions,
      watch: createWatcherHarness().watch,
      refreshIntervalMs: 0,
      onError: (error) => errors.push(error)
    });

    const requests = Array.from({ length: 4 }, () => service.list());
    await Promise.resolve();
    rejectFirst(new Error("simulated PowerShell failure"));
    const failedBatch = await Promise.all(requests);
    assert.equal(scans, 1, "one failed concurrent batch still performs only one scan");
    assert.ok(failedBatch.every((fonts) => fonts === failedBatch[0]), "the failed batch receives one consistent fallback snapshot");
    assert.equal(failedBatch[0][0].family, "Fallback");
    assert.equal(errors.length, 1, "the physical failure is reported once");

    const retried = await service.list();
    assert.equal(scans, 2, "a failed result is never cached and the next request retries");
    assert.equal(retried.length, 2);
    await service.list();
    assert.equal(scans, 2, "the successful retry becomes the cache");
    service.dispose();
  }

  async function testInvalidationAndFailedRefresh() {
    let scans = 0;
    const watchers = createWatcherHarness();
    const service = new FontDirectoryService({
      scan: async () => {
        scans += 1;
        if (scans === 1) return firstScan;
        if (scans === 2) throw new Error("transient refresh failure");
        return secondScan;
      },
      watch: watchers.watch,
      refreshIntervalMs: 0
    });

    const initial = await service.list();
    watchers.emitChange("C:\\Windows\\Fonts");
    const failedRefresh = await service.list();
    assert.equal(scans, 2, "a source change marks the cache dirty and the next request rescans");
    assert.strictEqual(failedRefresh, initial, "a failed refresh can return last-known-good without replacing it");
    const recovered = await service.list();
    assert.equal(scans, 3, "a failed refresh remains dirty and retries again");
    assert.equal(recovered.length, 3, "the retry discovers the changed font source");
    assert.equal(watchers.open.size, 2, "successful refresh watches every reported source directory");
    service.dispose();
    assert.equal(watchers.open.size, 0);
  }

  async function testConservativeRefreshWithoutWatchers() {
    let scans = 0;
    const timers = createTimerHarness();
    const service = new FontDirectoryService({
      scan: async () => {
        scans += 1;
        return scans === 1 ? firstScan : secondScan;
      },
      watch: () => { throw new Error("watch unavailable"); },
      refreshIntervalMs: 25,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });

    await service.list();
    assert.equal(scans, 1);
    assert.equal(timers.pending.size, 1, "a successful scan always has a conservative refresh deadline");
    timers.fireNext();
    const refreshed = await service.list();
    assert.equal(scans, 2, "watcher failure cannot leave a permanently stale cache");
    assert.equal(refreshed.length, 3);
    service.dispose();
    assert.equal(timers.pending.size, 0, "dispose clears the conservative refresh timer");
  }

  async function testInvalidationDuringScan() {
    let scans = 0;
    const pending = deferred();
    const service = new FontDirectoryService({
      scan: () => {
        scans += 1;
        return scans === 1 ? pending.promise : Promise.resolve(secondScan);
      },
      watch: createWatcherHarness().watch,
      refreshIntervalMs: 0
    });

    const firstRequest = service.list();
    await Promise.resolve();
    service.invalidate();
    pending.resolve(firstScan);
    assert.equal((await firstRequest).length, 2, "the in-flight batch receives one internally consistent snapshot");
    assert.equal(service.getDiagnostics().hasCachedResult, false, "a source change during scan never publishes that snapshot as clean");
    assert.equal((await service.list()).length, 3, "the next request rescans after an in-flight invalidation");
    assert.equal(scans, 2);
    service.dispose();
  }

  async function testRegistryOnlyRefreshWithCompleteWatchers() {
    let scans = 0;
    const watchers = createWatcherHarness();
    const timers = createTimerHarness();
    const registeredScan = {
      options: [
        ...firstScan.options,
        { label: "Registry Existing File", family: "Registry Existing File", fontWeight: 400, fontStyle: "normal" }
      ],
      sourceDirectories: firstScan.sourceDirectories
    };
    const styledScan = {
      options: [
        firstScan.options[0],
        { label: "Arial Display Italic", family: "Arial", fontWeight: 500, fontStyle: "italic" }
      ],
      sourceDirectories: firstScan.sourceDirectories
    };
    const recoveredScan = {
      options: [
        ...styledScan.options,
        { label: "Registry Recovery", family: "Registry Recovery", fontWeight: 400, fontStyle: "normal" }
      ],
      sourceDirectories: firstScan.sourceDirectories
    };
    const service = new FontDirectoryService({
      scan: async () => {
        scans += 1;
        if (scans === 1) return firstScan;
        if (scans === 2) return registeredScan;
        if (scans === 3) return firstScan;
        if (scans === 4) return styledScan;
        if (scans === 5) throw new Error("transient registry refresh failure");
        return recoveredScan;
      },
      watch: watchers.watch,
      refreshIntervalMs: 25,
      registryRefreshIntervalMs: 300,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });

    const initial = await service.list();
    const repeated = await Promise.all(Array.from({ length: 5 }, () => service.list()));
    assert.equal(scans, 1, "short repeated requests perform no extra full scan");
    assert.ok(repeated.every((fonts) => fonts === initial), "the hot registry window reuses one snapshot");
    assert.equal(watchers.open.size, 1, "all reported directories are watched");
    assert.equal(timers.pending.size, 1, "complete directory watchers still retain a registry refresh deadline");
    assert.equal(timers.nextDelay(), 300, "registry-only staleness is bounded by the configured deadline");
    assert.equal(timers.unrefCalls, 1, "the registry deadline never keeps the app alive");

    timers.fireNext();
    const registeredBatch = await Promise.all(Array.from({ length: 4 }, () => service.list()));
    assert.equal(scans, 2, "four requests after registry invalidation share one scan process");
    assert.ok(registeredBatch.every((fonts) => fonts === registeredBatch[0]));
    assert.ok(registeredBatch[0].some((font) => font.family === "Registry Existing File"), "registering an existing watched file becomes visible without a file event");

    timers.fireNext();
    const unregistered = await service.list();
    assert.equal(scans, 3);
    assert.equal(unregistered.some((font) => font.family === "Registry Existing File"), false, "registry-only unregistration removes the option");

    timers.fireNext();
    const relabeled = await service.list();
    assert.equal(scans, 4);
    assert.deepEqual(
      relabeled.find((font) => font.family === "Arial"),
      { label: "Arial Display Italic", family: "Arial", fontWeight: 500, fontStyle: "italic" },
      "display-name, weight, and style registry changes replace the cached metadata"
    );

    timers.fireNext();
    const failedRefresh = await service.list();
    assert.equal(scans, 5);
    assert.strictEqual(failedRefresh, relabeled, "a failed registry refresh returns last-known-good without publishing it as clean");
    assert.equal(service.getDiagnostics().dirty, true);
    const recovered = await service.list();
    assert.equal(scans, 6, "the request after a failed registry refresh retries immediately");
    assert.ok(recovered.some((font) => font.family === "Registry Recovery"));
    assert.equal(service.getDiagnostics().refreshDelayMs, 300);
    assert.equal(DEFAULT_REGISTRY_REFRESH_INTERVAL_MS, 300_000, "the production maximum registry cache age is five minutes");

    service.dispose();
    assert.equal(timers.pending.size, 0, "dispose clears the registry refresh deadline");
    assert.equal(watchers.open.size, 0, "dispose closes fully covered directory watchers");
  }

  async function testCancellation() {
    const pending = deferred();
    const cancellation = Object.assign(new Error("cancelled"), { code: FONT_SCAN_CANCELLED });
    const service = new FontDirectoryService({
      scan: () => pending.promise,
      disposeScan: () => pending.reject(cancellation),
      watch: createWatcherHarness().watch,
      refreshIntervalMs: 0
    });

    const request = service.list();
    await Promise.resolve();
    service.dispose();
    await assert.rejects(request, (error) => error === cancellation, "shutdown cancellation is explicit and never converted to fallback");
    await assert.rejects(service.list(), (error) => error.code === FONT_SCAN_CANCELLED, "disposed services reject later requests");
  }

  async function testScannerTimeoutAndCleanup() {
    const timedOutChild = createFakeChild();
    const retryChild = createFakeChild();
    const children = [timedOutChild, retryChild];
    const timers = createTimerHarness();
    const scanner = createWindowsFontScanner({
      platform: "win32",
      spawnProcess: () => children.shift(),
      scanTimeoutMs: 25,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });

    const request = scanner.scan();
    assert.equal(scanner.getDiagnostics().subprocesses, 1);
    timers.fireNext();
    await assert.rejects(request, (error) => error.code === FONT_SCAN_TIMEOUT);
    assert.equal(timedOutChild.killCount, 1, "timeout terminates the PowerShell child");
    assert.equal(timedOutChild.stdout.destroyCount, 1, "timeout destroys the child stdout pipe");
    assert.equal(timedOutChild.stderr.destroyCount, 1, "timeout destroys the child stderr pipe");
    assert.equal(scanner.getDiagnostics().activeProcesses, 0, "timed-out children leave no tracked process handle");

    const retry = scanner.scan();
    retryChild.stdout.emit("data", Buffer.from(JSON.stringify({ options: firstScan.options, sourceDirectories: firstScan.sourceDirectories })));
    retryChild.emit("close", 0);
    assert.equal((await retry).options.length, 2, "a timeout does not prevent a later physical scan from succeeding");
    assert.equal(scanner.getDiagnostics().subprocesses, 2);
    scanner.dispose();
  }

  async function testScannerShutdownAndCleanup() {
    const child = createFakeChild();
    const timers = createTimerHarness();
    const scanner = createWindowsFontScanner({
      platform: "win32",
      spawnProcess: () => child,
      scanTimeoutMs: 25,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });

    const request = scanner.scan();
    scanner.dispose();
    await assert.rejects(request, (error) => error.code === FONT_SCAN_CANCELLED);
    assert.equal(child.killCount, 1, "scanner disposal terminates the active PowerShell child");
    assert.equal(timers.pending.size, 0, "scanner disposal clears the process timeout");
    assert.equal(scanner.getDiagnostics().activeProcesses, 0);
  }

  function testPowerShellSourceContract() {
    const script = buildWindowsFontDiscoveryScript();
    assert.match(script, /HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts/);
    assert.match(script, /HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts/);
    assert.match(script, /PrivateFontCollection/);
    assert.match(script, /InstalledFontCollection/);
    assert.match(script, /GetName\(0x0409\)/, "the English family lookup locale is unchanged");
    assert.match(script, /sourceDirectories/, "the scan reports the directories it actually reads");
  }

  function testMissingSourceParentWatcher() {
    const target = "C:\\Users\\test\\AppData\\Local\\Microsoft\\Windows\\Fonts";
    const parent = "C:\\Users\\test\\AppData\\Local\\Microsoft\\Windows";
    const watched = [];
    let changes = 0;
    const watchFontSource = createFontSourceWatcher({
      exists: (directory) => directory === parent,
      watch: (directory, options, onChange) => {
        watched.push({ directory, options, onChange });
        return { close() {} };
      }
    });

    watchFontSource(target, { persistent: false }, () => { changes += 1; });
    assert.equal(watched[0].directory, parent, "a missing user-font directory watches its nearest existing parent");
    watched[0].onChange("rename", "Unrelated");
    assert.equal(changes, 0, "unrelated parent churn does not invalidate the font cache");
    watched[0].onChange("rename", "Fonts");
    assert.equal(changes, 1, "creating the missing Fonts directory marks the cache dirty");
    watched[0].onChange("rename", null);
    assert.equal(changes, 2, "ambiguous parent events invalidate conservatively");
  }

  function createWatcherHarness() {
    const open = new Map();
    let closed = 0;
    return {
      open,
      get closed() { return closed; },
      watch(directory, _options, onChange) {
        const watcher = new EventEmitter();
        watcher.close = () => {
          if (!open.delete(directory)) return;
          closed += 1;
        };
        open.set(directory, { watcher, onChange });
        return watcher;
      },
      emitChange(directory) {
        const entry = open.get(directory);
        assert.ok(entry, `expected an active watcher for ${directory}`);
        entry.onChange("rename", "font.ttf");
      }
    };
  }

  function createTimerHarness() {
    let nextId = 1;
    let unrefCalls = 0;
    const pending = new Map();
    return {
      pending,
      get unrefCalls() { return unrefCalls; },
      setTimer(callback, delayMs) {
        const timer = { id: nextId++, unref() { unrefCalls += 1; } };
        pending.set(timer.id, { timer, callback, delayMs });
        return timer;
      },
      clearTimer(timer) {
        pending.delete(timer.id);
      },
      fireNext() {
        const entry = pending.values().next().value;
        assert.ok(entry, "expected a pending timer");
        pending.delete(entry.timer.id);
        entry.callback();
      },
      nextDelay() {
        return pending.values().next().value?.delayMs ?? null;
      }
    };
  }

  function createFakeChild() {
    const child = new EventEmitter();
    child.stdout = createFakeStream();
    child.stderr = createFakeStream();
    child.killCount = 0;
    child.unrefCount = 0;
    child.kill = () => { child.killCount += 1; };
    child.unref = () => { child.unrefCount += 1; };
    return child;
  }

  function createFakeStream() {
    const stream = new EventEmitter();
    stream.destroyCount = 0;
    stream.destroy = () => { stream.destroyCount += 1; };
    return stream;
  }

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }
});
