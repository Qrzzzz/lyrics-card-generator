import type { AISettings } from "./client";
import {
  INVALID_BASE_URL_ERROR_CODE,
  INSECURE_BASE_URL_ERROR_CODE,
  buildChatCompletionsRequestBody,
  buildConnectionTestRequestBody,
  getChatCompletionsUrl,
  isLoopbackProviderHostname,
  usesDeepSeekThinking
} from "@/shared/provider-request";
import {
  readProviderError as readSharedProviderError,
  testProviderConnection
} from "@/shared/provider-response";
import { ResponseBodyLimitExceededError } from "@/shared/bounded-response";

export { INVALID_BASE_URL_ERROR_CODE, INSECURE_BASE_URL_ERROR_CODE };
export {
  buildChatCompletionsRequestBody,
  buildConnectionTestRequestBody,
  getChatCompletionsUrl,
  isLoopbackProviderHostname,
  usesDeepSeekThinking
};
export type {
  BuildChatCompletionsRequestBodyOptions,
  ChatCompletionsRequestBody,
  ConnectionTestRequestBody
} from "@/shared/provider-request";

export type AIProviderConnectionErrorCode =
  | "missing_api_key"
  | "missing_model"
  | "missing_base_url"
  | "invalid_base_url"
  | "insecure_base_url"
  | "provider_error"
  | "invalid_response"
  | "timeout"
  | "cancelled"
  | "response_too_large"
  | "network";

export class AIProviderConnectionError extends Error {
  constructor(readonly code: AIProviderConnectionErrorCode, readonly diagnostic?: string) {
    super(code);
    this.name = "AIProviderConnectionError";
  }
}

export async function testAIProviderConnection({
  baseUrl,
  model,
  apiKey,
  signal,
  fetchImpl = fetch,
  timeoutMs
}: Pick<AISettings, "baseUrl" | "model"> & {
  apiKey: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  try {
    return await testProviderConnection({ baseUrl, model, apiKey, signal, fetchImpl, timeoutMs });
  } catch (error) {
    if (error instanceof AIProviderConnectionError) throw error;
    if (error && typeof error === "object" && "connectionTestCode" in error) {
      const typed = error as { connectionTestCode: AIProviderConnectionErrorCode; diagnostic?: string };
      throw new AIProviderConnectionError(typed.connectionTestCode, typed.diagnostic);
    }
    if (error instanceof ResponseBodyLimitExceededError ||
        (error && typeof error === "object" && "code" in error && error.code === "response_too_large")) {
      throw new AIProviderConnectionError("response_too_large");
    }
    throw new AIProviderConnectionError("network");
  }
}

export async function readProviderError(response: Response, signal?: AbortSignal, apiKey = "") {
  return readSharedProviderError(response, signal, apiKey);
}
