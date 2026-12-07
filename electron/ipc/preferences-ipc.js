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

module.exports = { registerPreferencesIpc };
