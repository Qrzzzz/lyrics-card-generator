import type { Locale } from "./types";
import {
  SUPPORTED_LOCALES,
  createLocaleProxy,
  enBundle,
  getLoadedLocaleBundle,
  loadLocaleBundle,
  type LocaleBundle
} from "./locale-bundle";

export type MessageKey = keyof LocaleBundle["main"];
export type MessageMap = LocaleBundle["main"];

export async function loadMainMessages(locale: Locale): Promise<MessageMap> {
  return (await loadLocaleBundle(locale)).main;
}

export async function loadAllMainMessages(): Promise<Record<Locale, MessageMap>> {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => loadLocaleBundle(locale)));
  return Object.fromEntries(
    SUPPORTED_LOCALES.map((locale) => [locale, getLoadedLocaleBundle(locale).main])
  ) as Record<Locale, MessageMap>;
}

export const messages: Record<Locale, MessageMap> = createLocaleProxy("main");

export function createT(locale: Locale) {
  return function t(key: MessageKey, values?: Record<string, string | number>) {
    // Missing locale entries fall back to English, then to the key itself so UI
    // rendering remains deterministic even with an incomplete message catalog.
    let message: string = getLoadedLocaleBundle(locale).main[key] ?? enBundle.main[key] ?? key;

    if (values) {
      for (const [name, value] of Object.entries(values)) {
        message = message.replaceAll(`{${name}}`, String(value));
      }
    }

    return message;
  };
}
