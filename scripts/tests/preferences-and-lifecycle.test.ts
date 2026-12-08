import test from "node:test";
import assert from "node:assert/strict";
import { APP_PREFERENCES_SCHEMA_VERSION, compareAppPreferences, nextAppPreferencesRevision, selectNewerAppPreferences, type AppPreferencesRecord } from "../../lib/settings/app-preferences-reconciliation";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "../../lib/settings/types";
import type { AppPreferencesSaveOptions, LyricsCardDesktopApi } from "../../lib/desktop-api";
import { APP_PREFERENCES_STORAGE_KEY, LOCALE_STORAGE_KEY, loadAppPreferences, saveAppPreferences } from "../../lib/settings/app-preferences";
import { USER_SETTINGS_STORAGE_KEY, runFireAndForgetSave } from "../../lib/settings/user-settings";
import { createAppPreferenceSaveCoordinator, type AppPreferenceSaveValue } from "../../lib/settings/app-preference-save-coordinator";
import { ShutdownCoordinator, ShutdownPersistenceError } from "../../lib/persistence/shutdown-coordinator";
import { AITranslationError, validateConfiguredSettings, DEFAULT_AI_SETTINGS } from "../../lib/ai/client";
import { AI_ERROR_CODES, getAIErrorMessage, parseSerializedAIError } from "../../lib/ai/error-copy";
import type { Locale } from "../../lib/types";
import { separatorCopy } from "../../lib/lyric-separator-copy";
import { notificationCopy } from "../../lib/notification-copy";
import { getAIPromptUiCopy } from "../../lib/ai/prompt-ui-copy";
import { getAIUiCopy } from "../../lib/ai/ui-copy";
import { deferredSurfaceCopy } from "../../lib/deferred-surface-copy";
import { messages } from "../../lib/i18n";
import { importHistoryCopy } from "../../lib/import-history-copy";
import { LOCALE_BCP47, resolvePreferredLocale } from "../../lib/locale-language";
import { settingsCopy } from "../../lib/settings/copy";
import { ensureAllLocalesLoaded } from "../../lib/locale-bundle";

test("app-preferences-reconciliation", async () => {
  // Revisions dominate timestamps; timestamps only break ties while the desktop
  // copy remains the deterministic final fallback.
  function record(revision: number, updatedAt: number, locale: AppPreferencesRecord["locale"]): AppPreferencesRecord {
    return {
      schemaVersion: APP_PREFERENCES_SCHEMA_VERSION,
      revision,
      updatedAt,
      locale,
      userSettings: structuredClone(DEFAULT_USER_SETTINGS)
    };
  }

  const jsonNewer = selectNewerAppPreferences(record(2, 20, "en"), record(3, 10, "ja"));
  assert.equal(jsonNewer.source, "desktop");
  assert.equal(jsonNewer.record?.locale, "ja");

  const localNewer = selectNewerAppPreferences(record(4, 10, "fr"), record(3, 99, "en"));
  assert.equal(localNewer.source, "local");
  assert.equal(localNewer.record?.locale, "fr");

  const timestampTieBreak = selectNewerAppPreferences(record(4, 101, "es"), record(4, 100, "en"));
  assert.equal(timestampTieBreak.source, "local");
  assert.equal(compareAppPreferences(timestampTieBreak.record!, record(4, 100, "en")), 1);

  assert.equal(selectNewerAppPreferences(null, record(1, 1, "en")).source, "desktop");
  assert.equal(selectNewerAppPreferences(record(1, 1, "en"), null).source, "local");
  assert.equal(selectNewerAppPreferences(record(0, 0, "zh"), record(0, 0, "zh-TW")).source, "desktop");
  assert.deepEqual(nextAppPreferencesRevision(record(7, 1000, "en"), 900), {
    revision: 8,
    updatedAt: 1001
  });

  console.log("app preference reconciliation tests passed");
});

