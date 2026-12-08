import type { Locale } from "../types";
import { getLoadedLocaleBundle, loadLocaleBundle, type LocaleBundle } from "../locale-bundle";

export type AIUiCopy = LocaleBundle["aiUi"];

export async function loadAIUiCopy(locale: Locale): Promise<AIUiCopy> {
  return (await loadLocaleBundle(locale)).aiUi;
}

export function getAIUiCopy(locale: Locale): AIUiCopy {
  return getLoadedLocaleBundle(locale).aiUi;
}
