const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "@/lib/types";
import enHistoryCopy, { type HistoryCopy } from "@/lib/locales/import-history/en";

export type { HistoryCopy };

const loadedImportHistoryCopy: Partial<Record<Locale, HistoryCopy>> = {
  en: enHistoryCopy
};
const pendingLoads: Partial<Record<Locale, Promise<HistoryCopy>>> = {};

export async function loadImportHistoryCopy(locale: Locale): Promise<HistoryCopy> {
  const cached = loadedImportHistoryCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: HistoryCopy;
    switch (locale) {
      case "zh":
        loaded = (await import("@/lib/locales/import-history/zh")).default;
        break;
      case "zh-TW":
        loaded = (await import("@/lib/locales/import-history/zh-TW")).default;
        break;
      case "fr":
        loaded = (await import("@/lib/locales/import-history/fr")).default;
        break;
      case "ja":
        loaded = (await import("@/lib/locales/import-history/ja")).default;
        break;
      case "es":
        loaded = (await import("@/lib/locales/import-history/es")).default;
        break;
      default:
        loaded = enHistoryCopy;
        break;
    }
    loadedImportHistoryCopy[locale] = loaded;
    delete pendingLoads[locale];
    return loaded;
  })();

  pendingLoads[locale] = loader;
  return loader;
}

export const importHistoryCopy: Record<Locale, HistoryCopy> = new Proxy({} as Record<Locale, HistoryCopy>, {
  get(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return loadedImportHistoryCopy[prop as Locale] ?? enHistoryCopy;
    }
    return undefined;
  },
  ownKeys() {
    return [...SUPPORTED_LOCALES];
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return { enumerable: true, configurable: true, value: loadedImportHistoryCopy[prop as Locale] ?? enHistoryCopy };
    }
    return undefined;
  }
});

export function formatImportHistoryText(template: string, values: Record<string, string | number>) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}
