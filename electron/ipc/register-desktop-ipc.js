const { registerWindowIpc } = require("./window-ipc");
const { registerImportHistoryIpc } = require("./import-history-ipc");

function historyLimitRank(limit) {
  if (limit === "unlimited") return Number.POSITIVE_INFINITY;
  if (limit === "none") return 0;
  return Number(limit);
}

function registerPreferencesIpc({
  handle,
  app,
  process,
  readAppPreferences,
  normalizeStoredPreferences,
  normalizeImportHistoryLimit,
  importHistoryStore,
  trackImportHistoryMutation,
  enqueueAppPreferencesWrite,
  getSystemFontDirectoryService
}) {
  const persistPreferences = async (preferences) => {
    const persisted = await enqueueAppPreferencesWrite(preferences);
    if (
      persisted?.revision !== preferences.revision ||
      persisted?.updatedAt !== preferences.updatedAt
    ) {
      /** @type {NodeJS.ErrnoException} */
      const error = new Error("stale_app_preferences");
      error.code = "stale_app_preferences";
      throw error;
    }
    return persisted;
  };

  handle("lyrics-card:preferred-system-languages", () => app.getPreferredSystemLanguages());
  handle("lyrics-card:app-preferences-load", () => readAppPreferences());
  handle("lyrics-card:app-preferences-save", async (_event, input, options) => {
    const preferences = normalizeStoredPreferences(input);
    if (!preferences) return false;
    const nextLimit = normalizeImportHistoryLimit(preferences.userSettings?.importHistoryLimit);
    const currentPreferences = await readAppPreferences();
    const currentLimit = normalizeImportHistoryLimit(currentPreferences?.userSettings?.importHistoryLimit);

    if (historyLimitRank(nextLimit) < historyLimitRank(currentLimit)) {
      await trackImportHistoryMutation(async () => {
        await importHistoryStore.applyLimitTransaction(
          nextLimit,
          options?.importHistoryTrimConfirmation,
          () => persistPreferences(preferences)
        );
      });
    } else {
      // Ordinary settings and limit increases do not wait behind history mutations.
      await persistPreferences(preferences);
    }
    return true;
  });

  handle("lyrics-card:list-system-fonts", async () => {
    if (process.platform !== "win32") return [];
    return getSystemFontDirectoryService().list();
  });
}

function registerSystemIpc({
  handle,
  shell,
  parseAllowedExternalUrl,
  createClipboardImageWriter,
  nativeImage,
  clipboard,
  getImageDownloadMonitor,
  createSupportAddressCopier
}) {
  handle("lyrics-card:open-external", async (_event, targetUrl) => {
    const parsed = parseAllowedExternalUrl(targetUrl);
    if (!parsed) return false;
    await shell.openExternal(parsed.toString());
    return true;
  });

  handle("lyrics-card:clipboard-write-image", createClipboardImageWriter(nativeImage, clipboard));
  handle("lyrics-card:image-download-prepare", (_event, id, fileName, url) => getImageDownloadMonitor()?.prepare(id, fileName, url) ?? false);
  handle("lyrics-card:copy-support-address", createSupportAddressCopier(clipboard));
}

function registerDesktopIpc(dependencies) {
  const { ipcMain, assertTrustedIpcEvent, getMainWindow, getLocalAppUrl, aiService } = dependencies;
  const registerHandle = (channel, assertEvent, handler) => ipcMain.handle(channel, (event, ...args) => {
    assertEvent(event);
    return handler(event, ...args);
  });
  // All desktop channels share the same current-window, top-frame, same-origin boundary.
  const handle = (channel, handler) => registerHandle(
    channel,
    (event) => assertTrustedIpcEvent(event, getMainWindow(), getLocalAppUrl()),
    handler
  );

  registerWindowIpc({ ...dependencies, handle });
  registerPreferencesIpc({ ...dependencies, handle });
  registerSystemIpc({ ...dependencies, handle });
  registerImportHistoryIpc({ ...dependencies, handle });
  aiService.register(handle);
}

module.exports = { registerDesktopIpc, registerPreferencesIpc, registerSystemIpc };
