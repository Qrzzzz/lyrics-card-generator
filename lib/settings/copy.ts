const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "@/lib/types";
import enSettingsCopy, { type SettingsCopy } from "@/lib/locales/settings/en";

export type { SettingsCopy };

const loadedSettingsCopy: Partial<Record<Locale, SettingsCopy>> = {
  en: enSettingsCopy
};
const pendingLoads: Partial<Record<Locale, Promise<SettingsCopy>>> = {};

export async function loadSettingsCopy(locale: Locale): Promise<SettingsCopy> {
  const cached = loadedSettingsCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: SettingsCopy;
    switch (locale) {
      case "zh":
        loaded = (await import("@/lib/locales/settings/zh")).default;
        break;
      case "zh-TW":
        loaded = (await import("@/lib/locales/settings/zh-TW")).default;
        break;
      case "fr":
        loaded = (await import("@/lib/locales/settings/fr")).default;
        break;
      case "ja":
        loaded = (await import("@/lib/locales/settings/ja")).default;
        break;
      case "es":
        loaded = (await import("@/lib/locales/settings/es")).default;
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
