import type { Locale } from "./types";
import enBundle from "./locales/en.json";

export const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;

export type LocaleBundle = {
  main: Record<keyof typeof enBundle.main, string>;
  settings: Record<keyof typeof enBundle.settings, string>;
  importHistory: Record<keyof typeof enBundle.importHistory, string>;
  lyricsWorkspace: Record<keyof typeof enBundle.lyricsWorkspace, string>;
  aiUi: Record<keyof typeof enBundle.aiUi, string>;
};

export type LocaleNamespace = keyof LocaleBundle;

const loadedBundles: Partial<Record<Locale, LocaleBundle>> = {
  en: enBundle
};
const loadedLocales = new Set<Locale>(["en"]);
const pendingLocaleLoads = new Map<Locale, Promise<LocaleBundle>>();
const listeners = new Set<() => void>();
let bundleVersion = 0;

function unwrapDefault<T>(mod: { default: T }): T {
  const first = mod.default as T & { default?: T };
  return first && typeof first === "object" && "default" in first && first.default ? first.default : first;
}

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

export function getLoadedLocaleBundle(locale: Locale): LocaleBundle {
  return loadedBundles[locale] ?? enBundle;
}

export async function loadLocaleBundle(locale: Locale): Promise<LocaleBundle> {
  const cached = loadedBundles[locale];
  if (cached) return cached;
  const inflight = pendingLocaleLoads.get(locale);
  if (inflight) return inflight;

  const task = (async () => {
    let loaded: LocaleBundle;
    switch (locale) {
      case "zh":
        loaded = unwrapDefault(await import("./locales/zh.json"));
        break;
      case "zh-TW":
        loaded = unwrapDefault(await import("./locales/zh-TW.json"));
        break;
      case "fr":
        loaded = unwrapDefault(await import("./locales/fr.json"));
        break;
      case "ja":
        loaded = unwrapDefault(await import("./locales/ja.json"));
        break;
      case "es":
        loaded = unwrapDefault(await import("./locales/es.json"));
        break;
      default:
        loaded = enBundle;
        break;
    }
    loadedBundles[locale] = loaded;
    loadedLocales.add(locale);
    pendingLocaleLoads.delete(locale);
    notifyListeners();
    return loaded;
  })().catch((error) => {
    pendingLocaleLoads.delete(locale);
    throw error;
  });

  pendingLocaleLoads.set(locale, task);
  return task;
}

export async function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  await loadLocaleBundle(locale);
}

export async function ensureAllLocalesLoaded(): Promise<void> {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => ensureLocaleLoaded(locale)));
}

export function createLocaleProxy<K extends LocaleNamespace>(namespace: K): Record<Locale, LocaleBundle[K]> {
  return new Proxy({} as Record<Locale, LocaleBundle[K]>, {
    get(_target, prop) {
      if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
        return getLoadedLocaleBundle(prop as Locale)[namespace];
      }
      return undefined;
    },
    ownKeys() {
      return [...SUPPORTED_LOCALES];
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
        return {
          enumerable: true,
          configurable: true,
          value: getLoadedLocaleBundle(prop as Locale)[namespace]
        };
      }
      return undefined;
    }
  });
}

export { enBundle };
