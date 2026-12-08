import type { Locale } from "./types";
import { createLocaleProxy, loadLocaleBundle, type LocaleBundle } from "./locale-bundle";

export type HistoryCopy = LocaleBundle["importHistory"];

export async function loadImportHistoryCopy(locale: Locale): Promise<HistoryCopy> {
  return (await loadLocaleBundle(locale)).importHistory;
}

export const importHistoryCopy: Record<Locale, HistoryCopy> = createLocaleProxy("importHistory");

export function formatImportHistoryText(template: string, values: Record<string, string | number>) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}
