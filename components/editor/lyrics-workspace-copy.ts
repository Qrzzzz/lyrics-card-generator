import type { Locale } from "../../lib/types";
import { getLoadedLocaleBundle, loadLocaleBundle, type LocaleBundle } from "../../lib/locale-bundle";

export type LyricsWorkspaceCopy = LocaleBundle["lyricsWorkspace"];

export async function loadLyricsWorkspaceCopy(locale: Locale): Promise<LyricsWorkspaceCopy> {
  return (await loadLocaleBundle(locale)).lyricsWorkspace;
}

export function getLyricsWorkspaceCopy(locale: Locale): LyricsWorkspaceCopy {
  return getLoadedLocaleBundle(locale).lyricsWorkspace;
}

export function formatLyricsWorkspaceCopy(
  template: string,
  values: Record<string, string | number>
) {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => (
    values[key] === undefined ? match : String(values[key])
  ));
}
