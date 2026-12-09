import type { AICustomPreset, AILocalePromptOverrides, AIPromptLibrary, AIStylePresetOverride, EditableTranslationStyle } from "./ai-settings-types";
import type { Locale } from "./locales";

const EDITABLE_TRANSLATION_STYLES = new Set<string>(["lyrical", "faithful", "spoken", "imagistic", "restrained"]);
const CUSTOM_PRESET_ID = /^custom:[a-z0-9-]{1,64}$/i;
const AI_PROMPT_LOCALES: Locale[] = ["zh", "zh-TW", "en", "fr", "ja", "es"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function normalizeLocalePromptOverrides(input: unknown): AILocalePromptOverrides {
  const source = isRecord(input) ? input : {};
  const overrides = new Map<EditableTranslationStyle, AIStylePresetOverride>();
  for (const item of Array.isArray(source.styleOverrides) ? source.styleOverrides : []) {
    if (!isRecord(item) || typeof item.id !== "string" || !EDITABLE_TRANSLATION_STYLES.has(item.id)) continue;
    const id = item.id as EditableTranslationStyle;
    overrides.set(id, { id, title: cleanText(item.title, 60), prompt: cleanText(item.prompt, 4000) });
  }
  return { formatRulesOverride: "", styleOverrides: [...overrides.values()] };
}

export function normalizePromptLibrary(input: unknown): AIPromptLibrary {
  const source = isRecord(input) ? input : {};
  const hiddenStyleIds = [...new Set(
    Array.isArray(source.hiddenStyleIds)
      ? source.hiddenStyleIds.filter((id): id is EditableTranslationStyle => typeof id === "string" && EDITABLE_TRANSLATION_STYLES.has(id))
      : []
  )];
  const rawLocaleOverrides = isRecord(source.localeOverrides) ? source.localeOverrides : {};
  const localeOverrides: AIPromptLibrary["localeOverrides"] = {};
  for (const locale of AI_PROMPT_LOCALES) {
    const normalized = normalizeLocalePromptOverrides(rawLocaleOverrides[locale]);
    if (normalized.styleOverrides.length) localeOverrides[locale] = normalized;
  }
  // Legacy libraries had no locale key, so migrate that shape only into the original Chinese slot.
  if (!localeOverrides.zh && source.styleOverrides) {
    const legacy = normalizeLocalePromptOverrides(source);
    if (legacy.styleOverrides.length) localeOverrides.zh = legacy;
  }
  const custom = new Map<string, AICustomPreset>();
  // Preset IDs are persistent identities: later valid duplicates win before the two-preset cap is applied.
  for (const item of Array.isArray(source.customPresets) ? source.customPresets : []) {
    if (!isRecord(item) || typeof item.id !== "string" || !CUSTOM_PRESET_ID.test(item.id)) continue;
    const title = cleanText(item.title, 60);
    const prompt = cleanText(item.prompt, 4000);
    const normalized: AICustomPreset = {
      id: item.id,
      title,
      prompt,
      initialTitle: cleanText(item.initialTitle, 60) || title,
      initialPrompt: cleanText(item.initialPrompt, 4000) || prompt
    };
    if (!normalized.title || !normalized.prompt) continue;
    custom.set(item.id, normalized);
  }
  return { localeOverrides, hiddenStyleIds, customPresets: [...custom.values()].slice(0, 2) };
}
