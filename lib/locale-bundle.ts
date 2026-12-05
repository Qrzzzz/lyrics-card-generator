const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "@/lib/types";
import { loadMainMessages } from "@/lib/i18n";
import { loadSettingsCopy } from "@/lib/settings/copy";
import { loadLyricsWorkspaceCopy } from "@/components/editor/lyrics-workspace-copy";
import { loadImportHistoryCopy } from "@/lib/import-history-copy";
import { loadAIUiCopy } from "@/lib/ai/ui-copy";

const loadedLocales = new Set<Locale>(["en"]);
const pendingLocaleLoads = new Map<Locale, Promise<void>>();
const listeners = new Set<() => void>();
let bundleVersion = 0;

function notifyListeners() {
  bundleVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

export function isLocaleLoaded(locale: Locale): boolean {
  return loadedLocales.has(locale);
}

export function getLocaleBundleVersion(): number {
  return bundleVersion;
}

export function subscribeLocaleBundle(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  const inflight = pendingLocaleLoads.get(locale);
  if (inflight) return inflight;

  const task = Promise.all([
    loadMainMessages(locale),
    loadSettingsCopy(locale),
    loadLyricsWorkspaceCopy(locale),
    loadImportHistoryCopy(locale),
    loadAIUiCopy(locale)
  ]).then(() => {
    loadedLocales.add(locale);
    pendingLocaleLoads.delete(locale);
    notifyListeners();
  }).catch((error) => {
    pendingLocaleLoads.delete(locale);
    throw error;
  });

  pendingLocaleLoads.set(locale, task);
  return task;
}

export async function ensureAllLocalesLoaded(): Promise<void> {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => ensureLocaleLoaded(locale)));
}