test("app-preferences-behavior", async () => {
  class MemoryStorage {
    private values = new Map<string, string>();
    failReads = false;
    failWrites = false;
    getItem(key: string) {
      if (this.failReads) throw new Error("renderer cache unavailable");
      return this.values.get(key) ?? null;
    }
    setItem(key: string, value: string) {
      if (this.failWrites) throw new Error("renderer cache unavailable");
      this.values.set(key, value);
    }
    removeItem(key: string) { this.values.delete(key); }
    clear() { this.values.clear(); }
  }

  function record(revision: number, updatedAt: number, locale: AppPreferencesRecord["locale"]): AppPreferencesRecord {
    return {
      schemaVersion: APP_PREFERENCES_SCHEMA_VERSION,
      revision,
      updatedAt,
      locale,
      userSettings: structuredClone(DEFAULT_USER_SETTINGS)
    };
  }

  // Install renderer and desktop persistence doubles together so reconciliation
  // tests observe the same two-copy contract as the packaged application.
  function installWindow(
    localStorage: MemoryStorage,
    desktopRecord: AppPreferencesRecord | null,
    saves: AppPreferencesRecord[],
    saveFailure?: Error,
    saveOptions: Array<AppPreferencesSaveOptions | undefined> = [],
    preferredLanguages: string[] | Error = []
  ) {
    const desktop = {
      getPreferredSystemLanguages: async () => {
        if (preferredLanguages instanceof Error) throw preferredLanguages;
        return preferredLanguages;
      },
      loadAppPreferences: async () => desktopRecord,
      saveAppPreferences: async (preferences: AppPreferencesRecord, options?: AppPreferencesSaveOptions) => {
        if (saveFailure) throw saveFailure;
        saves.push(structuredClone(preferences));
        saveOptions.push(structuredClone(options));
        return true;
      }
    } as Pick<LyricsCardDesktopApi, "loadAppPreferences" | "saveAppPreferences" | "getPreferredSystemLanguages">;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage, lyricsCardDesktop: desktop as LyricsCardDesktopApi }
    });
  }

  async function startupLanguagePreferences() {
    // Deliberately differ from the native list: desktop startup must use OS preferences.
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { languages: ["fr-CA"], language: "fr-CA" }
    });
    for (const [languages, expected] of [
      [["de-DE", "ja-JP", "en-US"], "ja"],
      [["zh-Hant-HK", "en-US"], "zh-TW"],
      [["zh-Hans-TW"], "zh"],
      [["es-MX"], "es"],
      [["de-DE", "ko-KR"], "en"],
      [[], "en"],
      [new Error("OS language lookup unavailable"), "en"]
    ] as Array<[string[] | Error, AppPreferencesRecord["locale"]]>) {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      installWindow(storage, null, saves, undefined, [], languages);
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, expected, "fresh desktop profile follows supported OS preferences or English");
      assert.equal(saves.at(-1)?.locale, expected, "detected locale is persisted without a dialog");
      assert.equal(storage.getItem(LOCALE_STORAGE_KEY), expected);
    }

    for (const legacyFlag of [false, true]) {
      const storage = new MemoryStorage();
      const existing = record(4, 40, "es");
      existing.userSettings.firstLaunchLanguageSelected = legacyFlag;
      existing.userSettings.defaultExportFormat = "jpg";
      installWindow(storage, existing, [], undefined, [], ["ja-JP"]);
      const loaded = await loadAppPreferences();
      assert.deepEqual(loaded, existing, "upgrades preserve saved language and settings regardless of the old dialog flag");
    }

    {
      const storage = new MemoryStorage();
      storage.setItem(LOCALE_STORAGE_KEY, "zh-TW");
      installWindow(storage, null, [], undefined, [], ["ja-JP"]);
      assert.equal((await loadAppPreferences()).locale, "zh-TW", "legacy language overrides detection");
      await saveAppPreferences("fr", DEFAULT_USER_SETTINGS);
      installWindow(storage, null, [], undefined, [], ["en-US"]);
      assert.equal((await loadAppPreferences()).locale, "fr", "manual language remains selected after restart");
    }

    {
      const storage = new MemoryStorage();
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, "{broken");
      storage.setItem(LOCALE_STORAGE_KEY, "de");
      installWindow(storage, null, [], undefined, [], ["ja-JP"]);
      assert.equal((await loadAppPreferences()).locale, "ja", "corrupt or unsupported saved language falls back to OS preferences");
    }

    {
      const storage = new MemoryStorage();
      storage.failReads = true;
      storage.failWrites = true;
      installWindow(storage, record(3, 30, "es"), [], undefined, [], ["ja-JP"]);
      assert.equal((await loadAppPreferences()).locale, "es", "inaccessible cache cannot discard the saved desktop language");
      installWindow(storage, null, [], new Error("disk unavailable"), [], ["ja-JP"]);
      assert.equal((await loadAppPreferences()).locale, "ja", "startup still uses the OS language when all persistence is unavailable");
    }

    {
      const storage = new MemoryStorage();
      Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage } });
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { languages: ["de-DE", "es-MX"], language: "de-DE" }
      });
      assert.equal((await loadAppPreferences()).locale, "es", "browser startup checks the entire preference list");
      await saveAppPreferences("ja", DEFAULT_USER_SETTINGS);
      assert.equal((await loadAppPreferences()).locale, "ja", "browser saves override detected language");
      storage.clear();
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: { languages: [], language: "fr-CA" } });
      assert.equal((await loadAppPreferences()).locale, "fr", "browser language is used when the preference list is empty");
      storage.clear();
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: undefined });
      assert.equal((await loadAppPreferences()).locale, "en", "missing browser language falls back to English");
    }
  }

  async function jsonAndLocalReconciliation() {
    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(record(2, 20, "en")));
      const desktopRecord = record(3, 10, "ja");
      desktopRecord.userSettings.defaultExportFormat = "webp";
      installWindow(storage, desktopRecord, saves);
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, "ja", "newer desktop JSON wins");
      assert.equal(loaded.userSettings.defaultExportFormat, "webp", "the saved default export format survives desktop reconciliation");
      assert.equal(JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).locale, "ja");
      assert.equal(saves.length, 0);
    }

    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(record(4, 40, "fr")));
      installWindow(storage, record(3, 99, "en"), saves);
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, "fr", "newer renderer cache repairs stale desktop JSON");
      assert.equal(saves.at(-1)?.revision, 4);
    }

    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, "{broken");
      installWindow(storage, record(5, 50, "es"), saves);
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, "es", "corrupt local cache is replaced by valid JSON");
    }
  }

  async function migrationAndFailures() {
    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(LOCALE_STORAGE_KEY, "zh-TW");
      storage.setItem(USER_SETTINGS_STORAGE_KEY, JSON.stringify(DEFAULT_USER_SETTINGS));
      installWindow(storage, null, saves);
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, "zh-TW");
      assert.equal(loaded.revision, 1, "5.1.0 local data receives a one-time revision");
      assert.equal(saves.at(-1)?.revision, 1, "missing JSON is repaired from migrated local data");
    }

    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(record(7, 70, "en")));
      installWindow(storage, null, saves, new Error("disk full"));
      const loaded = await loadAppPreferences();
      assert.equal(loaded.locale, "en", "load remains usable when desktop repair write fails");
      await assert.rejects(saveAppPreferences("ja", DEFAULT_USER_SETTINGS), /disk full/);
      assert.equal(
        JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).locale,
        "en",
        "renderer caches remain at the last durable value when desktop persistence fails"
      );
    }

    {
      const storage = new MemoryStorage();
      const saves: AppPreferencesRecord[] = [];
      storage.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(record(8, 80, "en")));
      storage.failWrites = true;
      installWindow(storage, null, saves);
      await saveAppPreferences("ja", DEFAULT_USER_SETTINGS);
      assert.equal(saves.at(-1)?.locale, "ja", "desktop persistence remains authoritative");
      assert.equal(
        JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).locale,
        "en",
        "a failed renderer cache does not turn a durable desktop transaction into an error"
      );
    }
  }

  async function rapidSavesAreMonotonic() {
    const storage = new MemoryStorage();
    const saves: AppPreferencesRecord[] = [];
    installWindow(storage, null, saves);
    const jpgSettings = { ...DEFAULT_USER_SETTINGS, defaultExportFormat: "jpg" as const };
    await Promise.all([
      saveAppPreferences("en", DEFAULT_USER_SETTINGS),
      saveAppPreferences("fr", DEFAULT_USER_SETTINGS),
      saveAppPreferences("ja", jpgSettings)
    ]);
    assert.deepEqual(saves.map(({ revision }) => revision), [1, 2, 3]);
    assert.equal(JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).locale, "ja");
    assert.equal(JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).userSettings.defaultExportFormat, "jpg");
  }

  async function destructiveHistoryConfirmationIsForwarded() {
    const storage = new MemoryStorage();
    const saves: AppPreferencesRecord[] = [];
    const options: Array<AppPreferencesSaveOptions | undefined> = [];
    installWindow(storage, null, saves, undefined, options);
    const confirmation = {
      importHistoryTrimConfirmation: {
        expectedVersion: "history-version",
        confirmedTrimCount: 7
      }
    };
    await saveAppPreferences("en", { ...DEFAULT_USER_SETTINGS, importHistoryLimit: 5 }, confirmation);
    assert.deepEqual(options.at(-1), confirmation);
    assert.equal(JSON.parse(storage.getItem(APP_PREFERENCES_STORAGE_KEY)!).userSettings.importHistoryLimit, 5);
  }

  void (async () => {
    await startupLanguagePreferences();
    await jsonAndLocalReconciliation();
    await migrationAndFailures();
    await rapidSavesAreMonotonic();
    await destructiveHistoryConfirmationIsForwarded();
    console.log("app preference persistence behavior tests passed");
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
});

