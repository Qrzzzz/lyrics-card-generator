import type { ResponseBodyLimitExceededError } from "./bounded-response";
export type ProviderResponseBody =
  | { kind: "json"; data: unknown }
  | { kind: "text"; text: string }
  | { kind: "empty" };
export interface ProviderConnectionTestOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}
export const ProviderResponseLimitError: typeof ResponseBodyLimitExceededError;
export { ResponseBodyLimitExceededError };
export function readProviderResponseBody(response: Response, signal?: AbortSignal, limitBytes?: number): Promise<ProviderResponseBody>;
export function getChatCompletionMessage(body: ProviderResponseBody): { content: string; reasoningContent: string };
export function getProviderErrorMessage(body: ProviderResponseBody, status: number, apiKey?: string): string;
export function readProviderError(response: Response, signal?: AbortSignal, apiKey?: string): Promise<string>;
export function testProviderConnection(options: ProviderConnectionTestOptions): Promise<boolean>;
