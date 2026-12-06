export const INVALID_BASE_URL_ERROR_CODE: "invalid_base_url";
export const INSECURE_BASE_URL_ERROR_CODE: "insecure_base_url";
export interface BuildChatCompletionsRequestBodyOptions {
  baseUrl: string;
  model: string;
  prompt: string;
  reasoning?: boolean;
  temperature: number;
}
export interface ChatCompletionsRequestBody {
  model: string;
  messages: [{ role: "user"; content: string }];
  stream: true;
  thinking?: { type: "enabled" | "disabled" };
  reasoning_effort?: "medium";
  temperature?: number;
}
export interface ConnectionTestRequestBody {
  model: string;
  messages: [{ role: "user"; content: string }];
  stream: false;
  temperature: 0;
  max_tokens: 1;
}
export function getChatCompletionsUrl(baseUrl: string): string;
export function isLoopbackProviderHostname(hostname: string): boolean;
export function usesDeepSeekThinking(baseUrl: string, model?: string): boolean;
export function buildChatCompletionsRequestBody(options: BuildChatCompletionsRequestBodyOptions): ChatCompletionsRequestBody;
export function buildConnectionTestRequestBody(model: string): ConnectionTestRequestBody;
