const SUPPORTED_LOCALES = ["zh", "zh-TW", "en", "fr", "ja", "es"] as const;
import type { Locale } from "./types";
import { enMainMessages, type MessageKey, type MessageMap } from "./locales/main/en";

export type { MessageKey, MessageMap };

const loadedMessages: Partial<Record<Locale, MessageMap>> = {
  en: enMainMessages
};

const pendingLoads: Partial<Record<Locale, Promise<MessageMap>>> = {};

function unwrapDefault<T>(mod: { default: T }): T {
  const first = mod.default as T & { default?: T };
  return first && typeof first === "object" && "default" in first && first.default ? first.default : first;
}

export async function loadMainMessages(locale: Locale): Promise<MessageMap> {
  const cached = loadedMessages[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: MessageMap;
    switch (locale) {
      case "zh":
        loaded = unwrapDefault(await import("./locales/main/zh"));
        break;
      case "zh-TW":
        loaded = unwrapDefault(await import("./locales/main/zh-TW"));
        break;
      case "fr":
        loaded = unwrapDefault(await import("./locales/main/fr"));
        break;
      case "ja":
        loaded = unwrapDefault(await import("./locales/main/ja"));
        break;
      case "es":
        loaded = unwrapDefault(await import("./locales/main/es"));
        break;
      default:
        loaded = enMainMessages;
        break;
    }
    loadedMessages[locale] = loaded;
    delete pendingLoads[locale];
    return loaded;
  })();

  pendingLoads[locale] = loader;
  return loader;
}

export async function loadAllMainMessages(): Promise<Record<Locale, MessageMap>> {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => loadMainMessages(locale)));
  return Object.fromEntries(
    SUPPORTED_LOCALES.map((locale) => [locale, loadedMessages[locale] ?? enMainMessages])
  ) as Record<Locale, MessageMap>;
}

export const messages: Record<Locale, MessageMap> = new Proxy({} as Record<Locale, MessageMap>, {
  get(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return loadedMessages[prop as Locale] ?? enMainMessages;
    }
    return undefined;
  },
  ownKeys() {
    return [...SUPPORTED_LOCALES];
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(prop)) {
      return { enumerable: true, configurable: true, value: loadedMessages[prop as Locale] ?? enMainMessages };
    }
    return undefined;
  }
});

export function createT(locale: Locale) {
  return function t(key: MessageKey, values?: Record<string, string | number>) {
    // Missing locale entries fall back to English, then to the key itself so UI
    // rendering remains deterministic even with an incomplete message catalog.
    let message: string = loadedMessages[locale]?.[key] ?? enMainMessages[key] ?? key;

    if (values) {
      for (const [name, value] of Object.entries(values)) {
        message = message.replaceAll(`{${name}}`, String(value));
      }
    }

    return message;
  };
}
