const { z } = require("zod");

const StoredPreferencesSchema = z.object({
  locale: z.enum(["zh", "zh-TW", "en", "fr", "ja", "es"]),
  userSettings: z.record(z.string(), z.unknown()),
  revision: z.unknown().optional(),
  updatedAt: z.unknown().optional()
});

function normalizeStoredPreferences(input) {
  const parsed = StoredPreferencesSchema.safeParse(input);
  if (!parsed.success) return null;
  const { locale, userSettings, revision, updatedAt } = parsed.data;
  // Rebuild the persisted envelope so callers never retain unknown top-level metadata.
  return {
    schemaVersion: 2,
    revision: typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    updatedAt: typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt >= 0 ? updatedAt : 0,
    locale,
    userSettings
  };
}

module.exports = { normalizeStoredPreferences };