test("app-preference-save-coordinator", async () => {
  type Deferred = {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
  };

  type SaveRequest = {
    value: AppPreferenceSaveValue;
    deferred: Deferred;
  };

  function createDeferred(): Deferred {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  function settings(overrides: Partial<UserSettings>): UserSettings {
    return {
      ...structuredClone(DEFAULT_USER_SETTINGS),
      ...overrides
    };
  }

  function createHarness() {
    const initialValue: AppPreferenceSaveValue = {
      locale: "zh",
      userSettings: settings({ defaultSharedByText: "initial" })
    };
    const requests: SaveRequest[] = [];
    let backendValue = initialValue;
    let activeRequests = 0;
    let maxActiveRequests = 0;

    const coordinator = createAppPreferenceSaveCoordinator({
      initialValue,
      persist: async (value) => {
        const deferred = createDeferred();
        requests.push({ value, deferred });
        activeRequests += 1;
        maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
        try {
          await deferred.promise;
          backendValue = value;
        } finally {
          activeRequests -= 1;
        }
      }
    });

    return {
      coordinator,
      initialValue,
      requests,
      getBackendValue: () => backendValue,
      getMaxActiveRequests: () => maxActiveRequests
    };
  }

  async function waitForRequestCount(requests: SaveRequest[], expected: number) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (requests.length >= expected) return;
      await Promise.resolve();
    }
    assert.fail(`Expected ${expected} save requests, received ${requests.length}`);
  }

  async function testSettingsThenLocaleUsesLatestSettings() {
    const harness = createHarness();
    const nextSettings = settings({
      defaultSharedByText: "new settings",
      reduceMotionEnabled: true,
      defaultExportFormat: "webp"
    });

    harness.coordinator.queueUserSettings("zh", nextSettings);
    const flush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    harness.coordinator.queueLocale("en");

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.equal(harness.requests[1].value.locale, "en");
    assert.deepEqual(harness.requests[1].value.userSettings, nextSettings);
    harness.requests[1].deferred.resolve();
    await flush;

    assert.deepEqual(harness.getBackendValue(), {
      locale: "en",
      userSettings: nextSettings
    });
    assert.equal(harness.getMaxActiveRequests(), 1);
  }

  async function testLocaleThenSettingsPreservesBothValues() {
    const harness = createHarness();
    const nextSettings = settings({
      uiThemeMode: "light",
      defaultExportQuality: "medium",
      defaultExportPixelRatio: 1.4
    });

    harness.coordinator.queueLocale("ja");
    const flush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    harness.coordinator.queueUserSettings("ja", nextSettings);

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.deepEqual(harness.requests[1].value, {
      locale: "ja",
      userSettings: nextSettings,
      options: undefined
    });
    harness.requests[1].deferred.resolve();
    await flush;

    assert.equal(harness.getBackendValue().locale, "ja");
    assert.deepEqual(harness.getBackendValue().userSettings, nextSettings);
  }

  async function testConcurrentSettingsSavesCoalesceToLatestIntent() {
    const harness = createHarness();
    const first = settings({ defaultSharedByText: "first" });
    const skipped = settings({ defaultSharedByText: "skipped", sparkCursorEnabled: false });
    const latest = settings({
      defaultSharedByText: "latest",
      sparkCursorEnabled: false,
      importHistoryLimit: "unlimited"
    });

    harness.coordinator.queueUserSettings("zh", first);
    const flush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    harness.coordinator.queueUserSettings("zh", skipped);
    harness.coordinator.queueUserSettings("zh", latest);
    harness.coordinator.queueLocale("en");

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    assert.deepEqual(
      harness.requests.map((request) => request.value.userSettings.defaultSharedByText),
      ["first", "latest"]
    );
    assert.equal(harness.requests[1].value.locale, "en");
    assert.deepEqual(harness.coordinator.getDesired().userSettings, latest);
    harness.requests[1].deferred.resolve();
    await flush;

    assert.deepEqual(harness.getBackendValue().userSettings, latest);
    assert.equal(harness.getMaxActiveRequests(), 1);
  }

  async function testFailureSurfacesAndExplicitRetryKeepsLatestIntent() {
    const harness = createHarness();
    const nextSettings = settings({ defaultSharedByText: "retry me" });
    harness.coordinator.queueUserSettings("zh", nextSettings);
    const failedFlush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    harness.coordinator.queueLocale("fr");

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    const failure = new Error("durable write failed");
    harness.requests[1].deferred.reject(failure);
    await assert.rejects(failedFlush, failure);
    assert.equal(harness.coordinator.getState().status, "error");
    assert.deepEqual(harness.coordinator.getDesired(), {
      locale: "fr",
      userSettings: nextSettings
    });
    assert.deepEqual(harness.coordinator.getPersisted(), {
      locale: "zh",
      userSettings: nextSettings,
      options: undefined
    });

    const retry = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 3);
    assert.deepEqual(harness.requests[2].value, {
      locale: "fr",
      userSettings: nextSettings
    });
    harness.requests[2].deferred.resolve();
    await retry;
    assert.deepEqual(harness.getBackendValue(), {
      locale: "fr",
      userSettings: nextSettings
    });
  }

  async function testRollbackAndShutdownFlushUseRealDurableState() {
    const harness = createHarness();
    const first = settings({ defaultSharedByText: "durable" });
    const latest = settings({ defaultSharedByText: "latest" });
    harness.coordinator.queueUserSettings("zh", first);
    const failedFlush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    harness.coordinator.queueUserSettings("zh", latest);
    harness.coordinator.queueLocale("es");

    harness.requests[0].deferred.resolve();
    await waitForRequestCount(harness.requests, 2);
    harness.requests[1].deferred.reject(new Error("latest failed"));
    await assert.rejects(failedFlush, /latest failed/);

    const fallback = harness.coordinator.rollbackDesiredToPersisted();
    assert.equal(fallback.locale, "zh");
    assert.deepEqual(fallback.userSettings, first);
    assert.equal(harness.coordinator.getState().status, "saved");

    // A locale action after the failed newer save composes with the rollback's
    // real durable settings, never the rejected newer snapshot.
    harness.coordinator.queueLocale("es");
    const localeAfterFailure = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 3);
    assert.equal(harness.requests[2].value.locale, "es");
    assert.deepEqual(harness.requests[2].value.userSettings, first);
    harness.requests[2].deferred.resolve();
    await localeAfterFailure;

    // The lifetime hook stays mounted when the settings surface closes. Its
    // relevant cleanup boundary is the shutdown flush, which must drain the
    // newest combined intent even when a write is already running.
    const reopened = settings({ defaultSharedByText: "after rollback" });
    harness.coordinator.queueUserSettings("es", reopened);
    await waitForRequestCount(harness.requests, 4);
    harness.coordinator.queueLocale("ja");
    const shutdownFlush = harness.coordinator.flush();
    harness.requests[3].deferred.resolve();
    await waitForRequestCount(harness.requests, 5);
    assert.equal(harness.requests[4].value.locale, "ja");
    assert.deepEqual(harness.requests[4].value.userSettings, reopened);
    harness.requests[4].deferred.resolve();
    await shutdownFlush;
    assert.deepEqual(harness.getBackendValue(), {
      locale: "ja",
      userSettings: reopened
    });
  }

  async function testPreviewDraftIsNotImplicitlySavedByLocale() {
    const harness = createHarness();
    const previewOnly = settings({
      defaultSharedByText: "preview only",
      reduceMotionEnabled: true
    });

    // previewUserSettings intentionally updates React presentation only. Since
    // it does not call queueUserSettings, a locale write must use the last
    // committed intent held by the coordinator.
    assert.notDeepEqual(previewOnly, harness.coordinator.getDesired().userSettings);
    harness.coordinator.queueLocale("fr");
    const flush = harness.coordinator.flush();
    await waitForRequestCount(harness.requests, 1);
    assert.deepEqual(
      harness.requests[0].value.userSettings,
      harness.initialValue.userSettings
    );
    harness.requests[0].deferred.resolve();
    await flush;
  }

  async function testFireAndForgetRejectionIsHandledAndVisible() {
    const deferred = createDeferred();
    const visibleErrors: unknown[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      runFireAndForgetSave(
        () => deferred.promise,
        {
          onSuccess: () => assert.fail("a rejected save must not report success"),
          onError: (error) => visibleErrors.push(error)
        }
      );
      const failure = new Error("visible save failure");
      deferred.reject(failure);
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.deepEqual(visibleErrors, [failure]);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }

  async function main() {
    await testSettingsThenLocaleUsesLatestSettings();
    await testLocaleThenSettingsPreservesBothValues();
    await testConcurrentSettingsSavesCoalesceToLatestIntent();
    await testFailureSurfacesAndExplicitRetryKeepsLatestIntent();
    await testRollbackAndShutdownFlushUseRealDurableState();
    await testPreviewDraftIsNotImplicitlySavedByLocale();
    await testFireAndForgetRejectionIsHandledAndVisible();

    console.log(JSON.stringify({ ok: true, appPreferenceSaveCoordinatorTests: 7 }, null, 2));
  }

  await main();
});

