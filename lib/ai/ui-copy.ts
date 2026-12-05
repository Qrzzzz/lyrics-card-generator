import type { Locale } from "@/lib/types";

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

import enAIUiCopy from "@/lib/locales/ai-ui/en";

const loadedAIUiCopy: Partial<Record<Locale, AIUiCopy>> = {
  en: enAIUiCopy
};
const pendingLoads: Partial<Record<Locale, Promise<AIUiCopy>>> = {};

export async function loadAIUiCopy(locale: Locale): Promise<AIUiCopy> {
  const cached = loadedAIUiCopy[locale];
  if (cached) return cached;
  const inflight = pendingLoads[locale];
  if (inflight) return inflight;

  const loader = (async () => {
    let loaded: AIUiCopy;
    switch (locale) {
      case "zh":
        loaded = (await import("@/lib/locales/ai-ui/zh")).default;
        break;
      case "zh-TW":
        loaded = (await import("@/lib/locales/ai-ui/zh-TW")).default;
        break;
      case "fr":
        loaded = (await import("@/lib/locales/ai-ui/fr")).default;
        break;
      case "ja":
        loaded = (await import("@/lib/locales/ai-ui/ja")).default;
        break;
      case "es":
        loaded = (await import("@/lib/locales/ai-ui/es")).default;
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
