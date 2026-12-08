import type { Locale } from "../types";
import { createLocaleProxy, loadLocaleBundle, type LocaleBundle } from "../locale-bundle";

export type SettingsCopy = LocaleBundle["settings"];

export async function loadSettingsCopy(locale: Locale): Promise<SettingsCopy> {
  return (await loadLocaleBundle(locale)).settings;
}

export const settingsCopy: Record<Locale, SettingsCopy> = createLocaleProxy("settings");
