import resourceBudgets from "./resource-budgets.json";
import { ResponseBodyLimitExceededError, readResponseTextBounded } from "./bounded-response";
import { getConnectionTestResponseError, sanitizeProviderDiagnostic } from "./provider-response-contract";
import {
  getChatCompletionsUrl,
  buildConnectionTestRequestBody,
  INSECURE_BASE_URL_ERROR_CODE
} from "./provider-request";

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

export const ProviderResponseLimitError = ResponseBodyLimitExceededError;
export { ResponseBodyLimitExceededError };

export async function readProviderResponseBody(
  response: Response,
  signal?: AbortSignal,
  limitBytes = resourceBudgets.upstreamResponseBytes.aiProviderBody
): Promise<ProviderResponseBody> {
  const text = await readResponseTextBounded(response, limitBytes, signal);
  if (!text.trim()) return { kind: "empty" };
  try {
    return { kind: "json", data: JSON.parse(text) };
  } catch {
    return { kind: "text", text: text.trim() };
  }
}

export function getChatCompletionMessage(body: ProviderResponseBody): { content: string; reasoningContent: string } {
  if (body.kind !== "json" || !body.data || typeof body.data !== "object") {
    return { content: "", reasoningContent: "" };
  }
  const data = body.data as { choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }> };
  const choice = data.choices?.[0];
  return {
    content: typeof choice?.message?.content === "string" ? choice.message.content : "",
    reasoningContent: typeof choice?.message?.reasoning_content === "string" ? choice.message.reasoning_content : ""
  };
}

export function getProviderErrorMessage(body: ProviderResponseBody, status: number, apiKey = ""): string {
  if (body.kind === "json") {
    const data = body.data as { error?: unknown; message?: unknown } | null;
    if (data && typeof data === "object") {
      const error = data.error as { message?: unknown } | string | undefined;
      const message =
        typeof error === "string"
          ? error
          : error && typeof error === "object" && typeof error.message === "string"
            ? error.message
            : typeof data.message === "string"
              ? data.message
              : "";
      if (message.trim()) return sanitizeProviderDiagnostic("AI 接口请求失败：" + message.trim(), apiKey);
    }
  }
  if (body.kind === "text") return sanitizeProviderDiagnostic("AI 接口请求失败：" + body.text, apiKey);
  return "AI 接口请求失败（HTTP " + status + "）。";
}

export async function readProviderError(response: Response, signal?: AbortSignal, apiKey = ""): Promise<string> {
  return getProviderErrorMessage(await readProviderResponseBody(response, signal), response.status, apiKey);
}

export async function testProviderConnection({
  baseUrl,
  model,
  apiKey,
  signal,
  fetchImpl = fetch,
  timeoutMs = resourceBudgets.upstreamTimeoutMs.aiConnectionTest
}: ProviderConnectionTestOptions): Promise<boolean> {
  if (!String(apiKey || "").trim()) throw connectionError("missing_api_key");
  if (!String(model || "").trim()) throw connectionError("missing_model");
  if (!String(baseUrl || "").trim()) throw connectionError("missing_base_url");

  let endpoint: string;
  try {
    endpoint = getChatCompletionsUrl(baseUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    throw connectionError(message === INSECURE_BASE_URL_ERROR_CODE ? "insecure_base_url" : "invalid_base_url");
  }

  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromParent();
  else signal?.addEventListener("abort", abortFromParent, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("timeout"));
  }, timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + String(apiKey).trim(),
        "content-type": "application/json"
      },
      body: JSON.stringify(buildConnectionTestRequestBody(model)),
      signal: controller.signal,
      cache: "no-store"
    });
    const body = await readProviderResponseBody(
      response,
      controller.signal,
      resourceBudgets.upstreamResponseBytes.aiConnectionTest
    );
    const responseError = response.ok ? getConnectionTestResponseError(body) : "provider_error";
    if (responseError) {
      throw connectionError(
        responseError,
        responseError === "provider_error" ? getProviderErrorMessage(body, response.status, apiKey) : undefined
      );
    }
    return true;
  } catch (error) {
    const err = error as { connectionTestCode?: string; code?: string } | null;
    if (err?.connectionTestCode) throw error;
    if (timedOut) throw connectionError("timeout");
    if (signal?.aborted) throw connectionError("cancelled");
    if (err?.code === "response_too_large") throw error;
    throw connectionError("network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromParent);
  }
}

function connectionError(code: string, diagnostic?: string): Error & { connectionTestCode: string; diagnostic?: string } {
  return Object.assign(new Error(code), { connectionTestCode: code, diagnostic });
}