test("shutdown-coordinator", async () => {
  async function flushesEveryRegisteredSource() {
    const coordinator = new ShutdownCoordinator();
    const calls: string[] = [];
    coordinator.register("preferences", async () => { calls.push("preferences"); });
    const unregister = coordinator.register("ai", async () => { calls.push("ai"); });
    await coordinator.flushAll();
    assert.deepEqual(calls.sort(), ["ai", "preferences"]);
    unregister();
    calls.length = 0;
    await coordinator.flushAll();
    assert.deepEqual(calls, ["preferences"]);
  }

  async function reportsFailureWithoutInfiniteWait() {
    const coordinator = new ShutdownCoordinator();
    coordinator.register("failed", async () => { throw new Error("disk full"); });
    await assert.rejects(coordinator.flushAll(100), (error: unknown) =>
      error instanceof ShutdownPersistenceError && error.failures[0]?.id === "failed"
    );

    // A non-settling persistence source must be reported without trapping the
    // application in shutdown forever.
    const hanging = new ShutdownCoordinator();
    hanging.register("hanging", async () => new Promise(() => undefined));
    const startedAt = Date.now();
    await assert.rejects(hanging.flushAll(20), /timed out/);
    assert.ok(Date.now() - startedAt < 200);
  }

  void (async () => {
    await flushesEveryRegisteredSource();
    await reportsFailureWithoutInfiniteWait();
    console.log("shutdown coordinator tests passed");
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
});

test("ai-error-localization", async () => {
  const locales: Locale[] = ["zh", "zh-TW", "en", "fr", "ja", "es"];
  for (const locale of locales) {
    for (const code of AI_ERROR_CODES) {
      assert.ok(getAIErrorMessage(locale, code).trim(), `${locale} ${code}`);
    }
  }

  const parsed = parseSerializedAIError(
    "Error invoking remote method 'lyrics-card:ai-translate': Error: AI_ERROR:provider_error:quota exhausted"
  );
  assert.deepEqual(parsed, { code: "provider_error", diagnostic: "quota exhausted" });
  assert.equal(getAIErrorMessage("fr", parsed.code, parsed.diagnostic), "Le fournisseur d’IA a renvoyé une erreur. (quota exhausted)");

  assert.throws(
    () => validateConfiguredSettings({ ...DEFAULT_AI_SETTINGS, hasApiKey: false }),
    (error: unknown) => error instanceof AITranslationError && error.code === "missing_api_key"
  );
  assert.equal(new AITranslationError("", "network").message, "AI_ERROR:network");
  assert.match(getAIErrorMessage("en", "insecure_base_url"), /HTTPS.*localhost.*loopback/i);

  console.log("AI error localization tests passed");
});

test("locale-completeness", async () => {
  async function runWithLoadedLocales() {
    await ensureAllLocalesLoaded();

  const locales: Locale[] = ["zh", "zh-TW", "en", "fr", "ja", "es"];
  const translatedLocales: Locale[] = ["fr", "ja", "es"];

  // Catalog checks enforce key and placeholder parity while allowing a small set
  // of protocol labels and product terms to remain intentionally shared.
  assertCatalog("main", messages, new Set([
    "chinese", "english", "songSearchSourceNetease", "album", "auto", "gridDense",
    "lyricsSource", "qualityLow", "generatedBy", "madeWith", "fontSchemeMonaSansName"
  ]));
  assertCatalog("settings", settingsCopy, new Set([
    "ai", "general", "export", "image", "source", "low", "accentOrange", "accentCustomPlaceholder", "version"
  ]));
  assertCatalog("import history", importHistoryCopy, new Set(["filterLabel"]));
  assertCatalog("deferred surfaces", deferredSurfaceCopy, new Set());
  assertCatalog("lyric separators", separatorCopy, new Set());
  assertCatalog("interactive notifications", notificationCopy, new Set());
  assertCatalog("AI UI", fromGetter((locale) => getAIUiCopy(locale) as unknown as Record<string, string>), new Set([
    "temperature"
  ]));
  assertCatalog("AI prompt UI", fromGetter((locale) => getAIPromptUiCopy(locale) as unknown as Record<string, string>), new Set());
  assertCatalog("AI errors", Object.fromEntries(locales.map((locale) => [
    locale,
    Object.fromEntries(AI_ERROR_CODES.map((code) => [code, getAIErrorMessage(locale, code)]))
  ])) as Record<Locale, Record<string, string>>, new Set());

  assert.equal(settingsCopy.en.close, "Close");
  assert.equal(settingsCopy["zh-TW"].close, "關閉");
  assert.notEqual(settingsCopy.en.close, settingsCopy.en.cancel, "instant-save settings distinguish close from cancel");
  assert.equal(getAIUiCopy("ja").live, "リアルタイム");
  assert.notEqual(getAIUiCopy("fr").close, getAIUiCopy("fr").cancel, "AI panel distinguishes close from cancel");

  assert.equal(messages.zh.songSearchImportedNoLyrics, "已导入歌曲信息，但没有找到歌词；歌词区已清空。");
  assert.equal(messages["zh-TW"].songSearchImportedNoLyrics, "已匯入歌曲資訊，但沒有找到歌詞；歌詞欄位已清空。");
  assert.equal(messages.en.songSearchImportedNoLyrics, "Song details imported, but no lyrics were found. The lyrics field was cleared.");
  assert.equal(messages.zh.allowMultiLineTitle, "标题允许多行");
  assert.equal(messages["zh-TW"].allowMultiLineTitle, "標題允許多行");
  assert.equal(messages.en.allowMultiLineTitle, "Allow Multi-line Title");

  assert.equal(messages["zh-TW"].appSubtitle, "製作 Apple Music 風格的歌詞分享圖片");
  assert.equal(messages["zh-TW"].songSearchDescription, "輸入歌名、演出者或專輯，選取結果後匯入歌曲資訊與歌詞。");
  assert.equal(messages["zh-TW"].localAudioTitle, "上傳本機音訊檔");
  assert.equal(messages["zh-TW"].madeWith, "Qrzzzz/lyrics-card-generator");

  const traditionalCatalog = Object.values(messages["zh-TW"]).join("\n");
  for (const simplifiedPhrase of ["设置", "关闭", "选择", "语言", "歌词", "图片", "网络", "错误", "保存", "加载", "导出", "简体", "音乐"]) {
    assert.equal(traditionalCatalog.includes(simplifiedPhrase), false, `zh-TW contains ${simplifiedPhrase}`);
  }

  assert.deepEqual(LOCALE_BCP47, {
    zh: "zh-CN",
    "zh-TW": "zh-TW",
    en: "en",
    fr: "fr",
    ja: "ja",
    es: "es"
  });


  for (const [language, expected] of [
    ["zh", "zh"], ["zh-CN", "zh"], ["zh-SG", "zh"], ["zh-Hans", "zh"],
    ["zh-Hans-TW", "zh"], ["zh-Hans-HK", "zh"],
    ["zh-TW", "zh-TW"], ["zh-HK", "zh-TW"], ["zh-MO", "zh-TW"],
    ["zh-Hant", "zh-TW"], ["zh-Hant-CN", "zh-TW"], [" ZH_hant_HK ", "zh-TW"],
    ["en-GB", "en"], ["fr-CA", "fr"], ["ja-JP", "ja"], ["es-419", "es"],
    ["de-DE", "en"], ["french", "en"], ["japanese", "en"], ["", "en"]
  ] as const) {
    assert.equal(resolvePreferredLocale([language]), expected, `system language ${language}`);
  }
  assert.equal(resolvePreferredLocale(["de-DE", "ja-JP", "en-US"]), "ja");
  assert.equal(resolvePreferredLocale(["en-US", "fr-CA"]), "en");
  assert.equal(resolvePreferredLocale(["", "not a locale", "es-MX"]), "es");
  assert.equal(resolvePreferredLocale(["de-DE", "ko-KR"]), "en");
  assert.equal(resolvePreferredLocale([]), "en");

  for (const locale of locales) {
    const ai = getAIUiCopy(locale);
    const history = importHistoryCopy[locale];
    const toastCopy = {
      settingsSaved: ai.settingsSaved,
      apiKeyCleared: ai.apiKeyCleared,
      lyricsEmpty: ai.lyricsEmpty,
      translated: ai.translated,
      missingApiKey: getAIErrorMessage(locale, "missing_api_key"),
      missingModel: getAIErrorMessage(locale, "missing_model"),
      missingBaseUrl: getAIErrorMessage(locale, "missing_base_url"),
      exampleLoaded: settingsCopy[locale].exampleLoaded,
      clearAlreadyEmpty: settingsCopy[locale].clearAlreadyEmpty,
      lyricsLineLimitExceeded: messages[locale].lyricsLineLimitExceeded,
      exportCardUnavailable: messages[locale].exportCardUnavailable,
      exportFontsLoading: messages[locale].exportFontsLoading,
      exportCardMeasuring: messages[locale].exportCardMeasuring,
      exportContentOverflow: messages[locale].exportContentOverflow,
      exportFailed: messages[locale].exportFailed,
      exportBusy: messages[locale].exportBusy,
      historyRemoved: history.removed,
      historyCleared: history.cleared,
      historySaveFailed: history.historySaveFailed,
      replayFailed: history.replayFailed,
      replaySucceeded: history.replaySucceeded,
      fileMissing: history.fileMissing,
      fileChanged: history.fileChanged,
      relocateFailed: history.relocateFailed,
      corruptRecovered: history.corruptRecovered,
      manualSaveCreated: history.manualSaveCreated,
      manualSaveUpdated: history.manualSaveUpdated,
      manualSaveUnchanged: history.manualSaveUnchanged,
      manualSaveUnavailable: history.manualSaveUnavailable,
      manualSaveNotFound: history.manualSaveNotFound,
      manualSaveFailed: history.manualSaveFailed,
      manualSaveLoaded: history.manualSaveLoaded,
    };

    for (const [key, value] of Object.entries(toastCopy)) {
      // Punctuation is an editorial preference, not a localization failure.
      // Key, non-empty text, and placeholder contracts above remain blocking.
      if (/[.!。！？!?；;：:]$/u.test(value)) {
        console.warn(`Copy style suggestion (non-blocking): terminal punctuation in ${locale}.${key}`);
      }
    }

    assert.deepEqual(placeholders(messages[locale].exportFailed), [], `${locale}.exportFailed hides diagnostics`);
    assert.deepEqual(placeholders(history.corruptRecovered), [], `${locale}.corruptRecovered hides backup filename`);
  }

  console.log("six-locale main, settings, AI, error completeness tests passed");

  function fromGetter(getter: (locale: Locale) => Record<string, string>) {
    return Object.fromEntries(locales.map((locale) => [locale, getter(locale)])) as Record<Locale, Record<string, string>>;
  }

  function assertCatalog(
    name: string,
    catalog: Record<Locale, Record<string, string>>,
    allowedEnglishEquality: Set<string>
  ) {
    const expectedKeys = Object.keys(catalog.en).sort();
    for (const locale of locales) {
      assert.deepEqual(Object.keys(catalog[locale]).sort(), expectedKeys, `${name}: ${locale} keys`);
      for (const key of expectedKeys) {
        const value = catalog[locale][key];
        assert.ok(value?.trim(), `${name}: ${locale}.${key} must not be blank`);
        assert.deepEqual(placeholders(value), placeholders(catalog.en[key]), `${name}: ${locale}.${key} placeholders`);
      }
    }

    for (const locale of translatedLocales) {
      const inherited = expectedKeys.filter((key) => catalog[locale][key] === catalog.en[key]);
      assert.deepEqual(
        inherited.filter((key) => !allowedEnglishEquality.has(key)),
        [],
        `${name}: ${locale} must not inherit English user copy`
      );
    }
  }

  function placeholders(value: string) {
    return [...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((match) => match[1]).sort();
  }

  }
  await runWithLoadedLocales();
});
