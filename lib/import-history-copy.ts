const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "./types";
import enHistoryCopy, { type HistoryCopy } from "./locales/import-history/en";

export type { HistoryCopy };

const loadedImportHistoryCopy: Partial<Record<Locale, HistoryCopy>> = {
  en: enHistoryCopy
};
const pendingLoads: Partial<Record<Locale, Promise<HistoryCopy>>> = {};

function unwrapDefault<T>(mod: { default: T }): T {
  const first = mod.default as T & { default?: T };
  return first && typeof first === "object" && "default" in first && first.default ? first.default : first;
}

export async function loadImportHistoryCopy(locale: Locale): Promise<HistoryCopy> {
  const cached = loadedImportHistoryCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: HistoryCopy;
    switch (locale) {
      case "zh":
        loaded = unwrapDefault(await import("./locales/import-history/zh"));
        break;
      case "zh-TW":
        loaded = unwrapDefault(await import("./locales/import-history/zh-TW"));
        break;
      case "fr":
        loaded = unwrapDefault(await import("./locales/import-history/fr"));
        break;
      case "ja":
        loaded = unwrapDefault(await import("./locales/import-history/ja"));
        break;
      case "es":
        loaded = unwrapDefault(await import("./locales/import-history/es"));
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
