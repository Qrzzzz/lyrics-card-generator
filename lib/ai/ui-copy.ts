import type { Locale } from "../types";

export type AIUiCopy = {
  settings: string;
  settingsTitle: string;
  settingsDescription: string;
  languageSection: string;
  aiSection: string;
  baseUrl: string;
  baseUrlTip: string;
  apiKey: string;
  apiKeyPlaceholder: string;
  apiKeyConfigured: string;
  apiKeyTip: string;
  apiKeySessionTip: string;
  clearApiKey: string;
  clearingApiKey: string;
  clearApiKeyConfirm: string;
  apiKeyCleared: string;
  apiKeyClearFailed: string;
  model: string;
  modelPlaceholder: string;
  modelTip: string;
  testConnection: string;
  testingConnection: string;
  cancelConnectionTest: string;
  connectionTestNotice: string;
  connectionTestSucceeded: string;
  connectionTestFailed: string;
  temperature: string;
  temperatureTip: string;
  defaultStyle: string;
  defaultStyleTip: string;
  defaultReasoning: string;
  reasoningHint: string;
  save: string;
  saving: string;
  changesPending: string;
  loadFailed: string;
  saveFailed: string;
  cancel: string;
  close: string;
  back: string;
  stopAndBack: string;
  settingsSaved: string;
  settingsLoadFailed: string;
  settingsSaveFailed: string;
  aiTranslate: string;
  aiTranslateTitle: string;
  aiTranslateDescription: string;
  reasoning: string;
  reasoningDescription: string;
  phaseConnecting: string;
  phaseConnected: string;
  phaseReasoning: string;
  phaseTranslating: string;
  connectingTip: string;
  connectedTip: string;
  reasoningStream: string;
  live: string;
  reasoningWaiting: string;
  translationWaiting: string;
  translate: string;
  translating: string;
  stop: string;
  streamPreview: string;
  lyricsEmpty: string;
  configureFirst: string;
  overwriteConfirm: string;
  emptyResponse: string;
  translated: string;
  cancelled: string;
};

import enAIUiCopy from "../locales/ai-ui/en";

const loadedAIUiCopy: Partial<Record<Locale, AIUiCopy>> = {
  en: enAIUiCopy
};
const pendingLoads: Partial<Record<Locale, Promise<AIUiCopy>>> = {};

function unwrapDefault<T>(mod: { default: T }): T {
  const first = mod.default as T & { default?: T };
  return first && typeof first === "object" && "default" in first && first.default ? first.default : first;
}

export async function loadAIUiCopy(locale: Locale): Promise<AIUiCopy> {
  const cached = loadedAIUiCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: AIUiCopy;
    switch (locale) {
      case "zh":
        loaded = unwrapDefault(await import("../locales/ai-ui/zh"));
        break;
      case "zh-TW":
        loaded = unwrapDefault(await import("../locales/ai-ui/zh-TW"));
        break;
      case "fr":
        loaded = unwrapDefault(await import("../locales/ai-ui/fr"));
        break;
      case "ja":
        loaded = unwrapDefault(await import("../locales/ai-ui/ja"));
        break;
      case "es":
        loaded = unwrapDefault(await import("../locales/ai-ui/es"));
        break;
      default:
        loaded = enAIUiCopy;
        break;
    }
    loadedAIUiCopy[locale] = loaded;
    delete pendingLoads[locale];
    return loaded;
  })();

  pendingLoads[locale] = loader;
  return loader;
}

export function getAIUiCopy(locale: Locale): AIUiCopy {
  return loadedAIUiCopy[locale] ?? enAIUiCopy;
}
