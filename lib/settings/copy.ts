const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "../types";
import enSettingsCopy, { type SettingsCopy } from "../locales/settings/en";

export type { SettingsCopy };

const loadedSettingsCopy: Partial<Record<Locale, SettingsCopy>> = {
  en: enSettingsCopy
};
const pendingLoads: Partial<Record<Locale, Promise<SettingsCopy>>> = {};

function unwrapDefault<T>(mod: { default: T }): T {
  const first = mod.default as T & { default?: T };
  return first && typeof first === "object" && "default" in first && first.default ? first.default : first;
}

export async function loadSettingsCopy(locale: Locale): Promise<SettingsCopy> {
  const cached = loadedSettingsCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: SettingsCopy;
    switch (locale) {
      case "zh":
        loaded = unwrapDefault(await import("../locales/settings/zh"));
        break;
      case "zh-TW":
        loaded = unwrapDefault(await import("../locales/settings/zh-TW"));
        break;
      case "fr":
        loaded = unwrapDefault(await import("../locales/settings/fr"));
        break;
      case "ja":
        loaded = unwrapDefault(await import("../locales/settings/ja"));
        break;
      case "es":
        loaded = unwrapDefault(await import("../locales/settings/es"));
        break;
      default:
        loaded = enSettingsCopy;
        break;
    }
    loadedSettingsCopy[locale] = loaded;
    delete pendingLoads[locale];
    return loaded;
  })();

  pendingLoads[locale] = loader;
  return loader;
}

export const settingsCopy: Record<Locale, SettingsCopy> = new Proxy({} as Record<Locale, SettingsCopy>, {
  get(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return loadedSettingsCopy[prop as Locale] ?? enSettingsCopy;
    }
    return undefined;
  },
  ownKeys() {
    return [...SUPPORTED_LOCALES];
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return { enumerable: true, configurable: true, value: loadedSettingsCopy[prop as Locale] ?? enSettingsCopy };
    }
    return undefined;
  }
});
